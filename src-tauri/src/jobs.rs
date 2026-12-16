use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

use serde::Serialize;

mod control;
mod permission;
#[cfg(test)]
mod permission_tests;
mod registration;
mod session_deletion;
pub use control::JobControl;
pub(crate) use permission::PermissionReply;
pub use permission::{ChatLogQueryApproval, ChatPermissionDetails};
pub use permission::{
    ChatPermissionDecision, ChatPermissionDecisionRequest, ChatPermissionRequest,
};
pub use session_deletion::SessionDeletionGuard;
#[cfg(test)]
pub(crate) use session_deletion::TestChildCleanup;

const PARTIAL_TEXT_LIMIT: usize = 32_000;
const TERMINAL_JOB_LIMIT: usize = 32;
const MAX_ACTIVE_GENERATION_JOBS: usize = 3;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum JobStoreError {
    Capacity {
        limit: usize,
    },
    SessionDeleting {
        session_id: String,
    },
    NotFound {
        job_id: String,
    },
    InvalidTransition {
        job_id: String,
        from: GenerationJobState,
        to: GenerationJobState,
    },
    InvalidPermission(String),
    Internal(String),
}

impl JobStoreError {
    fn internal(message: impl Into<String>) -> Self {
        Self::Internal(message.into())
    }
}

impl std::fmt::Display for JobStoreError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            JobStoreError::Capacity { limit } => write!(
                formatter,
                "At most {limit} AI generation jobs can run at once. Wait for a generation to finish or cancel one before starting another."
            ),
            JobStoreError::NotFound { job_id } => {
                write!(formatter, "Generation job {job_id} was not found.")
            }
            JobStoreError::SessionDeleting { session_id } => {
                write!(
                    formatter,
                    "Session {session_id} is being deleted. Wait for deletion to finish before starting another AI job."
                )
            }
            JobStoreError::InvalidTransition { job_id, from, to } => write!(
                formatter,
                "Generation job {job_id} cannot transition from {from:?} to {to:?}."
            ),
            JobStoreError::InvalidPermission(message) | JobStoreError::Internal(message) => {
                formatter.write_str(message)
            }
        }
    }
}

