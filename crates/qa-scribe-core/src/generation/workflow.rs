//! The AI generation workflow: prepare a prompt + AiRun from session
//! material, then route a provider's output into the right record (testware
//! Draft, Finding with evidence links, or an updated note Entry).
//!
//! Provider execution itself happens between the two steps, behind
//! [`crate::ai::ProviderExecutor`]; the caller passes the resulting
//! [`ProviderGenerationOutput`] (or an error string) to the finish step.

use serde::{Deserialize, Serialize};

use crate::{
    QaScribeError, Result,
    ai::{
        GenerationOutputFormat, ProviderGenerationOutput,
        codex_read_sources::{codex_disallowed_tool_call, codex_failed_lookups},
        generation_tools::effective_read_sources,
        read_source_availability::{UnavailableReadSource, unavailable_read_sources},
    },
    domain::{
        AiProvider, AiRun, Attachment, Draft, DraftCreate, DraftKind, Entry, EntryPatch, Finding,
        FindingDraft, FindingKind, GenerationContext, GenerationReadSource, TITLE_MAX_LENGTH,
    },
    services::SessionService,
};

use super::{
    ActionPromptKind, OutputMarker, PromptSession, managed_attachment_ids_from_html,
    parse_rich_html_fragment_response,
    preferences::{
        TestwareGenerationPreferences, testware_metadata_json, testware_preferences_prompt,
    },
    preserve_managed_attachment_images, project_html_to_prompt_text, render_action_prompt,
    sanitize_generated_rich_html,
};

#[derive(Clone, Copy, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum GenerateAiActionKind {
    Testware,
    Finding,
    Summary,
}

