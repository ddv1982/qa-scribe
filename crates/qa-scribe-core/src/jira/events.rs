use crate::ai::ProviderGenerationOutput;
use serde_json::Value;
use std::collections::HashMap;

pub(super) struct Read {
    pub tool: String,
    pub args: Value,
    pub result: Value,
    pub denied: bool,
}

// Atlassian can wrap the tool payload in a data envelope. Only unwrap
// known tool shapes after correlating the result with its original call.
fn payload(tool: &str, block: &Value) -> Option<Value> {
    let mut result = unpack(block)?;
    if result["isError"] == true || result["is_error"] == true || !result["error"].is_null() {
        return None;
    }
    let Some(data) = result.get_mut("data") else {
        return Some(result);
    };
    let inner = match tool {
        "getAccessibleAtlassianResources" => data.get_mut("resources")?,
        "getJiraIssue" if data.get("issue").is_some() => &mut data["issue"],
        "getConfluenceContent" if data.get("page").is_some() => &mut data["page"],
        "getJiraIssue" | "listJiraIssueComments" | "getConfluenceContent" => data,
        _ => return None,
    };
    Some(inner.take())
}

fn unpack(result: &Value) -> Option<Value> {
    if result["isError"] == true || result["is_error"] == true {
        return None;
    }
    if let Some(data) = result
        .get("structuredContent")
        .or_else(|| result.get("structured_content"))
        .filter(|v| !v.is_null())
    {
        return Some(data.clone());
    }
    let body = result.get("content").unwrap_or(result);
    let text = body
        .as_str()
        .or_else(|| body.as_array()?.first()?.get("text")?.as_str());
    if let Some(text) = text {
        serde_json::from_str(text).ok()
    } else {
        Some(body.clone())
    }
}

// Only retain the classification of an error, never its raw connector message.
fn read(tool: String, args: Value, block: &Value, failed: bool) -> Read {
    let result = if failed { None } else { payload(&tool, block) };
    let denied = result.is_none() && {
        let message = block.to_string().to_ascii_lowercase();
        [
            "forbidden",
            "unauthorized",
            "permission denied",
            "not authorized",
            "access denied",
            "do not have permission",
            "does not have permission",
            "http 403",
            "http 401",
            "status code 403",
            "status code 401",
        ]
        .iter()
        .any(|needle| message.contains(needle))
    };
    Read {
        tool,
        args,
        denied,
        result: result.unwrap_or_default(),
    }
}

pub(super) fn reads(output: &ProviderGenerationOutput) -> Vec<Read> {
    let mut calls = Vec::new();
    for e in output.codex_events() {
        let i = &e["item"];
        if e["type"] == "item.completed"
            && i["type"] == "mcp_tool_call"
            && i["server"] == crate::ai::codex_read_sources::CODEX_ATLASSIAN_SERVER
            && let Some(tool) = i["tool"].as_str()
        {
            let failed = i["status"] != "completed" || !i["error"].is_null();
            let block = if i["error"].is_null() {
                &i["result"]
            } else {
                &i["error"]
            };
            calls.push(read(tool.into(), i["arguments"].clone(), block, failed));
        }
    }
    let mut pending = HashMap::new();
    for e in output
        .claude_events()
        .filter(|e| e["parent_tool_use_id"].is_null())
    {
        for block in e["message"]["content"].as_array().into_iter().flatten() {
            if e["type"] == "assistant"
                && block["type"] == "tool_use"
                && let Some(id) = block["id"].as_str()
                && let Some(name) = block["name"]
                    .as_str()
                    .and_then(|n| n.strip_prefix("mcp__claude_ai_Atlassian_MCP__"))
            {
                pending.insert(id.to_owned(), (name.to_owned(), block["input"].clone()));
            }
            if e["type"] == "user"
                && block["type"] == "tool_result"
                && let Some(id) = block["tool_use_id"].as_str()
                && let Some((tool, args)) = pending.remove(id)
            {
                calls.push(read(tool, args, block, block["is_error"] == true));
            }
        }
    }
    calls
}