impl std::error::Error for JobStoreError {}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatJobIdentity {
    pub reference: qa_scribe_core::domain::ChatRef,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GenerationJobStatus {
    pub job_id: String,
    pub session_id: String,
    pub action: String,
    pub chat: Option<ChatJobIdentity>,
    pub state: GenerationJobState,
    pub progress_message: String,
    pub ai_run_id: Option<String>,
    pub error_message: Option<String>,
    pub partial_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_permission: Option<ChatPermissionRequest>,
    #[specta(optional)]
    pub permission_revision: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub automatic_approvals: Option<permission::ResponseApprovals>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub queued_permissions: Vec<ChatPermissionRequest>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum GenerationJobState {
    Starting,
    Running,
    Cancelling,
    Completed,
    Failed,
    Cancelled,
}

impl GenerationJobState {
    fn is_active(self) -> bool {
        matches!(
            self,
            GenerationJobState::Starting
                | GenerationJobState::Running
                | GenerationJobState::Cancelling
        )
    }

    fn is_terminal(self) -> bool {
        matches!(
            self,
            GenerationJobState::Completed
                | GenerationJobState::Failed
                | GenerationJobState::Cancelled
        )
    }
}

struct JobRecord {
    status: GenerationJobStatus,
    control: JobControl,
    terminal_sequence: Option<u64>,
    enabled_reads: Vec<qa_scribe_core::domain::GenerationReadSource>,
    permission_reply: Option<std::sync::mpsc::Sender<permission::PermissionReply>>,
}

#[derive(Default)]
pub struct JobStore {
    inner: Mutex<JobStoreInner>,
}

#[derive(Default)]
struct JobStoreInner {
    jobs: HashMap<String, JobRecord>,
    deleting_sessions: HashSet<String>,
    next_terminal_sequence: u64,
}

impl JobStore {
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.inner
            .lock()
            .map(|inner| {
                inner
                    .jobs
                    .values()
                    .filter(|record| record.status.state.is_active())
                    .count()
            })
            .unwrap_or_default()
    }

    /// Accept cancellation for every active job and kill its live child process
    /// (and process group on unix). Called on app exit so provider CLIs and
    /// their grandchildren (node, MCP servers) are not orphaned and workers
    /// cannot continue into persistence while shutdown is in progress.
    pub fn kill_all_children(&self) {
        let jobs = match self.inner.lock() {
            Ok(inner) => inner
                .jobs
                .iter()
                .filter(|(_, record)| record.status.state.is_active())
                .map(|(job_id, record)| (job_id.clone(), record.control.clone()))
                .collect::<Vec<_>>(),
            Err(_) => return,
        };

        // A finalizer may own one job's serialization gate. Signal and kill
        // every process before status reconciliation can wait on that gate.
        for (_, control) in &jobs {
            let _ = control.request_cancel();
        }
        for (job_id, control) in jobs {
            if self.cancel(&job_id).is_err() {
                control.kill_child_for_exit();
            }
        }
    }

    /// Snapshot every job that is still active (starting/running/cancelling).
    ///
    /// Used on webview reload to reconcile: the backend worker threads keep
    /// running across a reload, but the frontend loses its in-memory job map
    /// and the original invoke `Channel`, so on boot it enumerates the survivors
    /// here and re-subscribes to them by polling [`Self::status`].
    pub fn active_jobs(&self) -> Result<Vec<GenerationJobStatus>, JobStoreError> {
        Ok(self
            .inner
            .lock()
            .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?
            .jobs
            .values()
            .filter(|record| !record.status.state.is_terminal())
            .map(|record| record.status.clone())
            .collect())
    }

    pub(crate) fn skip_jira_sources(&self, job_id: &str) -> Result<(), JobStoreError> {
        self.permission_control(job_id)?
            .skip_optional_read()
            .map_err(JobStoreError::internal)
    }

    pub fn status(&self, job_id: &str) -> Result<GenerationJobStatus, JobStoreError> {
        self.inner
            .lock()
            .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?
            .jobs
            .get(job_id)
            .map(|record| record.status.clone())
            .ok_or_else(|| JobStoreError::NotFound {
                job_id: job_id.to_string(),
            })
    }

    pub fn mark_running(
        &self,
        job_id: &str,
        ai_run_id: String,
        progress_message: &str,
    ) -> Result<GenerationJobStatus, JobStoreError> {
        self.transition(
            job_id,
            &[GenerationJobState::Starting],
            GenerationJobState::Running,
            |status| {
                status.state = GenerationJobState::Running;
                status.ai_run_id = Some(ai_run_id);
                status.progress_message = progress_message.to_string();
                status.error_message = None;
            },
        )
    }

    pub fn update_progress(
        &self,
        job_id: &str,
        progress_message: &str,
    ) -> Result<GenerationJobStatus, JobStoreError> {
        self.update(job_id, |status| {
            if matches!(
                status.state,
                GenerationJobState::Starting | GenerationJobState::Running
            ) {
                status.progress_message = progress_message.to_string();
            }
        })
    }

    pub fn update_partial(
        &self,
        job_id: &str,
        partial_text: &str,
    ) -> Result<GenerationJobStatus, JobStoreError> {
        self.update(job_id, |status| {
            if status.state == GenerationJobState::Running {
                status.partial_text = Some(tail(partial_text, PARTIAL_TEXT_LIMIT));
            }
        })
    }

    pub fn complete(&self, job_id: &str) -> Result<GenerationJobStatus, JobStoreError> {
        self.finish(
            job_id,
            &[GenerationJobState::Running],
            GenerationJobState::Completed,
            |status| {
                status.state = GenerationJobState::Completed;
                status.progress_message = "Generation completed".to_string();
                status.error_message = None;
            },
        )
    }

    pub fn fail(
        &self,
        job_id: &str,
        error_message: &str,
    ) -> Result<GenerationJobStatus, JobStoreError> {
        self.finish(
            job_id,
            &[GenerationJobState::Starting, GenerationJobState::Running],
            GenerationJobState::Failed,
            |status| {
                status.state = GenerationJobState::Failed;
                status.progress_message = "Generation failed".to_string();
                status.error_message = Some(error_message.to_string());
            },
        )
    }

    pub fn cancel(&self, job_id: &str) -> Result<GenerationJobStatus, JobStoreError> {
        let control = self
            .inner
            .lock()
            .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?
            .jobs
            .get(job_id)
            .map(|record| record.control.clone())
            .ok_or_else(|| JobStoreError::NotFound {
                job_id: job_id.to_string(),
            })?;

        control
            .run_serialized(|| {
                let (status, accepted) = {
                    let mut inner = self
                        .inner
                        .lock()
                        .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?;
                    let record =
                        inner
                            .jobs
                            .get_mut(job_id)
                            .ok_or_else(|| JobStoreError::NotFound {
                                job_id: job_id.to_string(),
                            })?;
                    record.clear_permission();
                    if matches!(
                        record.status.state,
                        GenerationJobState::Completed
                            | GenerationJobState::Failed
                            | GenerationJobState::Cancelled
                    ) {
                        return Ok(record.status.clone());
                    }
                    if record.status.state == GenerationJobState::Cancelling {
                        (record.status.clone(), false)
                    } else {
                        record.status.state = GenerationJobState::Cancelling;
                        record.status.progress_message = "Cancelling generation".to_string();
                        (record.status.clone(), true)
                    }
                };
                if accepted {
                    control.request_cancel().map_err(JobStoreError::internal)?;
                }
                Ok(status)
            })
            .map_err(JobStoreError::internal)?
    }

    pub fn mark_cancelled(&self, job_id: &str) -> Result<GenerationJobStatus, JobStoreError> {
        self.finish(
            job_id,
            &[GenerationJobState::Cancelling],
            GenerationJobState::Cancelled,
            |status| {
                status.state = GenerationJobState::Cancelled;
                status.progress_message = "Generation cancelled".to_string();
                status.error_message = Some("Generation cancelled.".to_string());
            },
        )
    }

    fn transition(
        &self,
        job_id: &str,
        allowed_from: &[GenerationJobState],
        target: GenerationJobState,
        apply: impl FnOnce(&mut GenerationJobStatus),
    ) -> Result<GenerationJobStatus, JobStoreError> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?;
        let record = inner
            .jobs
            .get_mut(job_id)
            .ok_or_else(|| JobStoreError::NotFound {
                job_id: job_id.to_string(),
            })?;
        if !allowed_from.contains(&record.status.state) {
            return Err(JobStoreError::InvalidTransition {
                job_id: job_id.to_string(),
                from: record.status.state,
                to: target,
            });
        }
        apply(&mut record.status);
        Ok(record.status.clone())
    }

