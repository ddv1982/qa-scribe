pub mod chat;
pub mod chat_protocol;
pub mod codex_read_sources;
mod executor;
pub mod generation_tools;
mod model_report;
pub mod read_source_availability;
pub mod response_reads;
pub mod stream;

pub use executor::{
    MAX_PROVIDER_STDOUT_BYTES, ProviderExecution, ProviderExecutionError, ProviderExecutor,
    ProviderGenerationOutput, run_streaming_generation,
};

use serde::Serialize;

use crate::domain::AiProvider;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapability {
    pub id: AiProvider,
    pub label: &'static str,
    pub executable: &'static str,
    pub version_args: Vec<&'static str>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GenerationCommand {
    pub program: String,
    pub args: Vec<String>,
    pub stdin: String,
    pub output_format: GenerationOutputFormat,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GenerationOutputFormat {
    PlainText,
    CodexJsonl,
    ClaudeStreamJson,
}

pub fn provider_capabilities() -> Vec<ProviderCapability> {
    vec![
        ProviderCapability {
            id: AiProvider::ClaudeCode,
            label: "Claude Code",
            executable: "claude",
            version_args: vec!["--version"],
        },
        ProviderCapability {
            id: AiProvider::CodexCli,
            label: "Codex CLI",
            executable: "codex",
            version_args: vec!["--version"],
        },
        ProviderCapability {
            id: AiProvider::CopilotCli,
            label: "GitHub Copilot CLI",
            executable: "copilot",
            version_args: vec!["version"],
        },
    ]
}

pub fn streaming_generation_command(
    provider: AiProvider,
    prompt: &str,
    model: &str,
    reasoning_effort: Option<&str>,
    copilot_direct_cli_ready: bool,
) -> Result<GenerationCommand, String> {
    let model_arg = selected_model_arg(model);
    let reasoning_effort_arg = selected_reasoning_effort_arg(reasoning_effort)?;
    match provider {
        AiProvider::ClaudeCode => {
            let mut args = vec!["-p".to_string()];
            args.extend([
                "--verbose".to_string(),
                "--output-format".to_string(),
                "stream-json".to_string(),
                "--include-partial-messages".to_string(),
            ]);
            if let Some(model) = model_arg {
                args.extend(["--model".to_string(), model]);
            }
            if let Some(effort) = reasoning_effort_arg {
                args.extend(["--effort".to_string(), effort]);
            }
            Ok(GenerationCommand {
                program: "claude".to_string(),
                args,
                stdin: prompt.to_string(),
                output_format: GenerationOutputFormat::ClaudeStreamJson,
            })
        }
        AiProvider::CodexCli => {
            let mut args = vec!["exec".to_string(), "--skip-git-repo-check".to_string()];
            args.push("--json".to_string());
            if let Some(model) = model_arg {
                args.extend(["--model".to_string(), model]);
            }
            if let Some(effort) = reasoning_effort_arg {
                args.extend([
                    "--config".to_string(),
                    format!("model_reasoning_effort=\"{effort}\""),
                ]);
            }
            args.push("-".to_string());
            Ok(GenerationCommand {
                program: "codex".to_string(),
                args,
                stdin: prompt.to_string(),
                output_format: GenerationOutputFormat::CodexJsonl,
            })
        }
        AiProvider::CopilotCli => {
            let copilot_model_arg = selected_copilot_model_arg(model);
            if copilot_direct_cli_ready {
                // The prompt is passed on stdin, not via `-p`/`--prompt`:
                // per the official docs
                // (https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically),
                // Copilot CLI supports two programmatic invocation modes,
                // `copilot -p "PROMPT"` (argv) or `echo "PROMPT" | copilot`
                // (piped stdin), and "piped input is ignored if you also
                // provide a prompt with the -p or --prompt option." Passing
                // both `-p -` and stdin (as this code previously did) would
                // make Copilot treat the literal string "-" as the entire
                // prompt and silently discard the real session content, so
                // `-p`/`--prompt` must be omitted entirely and the prompt
                // must only ever be sent on stdin. This also avoids leaking
                // session content into argv (world-visible via `ps`) and
                // the OS ARG_MAX (~1MB on macOS) that large sessions could
                // exceed, mirroring how Claude Code and Codex CLI receive
                // the prompt.
                let mut args = vec!["-s".to_string(), "--no-ask-user".to_string()];
                if let Some(model) = copilot_model_arg {
                    args.extend(["--model".to_string(), model]);
                }
                if let Some(effort) = reasoning_effort_arg {
                    args.extend(["--reasoning-effort".to_string(), effort]);
                }
                Ok(GenerationCommand {
                    program: "copilot".to_string(),
                    args,
                    stdin: prompt.to_string(),
                    output_format: GenerationOutputFormat::PlainText,
                })
            } else {
                Err("GitHub Copilot CLI is not ready.".to_string())
            }
        }
    }
}

fn selected_model_arg(model: &str) -> Option<String> {
    let trimmed = model.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("default") {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn selected_copilot_model_arg(model: &str) -> Option<String> {
    if model.trim().eq_ignore_ascii_case("auto") {
        Some("auto".to_string())
    } else {
        selected_model_arg(model)
    }
}

fn selected_reasoning_effort_arg(reasoning_effort: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = reasoning_effort else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("default")
        || trimmed.eq_ignore_ascii_case("unspecified")
    {
        return Ok(None);
    }
    if trimmed.len() <= 40
        && trimmed
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        Ok(Some(trimmed.to_string()))
    } else {
        Err(format!(
            "Unsupported reasoning effort \"{trimmed}\"; use a detected provider value or a safe alphanumeric identifier"
        ))
    }
}

/// Accept a single complete JSON fence. Keep surrounding prose and
/// incomplete fences invalid so interactive actions still fail closed.
pub(crate) fn json_body(raw: &str) -> &str {
    let raw = raw.trim();
    if let Some((header, body)) = raw.split_once('\n')
        && matches!(header.trim(), "```" | "```json")
        && let Some(inner) = body.strip_suffix("\n```")
    {
        return inner.trim();
    }
    raw
}

#[cfg(test)]
mod tests;
