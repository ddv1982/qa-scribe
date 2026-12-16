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
    domain::{
        AiProvider, AppSettings, GenerationReadSource, JiraDepth, JiraPhase, JiraSnapshot,
        JiraStory,
    },
    jira::{Evidence, JiraRequest, Lookup, lookup_prompt, reference, retry_prompt},
};
use tauri::{AppHandle, Manager, ipc::Channel};

use std::time::Instant;

#[derive(Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JiraProgress {
    job_id: String,
    stage: String,
    optional: bool,
    completed: Vec<JiraPhase>,
    details: Vec<String>,
}

#[tauri::command]
pub fn skip_jira_sources(
    jobs: tauri::State<'_, JobStore>,
    job_id: String,
) -> Result<(), CommandError> {
    jobs.skip_jira_sources(&job_id).map_err(CommandError::from)
}

#[tauri::command]
pub async fn read_jira_story(
    app: AppHandle,
    request: JiraRequest,
    started: Channel<JiraProgress>,
) -> Result<JiraStory, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let jobs = app.state::<JobStore>();
        let (settings, session) =
            state.with_service(|s| Ok((s.get_settings()?, s.get_session(&request.session_id)?)))?;
        let session = session.ok_or_else(|| CommandError::not_found("Open the Session again."))?;
        let id = uuid::Uuid::new_v4().to_string();
        let (_, control) = jobs.insert_generation_job(id.clone(), session.id, "jira".into())?;
        let progress = |stage: &str, optional: bool, phases: &[JiraPhase], details: &[String]| {
            let _ = jobs.update_progress(&id, stage);
            started
                .send(JiraProgress {
                    job_id: id.clone(),
                    stage: stage.into(),
                    optional,
                    completed: phases.to_vec(),
                    details: details.to_vec(),
                })
                .map_err(|_| "The Jira review closed.".to_string())
        };
        let result = read(
            &settings,
            session.jira_snapshot.as_ref(),
            &request,
            &control,
            progress,
        );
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
    progress: impl Fn(&str, bool, &[JiraPhase], &[String]) -> Result<(), String>,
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
    prefs.depth = req.depth.unwrap_or(prefs.depth);
    if prefs.depth == JiraDepth::Quick {
        prefs.comments = false;
        prefs.subtasks = false;
        prefs.confluence = false;
    }
    prefs.linked_issues &= prefs.depth == JiraDepth::Thorough;
    progress("Checking provider access", false, &[], &[])?;
    let mut policy = GenerationToolPolicy {
        read_sources: vec![GenerationReadSource::Jira],
        ..Default::default()
    };
    if prefs.confluence {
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
    let low_supported = ready.descriptor.models.iter().any(|m| {
        (m.id == model || (model == "default" && m.is_default))
            && m.reasoning_efforts.iter().any(|e| e == "low")
    });
    let retrieval = if low_supported && !matches!(effort, Some("none" | "minimal" | "off")) {
        Some("low")
    } else {
        effort
    };
    let mut phases = vec![];
    let run = |prompt: &str,
               policy: &GenerationToolPolicy,
               tools: &[&str],
               name: &str,
               phases: &mut Vec<JiraPhase>| {
        if control.is_cancelled() {
            return Err("Jira import cancelled.".to_string());
        }
        let start = Instant::now();
        let command = generation_command_filtered(
            provider,
            prompt,
            model,
            if tools.is_empty() { effort } else { retrieval },
            false,
            policy,
            Some(tools),
        )?;
        let result = run_generation_command_streaming(&command, control, |_| {});
        let mut phase = JiraPhase {
            name: name.into(),
            elapsed_ms: start.elapsed().as_millis() as u32,
            ..Default::default()
        };
        if let Ok(output) = &result {
            usage(output, &mut phase);
        }
        phases.push(phase);
        let output = result.map_err(|error| {
            let reason = error.message.to_ascii_lowercase();
            if reason.contains("timed out") || reason.contains("watchdog") {
                format!("{name} timed out. Try Quick import or retry with fewer sources.")
            } else if reason.contains("output exceeded") {
                format!("{name} exceeded the output limit. Try Quick import.")
            } else {
                format!("{name} could not run. Check the selected provider in Settings.")
            }
        })?;
        if !output.success()
            || codex_disallowed_tool_call(output.codex_events(), &policy.read_sources).is_some()
        {
            return Err(
                "Jira import could not complete. Check your provider and Atlassian access.".into(),
            );
        }
        Ok(output)
    };
    let retry = req.retry_source.as_deref();
    if retry.is_some()
        && (target.site.is_none()
            || !req.attachments.is_empty()
            || prefs.depth == JiraDepth::Quick
            || (retry.is_some_and(|s| s.ends_with("/comments")) && !prefs.comments))
    {
        return Err("Check the story link and enabled sources before retrying.".into());
    }
    let primary_phase = if retry.is_some() {
        "Verifying story link"
    } else {
        "Jira story"
    };
    progress(primary_phase, false, &phases, &[])?;
    let prompt = if retry.is_some() {
        retry_prompt(&target, &prefs)
    } else {
        lookup_prompt(&target, &prefs)
    };
    let output = run(
        &prompt,
        &policy,
        &["getAccessibleAtlassianResources", "getJiraIssue"],
        primary_phase,
        &mut phases,
    )?;
    let mut lookup = Lookup::new(&output, &target, &prefs)?;
    if let Some(source) = retry {
        lookup.restrict_to(source)?;
    }
    drop(output);
    let mut partial = None;
    let extra = if let Some((prompt, tools)) = lookup.follow_up() {
        let stage = format!(
            "Reading {}",
            tools
                .iter()
                .map(|t| match *t {
                    "listJiraIssueComments" => "comments",
                    "getJiraIssue" => "related issues",
                    _ => "linked Confluence pages",
                })
                .collect::<Vec<_>>()
                .join(", ")
        );
        if retry.is_some() {
            progress("Reading selected source", false, &phases, &[])?;
            Some(run(
                &prompt,
                &policy,
                &tools,
                "Selected source",
                &mut phases,
            )?)
        } else {
            match control.optional_read(|| {
                progress(&stage, true, &phases, &[])?;
                run(&prompt, &policy, &tools, "Optional sources", &mut phases)
            }) {
                Some(Ok(output)) => Some(output),
                result => {
                    partial = Some(if result.is_none() {
                        "Optional lookup skipped. Review the available sources."
                    } else {
                        "Optional lookup failed. Review the available sources."
                    });
                    None
                }
            }
        }
    } else {
        None
    };
    if control.is_cancelled() {
        return Err("Jira import cancelled.".into());
    }
    let previous = previous.filter(|_| retry.is_none());
    let mut evidence = Evidence::from_lookup(lookup, extra.as_ref(), req, &prefs)?;
    if let Some(message) = partial {
        evidence.add_warning(message);
    }
    let model_key = format!("{provider:?}/{model}/{effort:?}");
    evidence.report.phases = phases;
    if let Some(story) = evidence.reuse(previous, &prefs, &model_key) {
        return Ok(story);
    }
    progress(
        "Extracting requirements",
        false,
        &evidence.report.phases,
        &evidence.report.details,
    )?;
    policy.read_sources.clear();
    policy.codex_atlassian = None;
    let mut prompt = evidence.prompt(&prefs, previous);
    if retry.is_some() {
        prompt.push_str("\nSupplementary source only. Report supported additional facts or rules. Do not invent gaps about the rest of the story.");
    }
    for attempt in 0..=1 {
        let phase = if attempt == 0 {
            "Extraction"
        } else {
            "Extraction retry"
        };
        let output = run(&prompt, &policy, &[], phase, &mut evidence.report.phases)?;
        match evidence.extract_recorded(&output.response_text()?, &prefs, &model_key) {
            Ok(story) => return Ok(story),
            Err(error) if attempt == 0 => {
                progress(
                    "Retrying extraction from the same evidence",
                    false,
                    &evidence.report.phases,
                    &evidence.report.details,
                )?;
                prompt.push_str(&format!("\nRetry: {error} Return valid JSON. Every quote must be a verbatim substring of the named source. Do not rely on summary fields alone."));
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!()
}

// Use only terminal usage, never add streamed deltas to the provider total.
fn usage(output: &qa_scribe_core::ai::ProviderGenerationOutput, phase: &mut JiraPhase) {
    let event = output
        .claude_events()
        .rfind(|e| e["type"] == "result" && e["parent_tool_use_id"].is_null())
        .or_else(|| {
            output
                .codex_events()
                .rfind(|e| e["type"] == "turn.completed")
        });
    let Some(event) = event else { return };
    let usage = &event["usage"];
    let tokens = |key: &str| usage[key].as_u64().and_then(|n| u32::try_from(n).ok());
    phase.input_tokens = tokens("input_tokens");
    phase.output_tokens = tokens("output_tokens");
    phase.cache_read_tokens =
        tokens("cache_read_input_tokens").or_else(|| tokens("cached_input_tokens"));
    phase.cache_write_tokens = tokens("cache_creation_input_tokens");
}

// Only open canonical Jira Cloud issue, comment and Confluence page destinations.
// Do not forward arbitrary query strings or connector-supplied URLs to the OS.
fn source_url(link: &str) -> Option<String> {
    let numeric = |s: &str| !s.is_empty() && s.len() <= 24 && s.bytes().all(|b| b.is_ascii_digit());
    if let Some((site, page)) = link.split_once("/wiki/pages/viewpage.action?pageId=") {
        let origin = reference(&format!("{site}/browse/QA-1")).ok()?.site?;
        return (numeric(page) && origin == site).then(|| link.to_owned());
    }
    let (base, comment) = link
        .split_once("?focusedCommentId=")
        .map_or((link, None), |(url, id)| (url, Some(id)));
    let target = reference(base).ok()?;
    (format!("{}/browse/{}", target.site?, target.key) == base && comment.is_none_or(numeric))
        .then(|| link.to_owned())
}

#[tauri::command]
pub async fn open_jira_source(link: String) -> Result<(), CommandError> {
    let url =
        source_url(&link).ok_or_else(|| CommandError::validation("Invalid Jira source link."))?;
    let program = if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    };
    tauri::async_runtime::spawn_blocking(move || {
        std::process::Command::new(program).arg(url).status()
    })
    .await
    .ok()
    .and_then(Result::ok)
    .filter(|s| s.success())
    .map(|_| ())
    .ok_or_else(|| {
        CommandError::internal("Could not launch the browser. Copy the source link instead.")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use qa_scribe_core::ai::{GenerationOutputFormat, ProviderGenerationOutput};

    #[test]
    fn only_canonical_source_destinations_can_leave_the_app() {
        for link in [
            "https://example.atlassian.net/browse/SHOP-412?focusedCommentId=18",
            "https://example.atlassian.net/wiki/pages/viewpage.action?pageId=123",
        ] {
            assert_eq!(source_url(link).as_deref(), Some(link));
        }
        for link in [
            "file:///etc/hosts",
            "https://example.org/browse/SHOP-1",
            "https://example.atlassian.net/browse/SHOP-1?next=x",
            "https://example.atlassian.net/wiki/pages/viewpage.action?pageId=123&next=x",
        ] {
            assert!(source_url(link).is_none());
        }
    }

    #[test]
    fn reports_terminal_usage_without_adding_deltas_or_inventing_missing_tokens() {
        let mut phase = JiraPhase::default();
        let mut output = ProviderGenerationOutput {
            exit_success: Some(true),
            stdout: br#"{"type":"assistant","usage":{"input_tokens":8}}
{"type":"result","usage":{"input_tokens":25,"output_tokens":5,"cache_read_input_tokens":3}}"#
                .to_vec(),
            stderr: vec![],
            assistant_text: None,
            output_format: GenerationOutputFormat::ClaudeStreamJson,
            cancelled: false,
            model_report: None,
        };
        usage(&output, &mut phase);
        assert_eq!(
            (
                phase.input_tokens,
                phase.output_tokens,
                phase.cache_read_tokens
            ),
            (Some(25), Some(5), Some(3))
        );
        output.output_format = GenerationOutputFormat::CodexJsonl;
        output.stdout =
            br#"{"type":"turn.completed","usage":{"input_tokens":12,"cached_input_tokens":8}}"#
                .to_vec();
        usage(&output, &mut phase);
        assert_eq!(
            (
                phase.input_tokens,
                phase.output_tokens,
                phase.cache_read_tokens
            ),
            (Some(12), None, Some(8))
        );
    }
}
