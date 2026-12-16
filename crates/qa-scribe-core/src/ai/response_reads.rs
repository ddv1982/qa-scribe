//! Only recognized connector reads with structured, reviewable arguments
//! can share a single response grant. Display labels never establish authority.
use super::{
    codex_read_sources::CODEX_ATLASSIAN_SERVER,
    generation_tools::{read_tools, server},
};
use crate::domain::{AiProvider, GenerationReadSource};
use serde_json::Value;

pub fn eligible_read<'a>(
    provider: AiProvider,
    connector: Option<&str>,
    name: &'a str,
    input: &str,
    enabled: &[GenerationReadSource],
) -> Option<&'a str> {
    let args: Value = serde_json::from_str(input).ok()?;
    let fields = args.as_object()?;
    let tool = enabled.iter().find_map(|&source| {
        let tool = match provider {
            AiProvider::ClaudeCode if connector.is_none() => name.strip_prefix(server(source))?,
            AiProvider::CodexCli
                if connector == Some(CODEX_ATLASSIAN_SERVER)
                    && super::codex_read_sources::codex_supports_read_source(source) =>
            {
                name
            }
            // ACP currently supplies display metadata only.
            _ => return None,
        };
        read_tools(source).contains(&tool).then_some(tool)
    })?;
    let present = |key: &str| {
        fields
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty() && !s.chars().any(char::is_control))
    };
    let cloud = present("cloudId");
    // Stay on the individual prompt when a provider extends a read with new
    // arguments. Arguments are never rewritten before delivery.
    let known = |keys: &[&str]| {
        fields.iter().all(|(k, v)| {
            keys.contains(&k.as_str())
                && match v {
                    Value::String(_) | Value::Bool(_) | Value::Number(_) | Value::Null => true,
                    Value::Array(values) => values.iter().all(Value::is_string),
                    _ => false,
                }
        })
    };
    let valid = match tool {
        "getAccessibleAtlassianResources" => known(&["product", "products"]),
        "getJiraIssue" | "listJiraIssueComments" => {
            cloud
                && present("issueIdOrKey")
                && known(&[
                    "cloudId",
                    "issueIdOrKey",
                    "fields",
                    "fieldsByKeys",
                    "expand",
                    "properties",
                    "updateHistory",
                    "failFast",
                    "startAt",
                    "maxResults",
                    "orderBy",
                    "contentFormat",
                ])
                && !fields.get("updateHistory").is_some_and(|v| v != false)
        }
        "getConfluenceContent" => {
            cloud
                && (present("pageId") || present("contentId") || present("id"))
                && known(&[
                    "cloudId",
                    "pageId",
                    "contentId",
                    "id",
                    "contentFormat",
                    "bodyFormat",
                    "version",
                    "expand",
                    "getHierarchicalPath",
                    "includeVersion",
                    "includeLabels",
                ])
        }
        "searchJiraIssuesUsingJql" => {
            cloud
                && present("jql")
                && known(&[
                    "cloudId",
                    "jql",
                    "fields",
                    "expand",
                    "maxResults",
                    "nextPageToken",
                    "startAt",
                    "reconcileIssues",
                    "fieldsByKeys",
                    "properties",
                    "contentFormat",
                ])
        }
        "searchConfluence" => {
            cloud
                && (present("cql") || present("query"))
                && known(&[
                    "cloudId",
                    "cql",
                    "query",
                    "start",
                    "limit",
                    "cursor",
                    "expand",
                    "includeArchivedSpaces",
                    "contentFormat",
                    "excerpt",
                ])
        }
        "teams_list_teams"
        | "teams_list_chats"
        | "teams_list_channels"
        | "teams_list_channel_messages"
        | "chat_message_search" => {
            let team = present("teamId") || present("team_id");
            let channel = present("channelId") || present("channel_id");
            known(&[
                "teamId",
                "team_id",
                "channelId",
                "channel_id",
                "chatId",
                "chat_id",
                "query",
                "search",
                "searchQuery",
                "queryString",
                "filter",
                "select",
                "top",
                "skip",
                "limit",
                "offset",
                "orderBy",
                "orderby",
                "cursor",
                "pageSize",
                "pageToken",
                "from",
                "size",
            ]) && match tool {
                "teams_list_channels" => team,
                "teams_list_channel_messages" => team && channel,
                "chat_message_search" => {
                    present("query")
                        || present("search")
                        || present("searchQuery")
                        || present("queryString")
                }
                _ => true,
            }
        }
        _ => false,
    };
    valid.then_some(tool)
}

#[test]
fn response_reads_require_enabled_source_identity_and_known_input() {
    use AiProvider::*;
    use GenerationReadSource::*;
    let input = r#"{"cloudId":"demo","issueIdOrKey":"SHOP-1"}"#;
    let tool = "mcp__claude_ai_Atlassian_MCP__getJiraIssue";
    assert!(eligible_read(ClaudeCode, None, tool, input, &[Jira]).is_some());
    assert!(eligible_read(ClaudeCode, None, tool, input, &[Confluence]).is_none());
    assert!(
        eligible_read(
            ClaudeCode,
            None,
            tool,
            r#"{"issueIdOrKey":"SHOP-1","cloudId":"demo","updateHistory":true}"#,
            &[Jira]
        )
        .is_none()
    );
    assert!(
        eligible_read(
            ClaudeCode,
            None,
            "mcp__custom__getJiraIssue",
            input,
            &[Jira]
        )
        .is_none()
    );
    assert!(eligible_read(CodexCli, Some("unknown"), "getJiraIssue", input, &[Jira]).is_none());
    assert!(eligible_read(CopilotCli, None, tool, input, &[Jira]).is_none());
    for name in [
        "Bash",
        "Write",
        "mcp__claude_ai_Atlassian_MCP__editJiraIssue",
    ] {
        assert!(eligible_read(ClaudeCode, None, name, input, &[Jira]).is_none());
    }
    let teams = "mcp__claude_ai_Microsoft_365__teams_list_channel_messages";
    assert!(
        eligible_read(
            ClaudeCode,
            None,
            teams,
            r#"{"teamId":"t","channelId":"c"}"#,
            &[TeamsChannels]
        )
        .is_some()
    );
    assert!(
        eligible_read(
            ClaudeCode,
            None,
            teams,
            r#"{"teamId":"t"}"#,
            &[TeamsChannels]
        )
        .is_none()
    );
}
