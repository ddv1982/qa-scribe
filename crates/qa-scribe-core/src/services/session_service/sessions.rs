use rusqlite::{Connection, OptionalExtension, params};

use crate::{
    QaScribeError, Result,
    domain::{
        SESSION_ACCEPTANCE_CRITERIA_MAX_LENGTH, SESSION_BUILD_VERSION_MAX_LENGTH,
        SESSION_DEBRIEF_NOTES_MAX_LENGTH, SESSION_ENVIRONMENT_MAX_LENGTH, SESSION_NOTES_MAX_LENGTH,
        SESSION_RELATED_REFERENCE_MAX_LENGTH, SESSION_TIMEBOX_MINUTES_RANGE, Session, SessionDraft,
        SessionNoteState, SessionPatch, TITLE_MAX_LENGTH, validate_optional_range,
        validate_optional_text, validate_required_text, validate_time_split,
    },
};

use super::super::session_rows::{SESSION_COLUMNS, map_session};
use super::{SessionService, new_id, now};

impl SessionService {
    pub fn create_session(&self, draft: SessionDraft) -> Result<Session> {
        let id = new_id();
        let now = now();
        let title = validate_required_text("Session title", &draft.title, TITLE_MAX_LENGTH)?;
        let session_context = validate_optional_text(
            "Session Context",
            draft.session_context,
            SESSION_NOTES_MAX_LENGTH,
        )?;
        let objective_notes = validate_optional_text(
            "Objective Notes",
            draft.objective_notes,
            SESSION_NOTES_MAX_LENGTH,
        )?;
        let environment = validate_optional_text(
            "environment",
            draft.environment,
            SESSION_ENVIRONMENT_MAX_LENGTH,
        )?;
        let build_version = validate_optional_text(
            "build/version",
            draft.build_version,
            SESSION_BUILD_VERSION_MAX_LENGTH,
        )?;
        let related_reference = validate_optional_text(
            "related reference",
            draft.related_reference,
            SESSION_RELATED_REFERENCE_MAX_LENGTH,
        )?;

        self.database.connection().execute(
            "INSERT INTO sessions (
                id, title, session_context, objective_notes, environment, build_version,
                related_reference, created_at, updated_at, last_opened_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?8)",
            params![
                id,
                title,
                session_context,
                objective_notes,
                environment,
                build_version,
                related_reference,
                now
            ],
        )?;

