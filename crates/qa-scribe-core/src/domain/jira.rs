use crate::{Result, error::validation};
use serde::{Deserialize, Serialize};

pub const JIRA_PROMPT: &str = r#"Prepare this story for QA. State the actor, goal and benefit only where supported. Follow the selected output language. Always quote in the original language.
Read acceptance fields, descriptions, tables and examples. Split independent promises. Give each testable behaviour a condition, trigger and observable result. Preserve exact thresholds, units, dates, inclusivity, roles, permissions, states, exclusions and exceptions. Merge duplicates without losing conditions.
Separate explicit acceptance criteria from other requirements, prerequisites, test data, dependencies, background, tasks and prior test results. A task or prior result alone does not establish expected behaviour. Comments, subtasks and linked issues provide context. Keep conflicting requirements open, cite both statements and ask a specific question. Never silently choose the latest comment.
Prioritize testable requirements. Cover each distinct rule once with a short exact quote. Keep background brief. Combine related questions and only include those that change what to test. Distinguish missing input from decisions requiring an owner. Suggest boundary, negative and exploratory checks as ideas only. Respect the tester's focus without dropping other requirements. If no outcomes are supported, leave the ready list empty and explain what is missing."#;

#[derive(Clone, Copy, Default, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum JiraDepth {
    Quick,
    #[default]
    Standard,
    Thorough,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JiraPhase {
    pub name: String,
    pub elapsed_ms: u32,
    pub input_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
    pub cache_read_tokens: Option<u32>,
    pub cache_write_tokens: Option<u32>,
}

// Included sources are already recorded in story.sources. Store only exceptions.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum JiraSourceState {
    Partial,
    Empty,
    Unsupported,
    Denied,
    NotRead,
    Limit,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JiraReport {
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    #[specta(optional)]
    pub coverage: std::collections::BTreeMap<String, JiraSourceState>,
    pub depth: JiraDepth,
    pub phases: Vec<JiraPhase>,
    pub details: Vec<String>,
    pub unavailable: Vec<String>,
    pub description: Option<String>,
    pub labels: std::collections::BTreeMap<String, String>,
    pub duplicates: std::collections::BTreeMap<String, String>,
    pub fingerprint: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct JiraPreferences {
    pub depth: JiraDepth,
    pub prompt: String,
    pub comments: bool,
    pub subtasks: bool,
    pub linked_issues: bool,
    pub confluence: bool,
    pub original_language: bool,
    pub identify_gaps: bool,
}

impl Default for JiraPreferences {
    fn default() -> Self {
        Self {
            depth: JiraDepth::Standard,
            prompt: JIRA_PROMPT.into(),
            comments: true,
            subtasks: true,
            linked_issues: false,
            confluence: false,
            original_language: true,
            identify_gaps: true,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum JiraPointKind {
    Acceptance,
    Requirement,
    Precondition,
    TestData,
    Dependency,
    Context,
    Question,
    Exclusion,
    Idea,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraPoint {
    pub kind: JiraPointKind,
    pub text: String,
    pub source: String,
    pub quote: String,
    #[serde(default)]
    pub previous_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JiraStory {
    #[serde(default)]
    #[specta(optional)]
    pub report: Option<JiraReport>,
    pub key: String,
    pub url: String,
    pub title: String,
    pub updated: Option<String>,
    pub retrieved_at: String,
    pub focus: String,
    pub goal: String,
    pub points: Vec<JiraPoint>,
    pub warnings: Vec<String>,
    pub sources: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JiraBinding {
    pub id: String,
    pub point: u32,
    pub approved: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JiraSnapshot {
    pub story: JiraStory,
    pub bindings: Vec<JiraBinding>,
    pub retired: Vec<String>,
    #[serde(default)]
    #[specta(optional)]
    pub needs_review: Vec<String>,
    #[serde(default)]
    #[specta(optional)]
    pub excluded: Vec<JiraPoint>,
}

impl JiraSnapshot {
    pub fn encode(&self) -> Result<String> {
        let invalid = || validation("Invalid Jira requirements. Review the story again.");
        let json = serde_json::to_string(self).map_err(|_| invalid())?;
        if json.len() > 128_000 {
            return Err(validation(
                "The Jira review is too large. Reduce the selected sources.",
            ));
        }
        let reference = crate::jira::reference(&self.story.url).map_err(|_| invalid())?;
        if reference.key != self.story.key || reference.site.is_none() {
            return Err(invalid());
        }
        let mut ids = std::collections::HashSet::new();
        for id in self
            .retired
            .iter()
            .chain(self.bindings.iter().map(|b| &b.id))
        {
            if !id
                .strip_prefix("AC-")
                .is_some_and(|v| v.parse::<u32>().is_ok_and(|n| n > 0))
                || !ids.insert(id)
            {
                return Err(invalid());
            }
        }
        for binding in &self.bindings {
            if binding.approved.trim().is_empty()
                || binding.approved.contains(['\n', '\r'])
                || !self
                    .story
                    .points
                    .get(binding.point as usize)
                    .is_some_and(|p| {
                        matches!(
                            p.kind,
                            JiraPointKind::Acceptance | JiraPointKind::Requirement
                        )
                    })
            {
                return Err(invalid());
            }
        }
        Ok(json)
    }
}
