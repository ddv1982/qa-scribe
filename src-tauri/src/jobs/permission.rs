use std::sync::mpsc::{self, Receiver};

use qa_scribe_core::{
    ai::response_reads::eligible_read,
    domain::{AiProvider, GenerationReadSource},
};
use serde::{Deserialize, Serialize};

use super::{
    GenerationJobState, GenerationJobStatus, JobControl, JobRecord, JobStore, JobStoreError,
};

#[derive(Clone, Debug, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatPermissionDetails {
    #[serde(default = "default_can_approve", skip_serializing_if = "is_true")]
    pub can_approve: bool,
    pub provider: AiProvider,
    pub title: String,
    pub tool_name: Option<String>,
    pub server_name: Option<String>,
    pub input_json: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub log_query: Option<ChatLogQueryApproval>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatPermissionRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub eligible_read: Option<String>,
    #[serde(default = "default_can_approve", skip_serializing_if = "is_true")]
    pub can_approve: bool,
    pub request_id: String,
    pub provider: AiProvider,
    pub title: String,
    pub tool_name: Option<String>,
    pub server_name: Option<String>,
    pub input_json: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub log_query: Option<ChatLogQueryApproval>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatLogQueryApproval {
    pub target: qa_scribe_core::domain::ApplicationLogSource,
    pub kql: String,
    pub start: String,
    pub end: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatPermissionDecision {
    Approve,
    ApproveResponse,
    StopAutomatic,
    Deny,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatPermissionDecisionRequest {
    pub job_id: String,
    pub session_id: String,
    pub request_id: String,
    pub provider: AiProvider,
    pub decision: ChatPermissionDecision,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ResponseApprovals {
    pub grant_id: String,
    pub provider: AiProvider,
    pub count: u32,
    pub recent: Vec<String>,
}

impl ResponseApprovals {
    fn record(&mut self, tool: String) {
        self.count += 1;
        if self.recent.len() == 32 {
            self.recent.remove(0);
        }
        self.recent.push(tool);
    }
}

pub(crate) type PermissionReply = ChatPermissionDecision;

impl ChatPermissionRequest {
    fn new(details: ChatPermissionDetails, sources: &[GenerationReadSource]) -> Self {
        let eligible_read = if details.can_approve && details.log_query.is_none() {
            details
                .tool_name
                .as_deref()
                .zip(details.input_json.as_deref())
                .and_then(|(name, args)| {
                    eligible_read(
                        details.provider,
                        details.server_name.as_deref(),
                        name,
                        args,
                        sources,
                    )
                })
                .map(str::to_owned)
        } else {
            None
        };
        Self {
            eligible_read,
            can_approve: details.can_approve,
            request_id: uuid::Uuid::new_v4().to_string(),
            provider: details.provider,
            title: details.title,
            tool_name: details.tool_name,
            server_name: details.server_name,
            input_json: details.input_json,
            log_query: details.log_query,
        }
    }
}

type PublishedPermission = (GenerationJobStatus, Receiver<PermissionReply>);

impl JobStore {
    pub fn enable_chat_reads(
        &self,
        job_id: &str,
        sources: Vec<GenerationReadSource>,
    ) -> Result<(), JobStoreError> {
        self.with_permission_job(job_id, |record| {
            if record.status.permission_revision != 0 {
                return Err(invalid("Cannot change sources during a permission request"));
            }
            record.enabled_reads = sources;
            Ok(())
        })
    }

    #[cfg(test)]
    pub fn publish_chat_permission(
        &self,
        job_id: &str,
        details: ChatPermissionDetails,
    ) -> Result<(GenerationJobStatus, Receiver<PermissionReply>), JobStoreError> {
        self.try_publish_chat_permission(job_id, details)?
            .ok_or_else(|| invalid("A chat permission request is already pending"))
    }

    pub fn try_publish_chat_permission(
        &self,
        job_id: &str,
        details: ChatPermissionDetails,
    ) -> Result<Option<PublishedPermission>, JobStoreError> {
        validate_details(&details)?;
        self.with_permission_job(job_id, |record| {
            if record.status.pending_permission.is_some() || record.permission_reply.is_some() {
                return Ok(None);
            }
            let (sender, receiver) = mpsc::channel();
            let request = ChatPermissionRequest::new(details, &record.enabled_reads);
            record.status.permission_revision += 1;
            // Each FIFO head, including a late arrival, crosses the same job
            // and cancellation gate. Never approve a queue by length.
            if let Some(grant) = record.status.automatic_approvals.as_mut()
                && grant.provider == request.provider
                && let Some(tool) = &request.eligible_read
            {
                grant.record(tool.clone());
                sender
                    .send(ChatPermissionDecision::Approve)
                    .map_err(|_| invalid("Permission receiver disconnected"))?;
            } else {
                record.status.pending_permission = Some(request);
                record.permission_reply = Some(sender);
            }
            Ok(Some((record.status.clone(), receiver)))
        })
    }

    pub fn show_queued_chat_permissions(
        &self,
        job_id: &str,
        details: impl Iterator<Item = ChatPermissionDetails>,
    ) -> Result<Option<GenerationJobStatus>, JobStoreError> {
        self.with_permission_job(job_id, |record| {
            if record
                .status
                .pending_permission
                .as_ref()
                .is_none_or(|pending| pending.log_query.is_some())
            {
                return Ok(None);
            }
            let queued = &mut record.status.queued_permissions;
            let batch: Vec<_> = details
                .skip(queued.len())
                .take_while(|request| {
                    request.can_approve
                        && request.input_json.is_some()
                        && validate_details(request).is_ok()
                })
                .map(|details| ChatPermissionRequest::new(details, &record.enabled_reads))
                .collect();
            if batch.is_empty() {
                return Ok(None);
            }
            queued.extend(batch);
            record.status.permission_revision += 1;
            Ok(Some(record.status.clone()))
        })
    }

    pub fn decide_chat_permission(
        &self,
        request: ChatPermissionDecisionRequest,
    ) -> Result<GenerationJobStatus, JobStoreError> {
        self.with_permission_job(&request.job_id, |record| {
            if request.decision == ChatPermissionDecision::StopAutomatic {
                if record.status.session_id != request.session_id
                    || !record
                        .status
                        .automatic_approvals
                        .as_ref()
                        .is_some_and(|grant| {
                            grant.grant_id == request.request_id
                                && grant.provider == request.provider
                        })
                {
                    return Err(invalid("Automatic approval grant no longer matches"));
                }
                record.status.automatic_approvals = None;
                record.status.permission_revision += 1;
                return Ok(record.status.clone());
            }
            let pending = record
                .status
                .pending_permission
                .as_ref()
                .ok_or_else(|| invalid("No chat permission request is pending"))?;
            if record.status.session_id != request.session_id
                || pending.provider != request.provider
                || pending.request_id != request.request_id
            {
                return Err(invalid("Chat permission request identity does not match"));
            }
            if request.decision != ChatPermissionDecision::Deny && !pending.can_approve {
                return Err(invalid("Chat permission request does not offer approval"));
            }
            let grant = if request.decision == ChatPermissionDecision::ApproveResponse {
                let tool = pending
                    .eligible_read
                    .clone()
                    .ok_or_else(|| invalid("This request requires individual approval"))?;
                Some(ResponseApprovals {
                    grant_id: uuid::Uuid::new_v4().to_string(),
                    provider: request.provider,
                    count: 1,
                    recent: vec![tool],
                })
            } else {
                None
            };
            let sender = record
                .permission_reply
                .take()
                .ok_or_else(|| invalid("Chat permission receiver is unavailable"))?;
            record.clear_pending();
            sender
                .send(request.decision)
                .map_err(|_| invalid("Chat permission receiver was disconnected"))?;
            if grant.is_some() {
                record.status.automatic_approvals = grant;
            }
            Ok(record.status.clone())
        })
    }

    pub(super) fn permission_control(&self, job_id: &str) -> Result<JobControl, JobStoreError> {
        self.inner
            .lock()
            .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?
            .jobs
            .get(job_id)
            .map(|record| record.control.clone())
            .ok_or_else(|| JobStoreError::NotFound {
                job_id: job_id.to_string(),
            })
    }

    fn with_permission_job<R>(
        &self,
        job_id: &str,
        operation: impl FnOnce(&mut JobRecord) -> Result<R, JobStoreError>,
    ) -> Result<R, JobStoreError> {
        let control = self.permission_control(job_id)?;
        let outcome = control
            .run_if_not_cancelled(|| {
                let mut inner = self
                    .inner
                    .lock()
                    .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?;
                let deleting = inner.jobs.get(job_id).is_some_and(|record| {
                    inner.deleting_sessions.contains(&record.status.session_id)
                });
                let record = inner
                    .jobs
                    .get_mut(job_id)
                    .ok_or_else(|| JobStoreError::NotFound {
                        job_id: job_id.to_string(),
                    })?;
                if control.is_cancelled() {
                    record.clear_permission();
                    return Err(invalid("Chat permission job was cancelled"));
                }
                if deleting
                    || record.status.action != "chat"
                    || record.status.state != GenerationJobState::Running
                {
                    return Err(invalid("Chat permissions require a running chat job"));
                }
                operation(record)
            })
            .map_err(JobStoreError::internal)?;
        match outcome {
            Some(result) => result,
            None => {
                // Direct JobControl cancellation can precede status reconciliation.
                // Reacquire in gate-then-inner order to revoke the waiting channel.
                control
                    .run_serialized(|| {
                        let mut inner = self
                            .inner
                            .lock()
                            .map_err(|_| JobStoreError::internal("Job store lock was poisoned"))?;
                        if let Some(record) = inner.jobs.get_mut(job_id) {
                            record.clear_permission();
                        }
                        Ok::<(), JobStoreError>(())
                    })
                    .map_err(JobStoreError::internal)??;
                Err(invalid("Chat permission job was cancelled"))
            }
        }
    }
}

impl JobRecord {
    pub(super) fn clear_permission(&mut self) {
        if self.status.automatic_approvals.take().is_some() {
            self.status.permission_revision += 1;
        }
        self.clear_pending();
    }

    fn clear_pending(&mut self) {
        if self.status.pending_permission.take().is_some()
            || !self.status.queued_permissions.is_empty()
        {
            self.status.permission_revision += 1;
        }
        self.status.queued_permissions.clear();
        self.permission_reply = None;
    }
}

fn invalid(message: &str) -> JobStoreError {
    JobStoreError::InvalidPermission(message.to_string())
}

fn default_can_approve() -> bool {
    true
}

fn is_true(value: &bool) -> bool {
    *value
}

fn validate_details(details: &ChatPermissionDetails) -> Result<(), JobStoreError> {
    if details.title.trim().is_empty() || details.title.len() > 4096 {
        return Err(invalid(
            "Chat permission title must contain 1 to 4096 bytes",
        ));
    }
    if details
        .tool_name
        .as_ref()
        .is_some_and(|name| name.len() > 512)
        || details
            .server_name
            .as_ref()
            .is_some_and(|name| name.len() > 512)
    {
        return Err(invalid("Chat permission names cannot exceed 512 bytes"));
    }
    if details
        .input_json
        .as_ref()
        .is_some_and(|input| input.len() > 32768)
    {
        return Err(invalid("Chat permission input cannot exceed 32768 bytes"));
    }
    Ok(())
}