        self.get_session(&id)?.ok_or(QaScribeError::NotFound(id))
    }

    pub fn list_sessions(&self) -> Result<Vec<Session>> {
        self.list_session_headers(None)
    }

    pub fn list_recent_sessions(&self, limit: u32) -> Result<Vec<Session>> {
        self.list_session_headers(Some(limit))
    }

    // Only opening a Session needs its Jira evidence. Library rows retain
    // sheet fields and IDs for navigation without hydrating each snapshot.
    fn list_session_headers(&self, limit: Option<u32>) -> Result<Vec<Session>> {
        let mut statement=self.database.connection().prepare(&format!(
            "SELECT {SESSION_COLUMNS}, NULL FROM sessions ORDER BY last_opened_at DESC, updated_at DESC, id ASC LIMIT ?1"
        ))?;
        let rows = statement.query_map([limit.map_or(-1, i64::from)], map_session)?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    }

    pub fn get_session(&self, id: &str) -> Result<Option<Session>> {
        session(self.database.connection(), id)
    }

    pub fn reopen_session(&self, id: &str) -> Result<Session> {
        let now = now();
        let changed = self.database.connection().execute(
            "UPDATE sessions SET last_opened_at = ?1 WHERE id = ?2",
            params![now, id],
        )?;
        if changed == 0 {
            return Err(QaScribeError::NotFound(id.to_string()));
        }
        self.get_session(id)?
            .ok_or(QaScribeError::NotFound(id.to_string()))
    }

    pub fn open_session_note_state(&self, id: &str) -> Result<SessionNoteState> {
        let session = self.reopen_session(id)?;
        let note_entry = self.get_or_create_note_entry(&session.id)?;
        let summary_original = self
            .database
            .connection()
            .query_row(
                "SELECT u.original FROM summary_undo u JOIN entries e ON e.id=u.entry_id
             WHERE u.entry_id=?1 AND e.revision=u.applied_revision",
                [&note_entry.id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .map(|s| {
                serde_json::from_str(&s)
                    .map_err(|_| crate::error::validation("Cannot read the previous Note."))
            })
            .transpose()?;
        Ok(SessionNoteState {
            summary_original,
            testware_draft_count: count_testware_drafts(self.database.connection(), &session.id)?,
            finding_count: count_findings(self.database.connection(), &session.id)?,
            session,
            note_entry,
        })
    }

    pub fn update_session(&self, id: &str, patch: SessionPatch) -> Result<Session> {
        let now = now();

        self.database.with_immediate_tx(|tx| {
            let previous =
                session(tx, id)?.ok_or_else(|| QaScribeError::NotFound(id.to_string()))?;
            if patch
                .expected_sheet_version
                .as_ref()
                .is_some_and(|v| *v != previous.updated_at)
            {
                return Err(crate::error::validation(
                    "The Session changed. Reopen its sheet before applying Jira requirements.",
                ));
            }
            let jira_snapshot = patch.jira_snapshot.unwrap_or(previous.jira_snapshot);
            let jira_json = jira_snapshot.as_ref().map(|s| s.encode()).transpose()?;
            let title = match patch.title {
                Some(title) => validate_required_text("Session title", &title, TITLE_MAX_LENGTH)?,
                None => previous.title,
            };
            let session_context = validate_optional_text(
                "Session Context",
                patch.session_context.unwrap_or(previous.session_context),
                SESSION_NOTES_MAX_LENGTH,
            )?;
            let objective_notes = validate_optional_text(
                "Objective Notes",
                patch.objective_notes.unwrap_or(previous.objective_notes),
                SESSION_NOTES_MAX_LENGTH,
            )?;
            let environment = validate_optional_text(
                "environment",
                patch.environment.unwrap_or(previous.environment),
                SESSION_ENVIRONMENT_MAX_LENGTH,
            )?;
            let build_version = validate_optional_text(
                "build/version",
                patch.build_version.unwrap_or(previous.build_version),
                SESSION_BUILD_VERSION_MAX_LENGTH,
            )?;
            let related_reference = validate_optional_text(
                "related reference",
                patch
                    .related_reference
                    .unwrap_or(previous.related_reference),
                SESSION_RELATED_REFERENCE_MAX_LENGTH,
            )?;
            let timebox_minutes = validate_optional_range(
                "Timebox",
                patch.timebox_minutes.unwrap_or(previous.timebox_minutes),
                SESSION_TIMEBOX_MINUTES_RANGE,
            )?;
            let debrief_notes = validate_optional_text(
                "Debrief notes",
                patch.debrief_notes.unwrap_or(previous.debrief_notes),
                SESSION_DEBRIEF_NOTES_MAX_LENGTH,
            )?;
            let (testing_percent, bug_percent, setup_percent) = validate_time_split((
                patch.testing_percent.unwrap_or(previous.testing_percent),
                patch.bug_percent.unwrap_or(previous.bug_percent),
                patch.setup_percent.unwrap_or(previous.setup_percent),
            ))?;
            let acceptance_criteria = validate_optional_text(
                "Acceptance criteria",
                patch
                    .acceptance_criteria
                    .unwrap_or(previous.acceptance_criteria),
                SESSION_ACCEPTANCE_CRITERIA_MAX_LENGTH,
            )?;

            tx.execute(
                "UPDATE sessions SET
                    title = ?1,
                    session_context = ?2,
                    objective_notes = ?3,
                    environment = ?4,
                    build_version = ?5,
                    related_reference = ?6,
                    updated_at = ?7,
                    timebox_minutes = ?8,
                    debrief_notes = ?9,
                    testing_percent = ?10,
                    bug_percent = ?11,
                    setup_percent = ?12,
                    acceptance_criteria = ?13, jira_snapshot = ?14
                 WHERE id = ?15",
                params![
                    title,
                    session_context,
                    objective_notes,
                    environment,
                    build_version,
                    related_reference,
                    now,
                    timebox_minutes,
                    debrief_notes,
                    testing_percent,
                    bug_percent,
                    setup_percent,
                    acceptance_criteria,
                    jira_json,
                    id
                ],
            )?;

            session(tx, id)?.ok_or_else(|| QaScribeError::NotFound(id.to_string()))
        })
    }

    pub fn delete_session(&self, id: &str) -> Result<()> {
        self.database.with_immediate_tx(|tx| {
            super::require_session(tx, id)?;
            let mut statement =
                tx.prepare("SELECT relative_path FROM attachments WHERE session_id = ?1")?;
            let paths = statement
                .query_map([id], |row| row.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for path in paths {
                if !crate::attachments::is_exact_attachment_path(&path, id) {
                    return Err(crate::error::validation(
                        "stored attachment cleanup path is invalid",
                    ));
                }
                tx.execute(
                    "INSERT INTO attachment_cleanup (relative_path, session_id) VALUES (?1, ?2)
                     ON CONFLICT(relative_path) DO NOTHING",
                    params![path, id],
                )?;
                let queued: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM attachment_cleanup
                     WHERE relative_path = ?1 AND session_id = ?2)",
                    params![path, id],
                    |row| row.get(0),
                )?;
                if !queued {
                    return Err(crate::error::validation(
                        "attachment cleanup intent could not be stored",
                    ));
                }
            }
            if tx.execute("DELETE FROM sessions WHERE id = ?1", [id])? == 0 {
                return Err(QaScribeError::NotFound(id.to_string()));
            }
            Ok(())
        })
    }
}

fn session(connection: &Connection, id: &str) -> Result<Option<Session>> {
    connection
        .query_row(
            &format!("SELECT {SESSION_COLUMNS}, jira_snapshot FROM sessions WHERE id = ?1"),
            [id],
            map_session,
        )
        .optional()
        .map_err(Into::into)
}

fn count_testware_drafts(connection: &Connection, session_id: &str) -> Result<i64> {
    connection
        .query_row(
            "SELECT COUNT(*) FROM drafts WHERE session_id = ?1 AND kind = 'testware'",
            [session_id],
            |row| row.get(0),
        )
        .map_err(Into::into)
}

fn count_findings(connection: &Connection, session_id: &str) -> Result<i64> {
    connection
        .query_row(
            "SELECT COUNT(*) FROM findings WHERE session_id = ?1",
            [session_id],
            |row| row.get(0),
        )
        .map_err(Into::into)
}
