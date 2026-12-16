use jiff::{Timestamp, fmt::temporal::DateTimePrinter};
use rusqlite::OptionalExtension;
use std::time::Instant;
use uuid::Uuid;

use crate::{QaScribeError, Result, storage::Database};

pub(crate) mod attachments;
mod chat;
mod chat_context;
mod chat_conversations;
mod chat_images;
mod chat_log_evidence;
mod chat_note_updates;
mod chat_questions;
mod chat_refinements;
mod chat_responses;
mod chat_updates;
mod chat_visuals;
pub use chat_questions::readable_message as readable_chat_message;
mod chat_rows;
mod chat_submission;
mod chat_turns;
pub(crate) mod creation;
mod drafts;
mod entries;
mod findings;
mod generation;
mod record_bases;
mod rich_body;
mod sessions;
mod settings;
pub(crate) mod test_run_notes;
pub use test_run_notes::PreparedTestCaseNotes;
mod test_run_log_evidence;
mod test_run_report;
pub use test_run_report::TestRunChatSnapshot;
mod test_run_suggestion_updates;
mod test_run_suggestions;
mod test_runs;

pub struct SessionService {
    database: Database,
}

impl SessionService {
    /// Builds a service around an already-open database. Sweeps any AI Runs
    /// left `running` from a previous process (e.g. the app was killed mid
    /// generation), so every consumer that constructs a `SessionService` gets
    /// crash recovery for free without having to remember to call it.
    pub fn new(database: Database) -> Result<Self> {
        let started = Instant::now();
        let service = Self { database };
        service.fail_orphaned_running_ai_runs()?;
        service.interrupt_orphaned_chat_turns()?;
        eprintln!(
            "qa-scribe startup session service initialized: elapsed_ms={}",
            started.elapsed().as_millis()
        );
        Ok(service)
    }

    pub fn in_memory() -> Result<Self> {
        Self::new(Database::in_memory()?)
    }

    pub fn database(&self) -> &Database {
        &self.database
    }
}

pub(crate) fn require_session(connection: &rusqlite::Connection, session_id: &str) -> Result<()> {
    let exists: Option<String> = connection
        .query_row(
            "SELECT id FROM sessions WHERE id = ?1",
            [session_id],
            |row| row.get(0),
        )
        .optional()?;
    exists
        .map(|_| ())
        .ok_or_else(|| QaScribeError::NotFound(session_id.to_string()))
}

/// Confirms that `table.id = row_id` exists and belongs to `session_id`.
///
/// Returns `QaScribeError::NotFound(row_id)` when the row does not exist at
/// all, and `QaScribeError::Validation(cross_session_message)` when the row
/// exists but belongs to a different Session — matching how each call site
/// already described that specific business rule to its caller (e.g. "Draft
/// AI Run must belong to the Session").
///
/// This backs every "referenced row must belong to the same Session" check
/// (Entries referenced by Attachments/Evidence Links, AI Runs/Generation
/// Contexts referenced by Drafts/AI Runs, etc.) with one query shape instead
/// of the ad-hoc `query_row` calls each call site used to hand-roll — those
/// raised a raw `QueryReturnedNoRows` for a missing row instead of a
/// `NotFound`, and `create_entry` had no such check at all, relying on the
/// database's foreign key constraint to surface a raw Sqlite error instead.
fn require_row_in_session(
    connection: &rusqlite::Connection,
    table: &str,
    row_id: &str,
    session_id: &str,
    cross_session_message: &str,
) -> Result<()> {
    let sql = format!("SELECT session_id FROM {table} WHERE id = ?1");
    let row_session_id: Option<String> = connection
        .query_row(&sql, [row_id], |row| row.get(0))
        .optional()?;
    match row_session_id {
        Some(actual_session_id) if actual_session_id == session_id => Ok(()),
        Some(_) => Err(crate::error::validation(cross_session_message)),
        None => Err(QaScribeError::NotFound(row_id.to_string())),
    }
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

fn now() -> String {
    DateTimePrinter::new()
        .precision(Some(3))
        .timestamp_to_string(&Timestamp::now())
}
