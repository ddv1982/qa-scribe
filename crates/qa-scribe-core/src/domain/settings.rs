use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::AiProvider;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub schema_version: u16,
    pub generation_system_prompt: String,
    #[serde(default = "default_selected_ai_provider")]
    pub selected_ai_provider: AiProvider,
    #[serde(default)]
    pub selected_ai_model: Option<String>,
    #[serde(default = "default_selected_ai_models_by_provider")]
    pub selected_ai_models_by_provider: HashMap<AiProvider, Option<String>>,
    #[serde(default = "default_selected_ai_reasoning_efforts_by_provider")]
    pub selected_ai_reasoning_efforts_by_provider: HashMap<AiProvider, Option<String>>,
    #[serde(default = "default_testware_template")]
    pub testware_template: String,
    #[serde(default = "default_finding_template")]
    pub finding_template: String,
    #[serde(default = "default_note_summary_template")]
    pub note_summary_template: String,
    #[serde(default)]
    #[specta(optional)]
    pub jira_import: Option<super::JiraPreferences>,
    /// Empty means Generate runs without tools.
    #[serde(default)]
    pub generation_read_sources: Vec<GenerationReadSource>,
    #[serde(default)]
    #[specta(optional)]
    pub application_log_sources: Vec<super::ApplicationLogSource>,
    #[serde(default)]
    #[specta(optional)]
    pub application_log_subscription: Option<super::AzureSubscription>,
    #[serde(default)]
    #[specta(optional)]
    pub ask_ai_application_logs: bool,
}

/// A read-only source that Generate may look up through the user's Claude Code
/// connectors. Only read tools are ever allowed; see `ai::generation_tools`.
#[derive(
    Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize, specta::Type,
)]
#[serde(rename_all = "camelCase")]
pub enum GenerationReadSource {
    Jira,
    Confluence,
    TeamsChannels,
    TeamsChats,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: 1,
            generation_system_prompt: default_generation_system_prompt(),
            selected_ai_provider: default_selected_ai_provider(),
            selected_ai_model: None,
            selected_ai_models_by_provider: default_selected_ai_models_by_provider(),
            selected_ai_reasoning_efforts_by_provider:
                default_selected_ai_reasoning_efforts_by_provider(),
            testware_template: default_testware_template(),
            finding_template: default_finding_template(),
            note_summary_template: default_note_summary_template(),
            jira_import: None,
            generation_read_sources: Vec::new(),
            application_log_sources: Vec::new(),
            application_log_subscription: None,
            ask_ai_application_logs: false,
        }
    }
}

// The grounding and HTML-fragment format rules that used to live in this
// default (and the template defaults below) are now hardcoded in the prompt
// renderer's output contract (`generation/prompt.rs`), which applies even
// when a user edits these settings. The defaults keep only the role and the
// action-specific content guidance.
pub fn default_generation_system_prompt() -> String {
    [
        "You help QA practitioners transform selected QA Scribe material into the requested output.",
        "Follow the action-specific instructions exactly.",
        "Use only supplied note material and managed image references.",
    ]
    .join("\n")
}

pub fn legacy_testware_generation_system_prompt() -> &'static str {
    "Turn the selected Session material into concise, evidence-grounded Testware."
}

fn default_selected_ai_provider() -> AiProvider {
    AiProvider::CodexCli
}

/// Per-provider default model selection. Single source of truth for both the
/// `AppSettings` default and the frontend's provider-defaults (exported to
/// TypeScript as a bindings constant), so the two can never drift.
pub fn default_selected_ai_models_by_provider() -> HashMap<AiProvider, Option<String>> {
    HashMap::from([
        (AiProvider::ClaudeCode, None),
        (AiProvider::CodexCli, None),
        (AiProvider::CopilotCli, None),
    ])
}

/// Per-provider default reasoning effort. Single source of truth shared with
/// the frontend via a bindings constant (see the models default above).
pub fn default_selected_ai_reasoning_efforts_by_provider() -> HashMap<AiProvider, Option<String>> {
    HashMap::from([
        (AiProvider::ClaudeCode, None),
        (AiProvider::CodexCli, None),
        (AiProvider::CopilotCli, None),
    ])
}

fn default_testware_template() -> String {
    [
        "Create test scenarios with test cases from the selected note.",
        "Group related cases under scenario headings.",
        "For each test case include purpose, preconditions, test data, steps, expected result, and coverage notes when supported.",
        "Use checkboxes only for executable test steps.",
    ]
    .join("\n")
}

fn default_finding_template() -> String {
    [
        "Create exactly one QA finding from the selected note.",
        "Include sections for severity, environment, steps to reproduce, expected result, actual result, evidence, and impact.",
        "If a field is not supported by the note, write \"Unknown\".",
    ]
    .join("\n")
}

fn default_note_summary_template() -> String {
    [
        "Summarize and clarify the selected note only.",
        "Keep it as a note, not a finding and not testware.",
        "Preserve the original meaning, relevant checkboxes, links, and managed images.",
        "Remove duplication and tighten wording.",
    ]
    .join("\n")
}
