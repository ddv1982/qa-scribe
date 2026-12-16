use super::{
    CommandError,
    ai::streaming_exec::run_generation_command_streaming,
    providers::{codex_mcp_inventory_for_job, provider_readiness_for_job},
};
use crate::{
    jobs::{JobControl, JobStore},
    settings::AppState,
};
use qa_scribe_core::{
    ai::{
        codex_read_sources::{CodexAtlassianStatus, codex_disallowed_tool_call},
        generation_tools::{GenerationToolPolicy, generation_command_filtered},
    },
    domain::{AiProvider, AppSettings, GenerationReadSource, JiraSnapshot, JiraStory},
    jira::{Evidence, JiraRequest, lookup_prompt, reference},
};
use tauri::{AppHandle, Manager, ipc::Channel};

#[tauri::command]
#[specta::specta]
pub async fn read_jira_story(
    app: AppHandle,
    request: JiraRequest,
    started: Channel<String>,
) -> Result<JiraStory, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let jobs = app.state::<JobStore>();
        let (settings, session) =
            state.with_service(|s| Ok((s.get_settings()?, s.get_session(&request.session_id)?)))?;
        let session = session.ok_or_else(|| CommandError::not_found("Open the Session again."))?;
        let id = uuid::Uuid::new_v4().to_string();
        let (_, control) = jobs.insert_generation_job(id.clone(), session.id, "jira".into())?;
        let result = started
            .send(id.clone())
            .map_err(|_| "The Jira review closed.".to_string())
            .and_then(|_| {
                read(
                    &settings,
                    session.jira_snapshot.as_ref(),
                    &request,
                    &control,
                )
            });
        let done = control
            .run_if_not_cancelled(|| match &result {
                Ok(_) => jobs.complete(&id),
                Err(error) => jobs.fail(&id, error),
            })
            .map_err(CommandError::internal)?;
        if let Some(done) = done {
            done?;
        } else {
            jobs.mark_cancelled(&id)?;
            return Err(CommandError::validation("Jira import cancelled."));
        }
        result.map_err(CommandError::validation)
    })
    .await
    .map_err(|_| CommandError::internal("The Jira import worker stopped."))?
}

fn read(
    settings: &AppSettings,
    previous: Option<&JiraSnapshot>,
    req: &JiraRequest,
    control: &JobControl,
) -> Result<JiraStory, String> {
    let target = reference(&req.reference)?;
    if req.focus.chars().count() > 1000
        || req.attachments.len() > 4
        || req.attachments.iter().any(|a| {
            a.name.is_empty()
                || a.name.len() > 200
                || a.text.len() > 16000
                || a.text.trim().is_empty()
        })
    {
        return Err(
            "Use up to four text files of 16 KB each and a focus of at most 1,000 characters."
                .into(),
        );
    }
    let provider = settings.selected_ai_provider;
    if provider == AiProvider::CopilotCli {
        return Err("Select Codex or Claude Code in Settings to read Jira.".into());
    }
    if !settings
        .generation_read_sources
        .contains(&GenerationReadSource::Jira)
    {
        return Err("Enable Jira issues under Generate may read in Settings.".into());
    }
    let mut prefs = settings.jira_import.clone().unwrap_or_default();
    prefs.confluence &= settings
        .generation_read_sources
        .contains(&GenerationReadSource::Confluence);
    let mut tools = vec!["getAccessibleAtlassianResources", "getJiraIssue"];
    if prefs.comments {
        tools.push("listJiraIssueComments");
    }
    let mut policy = GenerationToolPolicy {
        read_sources: vec![GenerationReadSource::Jira],
        ..Default::default()
    };
    if prefs.confluence {
        tools.push("getConfluenceContent");
        policy.read_sources.push(GenerationReadSource::Confluence);
    }
    let ready = provider_readiness_for_job(provider, control);
    if !ready.descriptor.status.is_ready() {
        return Err(ready.descriptor.reason);
    }
    if provider == AiProvider::CodexCli {
        let inventory = codex_mcp_inventory_for_job(control, &policy.read_sources)?;
        if inventory.atlassian != Some(CodexAtlassianStatus::SignedIn) {
            return Err("Sign in to Atlassian for Codex in Settings.".into());
        }
        policy.codex_atlassian = inventory.atlassian;
        policy.codex_mcp_servers = inventory.servers_to_disable;
    }
    let run = |prompt: &str, policy: &GenerationToolPolicy| {
        if control.is_cancelled() {
            return Err("Jira import cancelled.".to_string());
        }
        let model = settings
            .selected_ai_models_by_provider
            .get(&provider)
            .and_then(|m| m.as_deref())
            .or(settings.selected_ai_model.as_deref())
            .unwrap_or("default");
        let effort = settings
            .selected_ai_reasoning_efforts_by_provider
            .get(&provider)
            .and_then(|e| e.as_deref())
            .filter(|s| *s != "model-recommended");
        let command = generation_command_filtered(
            provider,
            prompt,
            model,
            effort,
            false,
            policy,
            Some(&tools),
        )?;
        let output = run_generation_command_streaming(&command, control, |_| {})
            .map_err(|_| "Jira import failed. Check the provider and try again.")?;
        if !output.success()
            || codex_disallowed_tool_call(output.codex_events(), &policy.read_sources).is_some()
        {
            return Err(
                "Jira import could not complete. Check your provider and Atlassian access.".into(),
            );
        }
        Ok(output)
    };
    let lookup = run(&lookup_prompt(&target, &prefs), &policy)?;
    let evidence = Evidence::collect(&lookup, &target, req, &prefs)?;
    policy.read_sources.clear();
    policy.codex_atlassian = None;
    let extraction = run(&evidence.prompt(&prefs, previous), &policy)?;
    evidence.extract(&extraction.response_text()?)
}
