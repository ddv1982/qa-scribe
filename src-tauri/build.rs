fn main() {
    // `tauri::generate_context!` embeds `frontend/dist` at macro-expansion
    // time, but cargo does not watch those files on its own — a rebuilt
    // frontend would otherwise ship inside a stale binary until something
    // else forces this crate to recompile.
    emit_rerun_if_changed_recursive(std::path::Path::new("../frontend/dist"));

    const COMMANDS: &[&str] = &[
        "read_note_source",
        "prepare_creation_save",
        "commit_creation_save",
        "abort_creation_save",
        "copy_local_image_to_clipboard",
        "read_jira_story",
        "skip_jira_sources",
        "open_jira_source",
        "get_settings",
        "update_settings",
        "list_sessions",
        "list_recent_sessions",
        "create_session",
        "reopen_session",
        "open_session_note_state",
        "update_session",
        "delete_session",
        "retry_attachment_cleanup",
        "create_entry",
        "list_entries",
        "update_entry",
        "create_finding",
        "list_findings",
        "list_finding_library",
        "update_finding",
        "create_draft",
        "list_drafts",
        "list_draft_library",
        "update_draft",
        "delete_draft",
        "delete_finding",
        "list_azure_log_subscriptions",
        "list_application_insights_components",
        "sign_in_azure_cli",
        "check_application_log_access",
        "capture_application_logs",
        "cancel_application_log_query",
        "get_application_log_details",
        "detach_application_logs",
        "recent_application_log_queries",
        "start_test_run",
        "get_test_run",
        "list_test_runs",
        "set_test_case_result",
        "save_test_case_notes",
        "apply_test_run_suggestion",
        "apply_all_test_run_suggestions",
        "undo_test_run_suggestion",
        "link_test_case_finding",
        "delete_test_run",
        "start_ai_action_job",
        "get_ai_action_job_status",
        "list_active_ai_action_jobs",
        "cancel_ai_action_job",
        "get_chat",
        "begin_record_chat",
        "begin_test_run_chat",
        "get_conversation",
        "activate_conversation",
        "list_chat_history",
        "resolve_refinement",
        "apply_refinement",
        "review_visual_refinement",
        "apply_visual_refinement",
        "apply_note_refinement",
        "save_chat_composer",
        "import_chat_image",
        "restart_chat",
        "submit_chat",
        "start_chat_job",
        "decide_chat_permission",
        "import_clipboard_screenshot",
        "delete_attachment",
        "get_provider_status",
        "refresh_provider_status",
        "get_codex_atlassian_status",
        "sign_in_codex_atlassian",
        "sign_out_codex_atlassian",
        "get_attachment_preview_data_url",
        "read_clipboard_image_data_url",
        "read_chat_clipboard_image_data_url",
        "copy_attachment_image_to_clipboard",
        "copy_html_to_clipboard",
    ];

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("Tauri build should register the explicit command manifest");
}

/// Watching the directory itself only catches added/removed entries, so every
/// file is emitted individually; content edits to an existing file (e.g. a
/// regenerated `index.html`) must also trigger a rebuild.
fn emit_rerun_if_changed_recursive(path: &std::path::Path) {
    println!("cargo:rerun-if-changed={}", path.display());
    let Ok(entries) = std::fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        let entry_path = entry.path();
        if entry_path.is_dir() {
            emit_rerun_if_changed_recursive(&entry_path);
        } else {
            println!("cargo:rerun-if-changed={}", entry_path.display());
        }
    }
}
