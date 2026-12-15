use qa_scribe_core::domain::{Draft, DraftCreate, DraftLibraryItem, DraftPatch};
use tauri::{AppHandle, Manager, State};

use crate::{commands::CommandError, settings::AppState};
use qa_scribe_core::services::SessionService;

#[tauri::command]
#[specta::specta]
pub fn create_draft(state: State<'_, AppState>, draft: DraftCreate) -> Result<Draft, CommandError> {
    state.with_service(|service| service.create_draft(draft))
}

#[tauri::command]
#[specta::specta]
pub fn list_drafts(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<Draft>, CommandError> {
    state.with_service(|service| service.list_drafts(&session_id))
}

#[tauri::command]
#[specta::specta]
pub async fn list_draft_library(app: AppHandle) -> Result<Vec<DraftLibraryItem>, CommandError> {
    super::files::attachment_task("Draft library load", move || {
        app.state::<AppState>()
            .with_service(SessionService::list_draft_library)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn update_draft(
    state: State<'_, AppState>,
    id: String,
    patch: DraftPatch,
    guard: qa_scribe_core::domain::RecordWriteGuard,
) -> Result<qa_scribe_core::domain::RecordWriteOutcome<Draft>, CommandError> {
    state.with_service(|service| service.update_draft(&id, patch, guard))
}

#[tauri::command]
#[specta::specta]
pub fn delete_draft(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    state.with_service(|service| service.delete_draft(&id))
}