impl GenerateAiActionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            GenerateAiActionKind::Testware => "testware",
            GenerateAiActionKind::Finding => "finding",
            GenerateAiActionKind::Summary => "summary",
        }
    }

    pub fn prompt_version(self) -> &'static str {
        match self {
            GenerateAiActionKind::Testware => "testware-v5",
            GenerateAiActionKind::Finding => "finding-v4",
            GenerateAiActionKind::Summary => "note-summary-v6",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            GenerateAiActionKind::Testware => "Generate test cases",
            GenerateAiActionKind::Finding => "Create finding",
            GenerateAiActionKind::Summary => "Summarize notes",
        }
    }

    fn prompt_kind(self) -> ActionPromptKind {
        match self {
            GenerateAiActionKind::Testware => ActionPromptKind::Testware,
            GenerateAiActionKind::Finding => ActionPromptKind::Finding,
            GenerateAiActionKind::Summary => ActionPromptKind::Summary,
        }
    }
}

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GenerateAiActionRequest {
    pub session_id: String,
    pub provider: AiProvider,
    pub model: String,
    pub reasoning_effort: Option<String>,
    pub action: GenerateAiActionKind,
    #[specta(optional)]
    pub note_entry_id: Option<String>,
    #[specta(optional)]
    pub expected_note_revision: Option<i64>,
    #[specta(optional)]
    pub testware_preferences: Option<TestwareGenerationPreferences>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GenerateAiActionResult {
    pub generation_context: GenerationContext,
    pub ai_run: AiRun,
    pub draft: Option<Draft>,
    pub finding: Option<Finding>,
    pub note_entry: Option<Entry>,
    /// Enabled read sources Claude Code could not offer this run. The run
    /// still succeeds; the app warns that the result may lack their context.
    pub unavailable_read_sources: Vec<UnavailableReadSource>,
}

/// Everything the prepare step persisted and derived: the AiRun to complete
/// or fail, the rendered prompt, and the source material the finish step
/// needs for evidence preservation. `output_marker` is the per-generation
/// sentinel the prompt asked the model to wrap its fragment in; the finish
/// step needs the same marker to extract the fragment from the response.
pub struct PreparedGeneration {
    pub session_id: String,
    pub session_title: String,
    pub generation_context: GenerationContext,
    pub ai_run: AiRun,
    pub prompt: String,
    pub output_marker: OutputMarker,
    pub selected_note_id: Option<String>,
    pub selected_note_body: Option<String>,
    pub attachments: Vec<Attachment>,
    /// Read-only sources this run may look up; empty means no tools at all.
    pub read_sources: Vec<GenerationReadSource>,
    /// Sources the executor found unavailable before starting a Codex run
    /// (Claude Code reports its own in the output stream instead).
    pub unavailable_read_sources: Vec<UnavailableReadSource>,
}

pub fn prepare_ai_action_generation(
    service: &SessionService,
    request: &GenerateAiActionRequest,
) -> Result<PreparedGeneration> {
    let mut settings = service.get_settings()?;
    settings.generation_read_sources =
        effective_read_sources(request.provider, &settings.generation_read_sources);
    let captured = service.capture_action_material(request)?;
    let session = captured.session;
    if matches!(request.action, GenerateAiActionKind::Testware) && session.jira_snapshot.is_some() {
        settings.generation_read_sources.clear();
    }
    let note_entry = captured.note.as_ref();
    let attachments = captured.attachments;
    let generation_context = captured.context;
    let ai_run = captured.run;
    let latest_test_runs = captured.latest_test_runs;

    // Testware preferences are instructions, so they render inside the
    // prompt's instruction section (before the source material and the final
    // reminder) instead of being appended after the whole prompt.
    let extra_instructions = if matches!(request.action, GenerateAiActionKind::Testware) {
        testware_preferences_prompt(request.testware_preferences.as_ref())
    } else {
        String::new()
    };
    let read_sources = settings.generation_read_sources.clone();
    let output_marker = OutputMarker::new();
    let prompt = match render_action_prompt(
        &settings,
        PromptSession {
            session: &session,
            latest_test_runs: &latest_test_runs,
        },
        note_entry,
        &attachments,
        request.action.prompt_kind(),
        &extra_instructions,
        &output_marker,
    ) {
        Ok(prompt) => prompt,
        Err(error) => {
            service.fail_ai_run(&ai_run.id, &error.to_string())?;
            return Err(error);
        }
    };

    Ok(PreparedGeneration {
        session_id: request.session_id.clone(),
        session_title: session.title,
        generation_context,
        ai_run,
        prompt,
        output_marker,
        selected_note_id: note_entry.map(|entry| entry.id.clone()),
        selected_note_body: note_entry.map(|entry| entry.body.clone()),
        attachments,
        read_sources,
        unavailable_read_sources: Vec::new(),
    })
}

pub fn finish_ai_action_generation(
    service: &SessionService,
    request: &GenerateAiActionRequest,
    prepared: PreparedGeneration,
    output: std::result::Result<ProviderGenerationOutput, crate::ai::ProviderExecutionError>,
) -> Result<GenerateAiActionResult> {
    let report = match &output {
        Ok(output) => output.model_report.as_ref(),
        Err(error) => error.model_report.as_ref(),
    };
    if let Err(error) = service.record_running_ai_run_model_report(&prepared.ai_run.id, report) {
        let _ = service.fail_ai_run(&prepared.ai_run.id, &error.to_string());
        return Err(error);
    }
    match output {
        Ok(output) if output.success() => {
            finish_successful_generation(service, request, prepared, output)
        }
        Ok(output) => {
            let message = output.failure_message_for_provider(request.provider);
            let failed_run = service.fail_ai_run(&prepared.ai_run.id, &message)?;
            Ok(failed_generation_result(prepared, failed_run))
        }
        Err(error) => {
            let failed_run = service.fail_ai_run(&prepared.ai_run.id, &error.message)?;
            Ok(failed_generation_result(prepared, failed_run))
        }
    }
}

fn finish_successful_generation(
    service: &SessionService,
    request: &GenerateAiActionRequest,
    prepared: PreparedGeneration,
    output: ProviderGenerationOutput,
) -> Result<GenerateAiActionResult> {
    let ai_run_id = prepared.ai_run.id.clone();
    let unavailable_read_sources = match output.output_format {
        GenerationOutputFormat::ClaudeStreamJson => {
            unavailable_read_sources(output.claude_events(), &prepared.read_sources)
        }
        _ => {
            let mut gaps = prepared.unavailable_read_sources.clone();
            gaps.extend(codex_failed_lookups(
                output.codex_events(),
                &prepared.read_sources,
            ));
            gaps
        }
    };
    let result = (|| {
        if let Some(call) =
            codex_disallowed_tool_call(output.codex_events(), &prepared.read_sources)
        {
            return Err(QaScribeError::Validation(format!(
                "Codex called {call}, which Generate does not allow, so the result was discarded."
            )));
        }
        let response = output.response_text().map_err(QaScribeError::Validation)?;
        let body = parse_rich_html_fragment_response(&response, &prepared.output_marker);
        validate_generated_body(&body)?;
        match request.action {
            GenerateAiActionKind::Testware => {
                finish_testware_generation(service, request, prepared, body)
            }
            GenerateAiActionKind::Finding => finish_finding_generation(service, prepared, body),
            GenerateAiActionKind::Summary => finish_summary_generation(service, prepared, body),
        }
    })();

    match result {
        Ok(result) => Ok(GenerateAiActionResult {
            unavailable_read_sources,
            ..result
        }),
        Err(error) => {
            let _ = service.fail_ai_run(&ai_run_id, &error.to_string());
            Err(error)
        }
    }
}

fn validate_generated_body(body: &str) -> Result<()> {
    // Validate provider-produced content before managed images from the source
    // note are restored. Otherwise an empty response could appear nonempty
    // after restoration and still replace the note's authored content.
    if sanitize_generated_rich_html(body).is_empty() {
        return Err(QaScribeError::Validation(
            "Provider returned no generated content.".to_string(),
        ));
    }
    Ok(())
}

fn finish_testware_generation(
    service: &SessionService,
    request: &GenerateAiActionRequest,
    prepared: PreparedGeneration,
    body: String,
) -> Result<GenerateAiActionResult> {
    let body = if request
        .testware_preferences
        .as_ref()
        .is_none_or(|preferences| preferences.preserve_evidence)
    {
        preserve_managed_attachment_images(
            &body,
            prepared.selected_note_body.as_deref().unwrap_or_default(),
            &prepared.attachments,
        )
    } else {
        body
    };
    let body = sanitize_generated_rich_html(&body);
    let (ai_run, draft) = service.complete_ai_run_with_generated_draft(
        &prepared.ai_run.id,
        DraftCreate {
            session_id: prepared.session_id,
            ai_run_id: Some(prepared.ai_run.id.clone()),
            kind: DraftKind::Testware,
            title: generated_testware_title(&prepared.session_title),
            body,
            body_json: None,
            body_format: Some("html".to_string()),
            metadata_json: testware_metadata_json(request.testware_preferences.as_ref()),
        },
    )?;
    Ok(GenerateAiActionResult {
        generation_context: prepared.generation_context,
        ai_run,
        draft: Some(draft),
        finding: None,
        note_entry: None,
        unavailable_read_sources: Vec::new(),
    })
}

fn finish_finding_generation(
    service: &SessionService,
    prepared: PreparedGeneration,
    body: String,
) -> Result<GenerateAiActionResult> {
    let body = preserve_managed_attachment_images(
        &body,
        prepared.selected_note_body.as_deref().unwrap_or_default(),
        &prepared.attachments,
    );
    let body = sanitize_generated_rich_html(&body);
    let evidence_attachment_ids = generated_finding_evidence_attachment_ids(
        prepared.selected_note_body.as_deref().unwrap_or_default(),
        &prepared.attachments,
    );
    let (ai_run, finding) = service.complete_ai_run_with_generated_finding(
        &prepared.ai_run.id,
        FindingDraft {
            session_id: prepared.session_id.clone(),
            title: derive_title(&body, "AI Finding"),
            body,
            body_json: None,
            body_format: Some("html".to_string()),
            kind: FindingKind::Bug,
            metadata_json: None,
        },
        prepared.selected_note_id.as_deref(),
        &evidence_attachment_ids,
    )?;
    Ok(GenerateAiActionResult {
        generation_context: prepared.generation_context,
        ai_run,
        draft: None,
        finding: Some(finding),
        note_entry: None,
        unavailable_read_sources: Vec::new(),
    })
}

fn finish_summary_generation(
    service: &SessionService,
    prepared: PreparedGeneration,
    body: String,
) -> Result<GenerateAiActionResult> {
    let Some(note_entry_id) = prepared.selected_note_id.as_deref() else {
        let failed_run = service.fail_ai_run(
            &prepared.ai_run.id,
            "Summarize notes requires an editable note entry.",
        )?;
        return Ok(failed_generation_result(prepared, failed_run));
    };
    let body = preserve_managed_attachment_images(
        &body,
        prepared.selected_note_body.as_deref().unwrap_or_default(),
        &prepared.attachments,
    );
    let body = sanitize_generated_rich_html(&body);
    let (ai_run, note_entry) = service.complete_ai_run_with_generated_note_update(
        &prepared.ai_run.id,
        note_entry_id,
        prepared.selected_note_body.as_deref().unwrap_or_default(),
        EntryPatch {
            body: Some(body),
            body_json: Some(None),
            body_format: Some(Some("html".to_string())),
            ..EntryPatch::default()
        },
    )?;
    Ok(GenerateAiActionResult {
        generation_context: prepared.generation_context,
        ai_run,
        draft: None,
        finding: None,
        note_entry: Some(note_entry),
        unavailable_read_sources: Vec::new(),
    })
}

fn failed_generation_result(prepared: PreparedGeneration, ai_run: AiRun) -> GenerateAiActionResult {
    GenerateAiActionResult {
        generation_context: prepared.generation_context,
        ai_run,
        draft: None,
        finding: None,
        note_entry: None,
        unavailable_read_sources: Vec::new(),
    }
}

fn generated_finding_evidence_attachment_ids(
    selected_note_body: &str,
    attachments: &[Attachment],
) -> Vec<String> {
    let managed_attachment_ids = managed_attachment_ids_from_html(selected_note_body);
    attachments
        .iter()
        .filter(|attachment| managed_attachment_ids.iter().any(|id| id == &attachment.id))
        .map(|attachment| attachment.id.clone())
        .collect()
}

fn derive_title(markdown: &str, fallback: &str) -> String {
    project_html_to_prompt_text(markdown)
        .lines()
        .map(|line| line.trim().trim_start_matches('#').trim())
        .map(|line| line.trim_start_matches("- ").trim())
        .find(|line| !line.is_empty())
        .unwrap_or(fallback)
        .chars()
        .take(120)
        .collect()
}

fn generated_testware_title(session_title: &str) -> String {
    const SUFFIX: &str = " Test Cases";
    let prefix_length = TITLE_MAX_LENGTH.saturating_sub(SUFFIX.chars().count());
    let prefix = session_title
        .chars()
        .take(prefix_length)
        .collect::<String>();
    format!("{prefix}{SUFFIX}")
}

#[cfg(test)]
mod tests;
