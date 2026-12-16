use qa_scribe_core::{
    domain::{Finding, FindingDraft, FindingLibraryItem, FindingPatch},
    services::SessionService,
};
use tauri::{AppHandle, Manager, State};

use crate::{commands::CommandError, settings::AppState};

#[tauri::command]
pub fn create_finding(
    state: State<'_, AppState>,
    draft: FindingDraft,
) -> Result<Finding, CommandError> {
    state.with_service(|service| service.create_finding(draft))
}

#[tauri::command]
pub fn list_findings(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<Finding>, CommandError> {
    state.with_service(|service| service.list_findings(&session_id))
}

#[tauri::command]
pub async fn list_finding_library(app: AppHandle) -> Result<Vec<FindingLibraryItem>, CommandError> {
    super::files::attachment_task("Finding library load", move || {
        app.state::<AppState>()
            .with_service(SessionService::list_finding_library)
    })
    .await
}

#[tauri::command]
pub fn update_finding(
    state: State<'_, AppState>,
    id: String,
    patch: FindingPatch,
    guard: qa_scribe_core::domain::RecordWriteGuard,
) -> Result<qa_scribe_core::domain::RecordWriteOutcome<Finding>, CommandError> {
    state.with_service(|service| service.update_finding(&id, patch, guard))
}

#[tauri::command]
pub fn delete_finding(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    state.with_service(|service| service.delete_finding(&id))
}
