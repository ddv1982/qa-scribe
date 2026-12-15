// Consolidated integration test crate for `qa-scribe-core`.
// Compiling all integration suites into one binary avoids linking 15 separate
// executables (~205 MiB) on every core change while keeping every suite
// modular and filterable via `cargo test -p qa-scribe-core <module_name>`.

mod attachment_cleanup;
mod chat_competing_stages;
mod chat_context;
mod chat_conversation_ownership;
mod chat_image_cleanup;
mod chat_questions;
mod chat_refinement;
mod chat_retry_context;
mod chat_storage;
mod creation_migrations;
mod model_evidence;
mod record_write_guards;
mod saved_proposal_recovery;
mod session_storage;
mod test_run_conversation;
