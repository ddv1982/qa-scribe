mod html;
mod html_projection;
mod markdown_projection;
pub(crate) mod panel;
mod preferences;
mod prompt;
mod response;
mod session_material;
pub(crate) use session_material::{approved_criteria, jira_context};
mod workflow;

pub use html::managed_attachment_protocol;
pub use html_projection::project_html_to_prompt_text;
pub use markdown_projection::{
    project_html_to_prompt_markdown, project_html_to_rewritable_markdown,
};
pub use preferences::{
    TestwareDepth, TestwareGenerationPreferences, TestwareOutputFormat, TestwareTechnique,
};
pub use prompt::{ActionPromptKind, managed_attachment_ids_from_html, render_action_prompt};
pub use response::{
    OutputMarker, editor_html_tags, parse_rich_html_fragment_response,
    preserve_managed_attachment_images, sanitize_generated_rich_html,
    self_closing_editor_html_tags,
};
pub use session_material::PromptSession;
pub use workflow::{
    GenerateAiActionKind, GenerateAiActionRequest, GenerateAiActionResult, PreparedGeneration,
    finish_ai_action_generation, prepare_ai_action_generation,
};

#[cfg(test)]
mod test_support;
#[cfg(test)]
mod tests;