    fn update(
        &self,
        job_id: &str,
        apply: impl FnOnce(&mut GenerationJobStatus),
    ) -> Result<GenerationJobStatus, JobStoreError> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?;
        let record = inner
            .jobs
            .get_mut(job_id)
            .ok_or_else(|| JobStoreError::NotFound {
                job_id: job_id.to_string(),
            })?;
        apply(&mut record.status);
        Ok(record.status.clone())
    }

    fn finish(
        &self,
        job_id: &str,
        allowed_from: &[GenerationJobState],
        target: GenerationJobState,
        apply: impl FnOnce(&mut GenerationJobStatus),
    ) -> Result<GenerationJobStatus, JobStoreError> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?;
        let next_terminal_sequence = inner.next_terminal_sequence;
        let (status, assigned_terminal_sequence) = {
            let record = inner
                .jobs
                .get_mut(job_id)
                .ok_or_else(|| JobStoreError::NotFound {
                    job_id: job_id.to_string(),
                })?;
            if !allowed_from.contains(&record.status.state) {
                return Err(JobStoreError::InvalidTransition {
                    job_id: job_id.to_string(),
                    from: record.status.state,
                    to: target,
                });
            }
            apply(&mut record.status);
            record.clear_permission();
            let needs_terminal_sequence =
                record.status.state.is_terminal() && record.terminal_sequence.is_none();
            if needs_terminal_sequence {
                record.terminal_sequence = Some(next_terminal_sequence);
            }
            (record.status.clone(), needs_terminal_sequence)
        };
        if assigned_terminal_sequence {
            inner.next_terminal_sequence = inner.next_terminal_sequence.saturating_add(1);
        }
        prune_terminal_jobs(&mut inner.jobs);
        Ok(status)
    }
}

fn prune_terminal_jobs(jobs: &mut HashMap<String, JobRecord>) {
    let terminal_count = jobs
        .values()
        .filter(|record| record.status.state.is_terminal())
        .count();
    if terminal_count <= TERMINAL_JOB_LIMIT {
        return;
    }

    let mut terminal_jobs: Vec<(String, u64)> = jobs
        .iter()
        .filter_map(|(id, record)| {
            record
                .terminal_sequence
                .map(|sequence| (id.clone(), sequence))
        })
        .collect();
    terminal_jobs.sort_by_key(|(_, sequence)| *sequence);
    for (job_id, _) in terminal_jobs
        .into_iter()
        .take(terminal_count.saturating_sub(TERMINAL_JOB_LIMIT))
    {
        jobs.remove(&job_id);
    }
}

fn tail(value: &str, limit: usize) -> String {
    if value.len() <= limit {
        return value.to_string();
    }
    let mut start = value.len() - limit;
    while start < value.len() && !value.is_char_boundary(start) {
        start += 1;
    }
    value[start..].to_string()
}

#[cfg(test)]
mod tests;
