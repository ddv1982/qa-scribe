use crate::ai::ProviderGenerationOutput;
use serde_json::Value;
use std::collections::HashMap;

pub(super) struct Read {
    pub tool: String,
    pub args: Value,
    pub result: Value,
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

pub(super) fn reads(output: &ProviderGenerationOutput) -> Vec<Read> {
    let mut calls = Vec::new();
    for e in output.codex_events() {
        let i = &e["item"];
        if e["type"] == "item.completed"
            && i["type"] == "mcp_tool_call"
            && i["server"] == crate::ai::codex_read_sources::CODEX_ATLASSIAN_SERVER
            && i["status"] == "completed"
            && i["error"].is_null()
            && let Some(tool) = i["tool"].as_str()
            && let Some(result) = payload(tool, &i["result"])
        {
            calls.push(Read {
                tool: tool.into(),
                args: i["arguments"].clone(),
                result,
            });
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
                && block["is_error"] != true
                && let Some(id) = block["tool_use_id"].as_str()
                && let Some((tool, args)) = pending.remove(id)
                && let Some(result) = payload(&tool, block)
            {
                calls.push(Read { tool, args, result });
            }
        }
    }
    calls
}
