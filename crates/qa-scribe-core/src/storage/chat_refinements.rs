use crate::{Result, chat::MAX_STORED_RECORD_BYTES};
use rusqlite::Transaction;

pub(super) fn migrate(tx: &Transaction<'_>, found: i32) -> Result<()> {
    // A stage contains before and after. A staged proposal also includes
    // both records, the original target and the patch. Allow one extra
    // snapshot for identifiers, the patch and JSON framing in each row.
    let tables = format!(
        "CREATE TABLE IF NOT EXISTS chat_refinements (
 id TEXT PRIMARY KEY,
 draft_id TEXT NOT NULL REFERENCES chat_drafts(id) ON DELETE CASCADE,
 user_message_id TEXT NOT NULL UNIQUE REFERENCES chat_messages(id) ON DELETE CASCADE,
 assistant_message_id TEXT NOT NULL UNIQUE REFERENCES chat_messages(id) ON DELETE CASCADE,
 proposal_json TEXT NOT NULL CHECK(length(CAST(proposal_json AS BLOB)) <= {proposal_limit})
);
CREATE TABLE IF NOT EXISTS chat_note_undo (
 proposal_id TEXT PRIMARY KEY REFERENCES chat_refinements(id) ON DELETE CASCADE,
 before_body TEXT NOT NULL,
 before_json TEXT,
 before_format TEXT,
 before_fingerprint TEXT NOT NULL,
 applied_fingerprint TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_visual_undo (
 proposal_id TEXT PRIMARY KEY REFERENCES chat_refinements(id) ON DELETE CASCADE,
 record_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
 before_title TEXT NOT NULL,
 before_body TEXT NOT NULL,
 before_json TEXT,
 before_format TEXT NOT NULL,
 before_metadata TEXT,
 before_at TEXT NOT NULL,
 applied_base TEXT NOT NULL,
 applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_editor_stages (
 id TEXT PRIMARY KEY,
 proposal_id TEXT NOT NULL UNIQUE REFERENCES chat_refinements(id) ON DELETE CASCADE,
 stage_json TEXT NOT NULL CHECK(length(CAST(stage_json AS BLOB)) <= {stage_limit})
);
",
        proposal_limit = 6 * MAX_STORED_RECORD_BYTES,
        stage_limit = 3 * MAX_STORED_RECORD_BYTES
    );
    let rebuild = found < 33 && tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='chat_refinements')",
        [], |row| row.get::<_,bool>(0),
    )?;
    // Older versions may be missing one or more of the dependent tables.
    tx.execute_batch(&tables)?;
    if rebuild {
        // Keep foreign keys enabled. Move the entire group to avoid cascading
        // deletion of staged edits or undo records when replacing the parent.
        let group = [
            "chat_refinements",
            "chat_editor_stages",
            "chat_note_undo",
            "chat_visual_undo",
        ];
        for table in group {
            tx.execute_batch(&format!("ALTER TABLE {table} RENAME TO {table}_old;"))?;
        }
        tx.execute_batch(&tables)?;
        for table in group {
            tx.execute_batch(&format!(
                "INSERT INTO {table} SELECT * FROM {table}_old ORDER BY rowid;"
            ))?;
        }
        for table in group.into_iter().rev() {
            tx.execute_batch(&format!("DROP TABLE {table}_old;"))?;
        }
    }
    tx.execute_batch(SCHEMA)?;
    Ok(())
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS chat_response_contracts (
 message_id TEXT PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
 contract_json TEXT NOT NULL CHECK(length(CAST(contract_json AS BLOB)) <= 1024)
);
CREATE TABLE IF NOT EXISTS chat_note_retry_sources (
 message_id TEXT PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
 turn_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS chat_contract_immutable BEFORE UPDATE ON chat_response_contracts
BEGIN SELECT RAISE(ABORT, 'Response contract is immutable'); END;
CREATE TRIGGER IF NOT EXISTS chat_refinement_editable_update BEFORE UPDATE ON chat_refinements
WHEN EXISTS(SELECT 1 FROM chat_drafts WHERE id = OLD.draft_id AND (submitted_at IS NOT NULL OR archived = 1))
BEGIN SELECT RAISE(ABORT, 'Conversation is read-only'); END;
CREATE INDEX IF NOT EXISTS idx_chat_visual_undo_record ON chat_visual_undo(record_id);
CREATE TRIGGER IF NOT EXISTS chat_stage_immutable BEFORE UPDATE ON chat_editor_stages
BEGIN SELECT RAISE(ABORT, 'Editor stage is immutable'); END;
";
