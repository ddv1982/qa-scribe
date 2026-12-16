use crate::ai::ProviderGenerationOutput;
use serde_json::Value;
use std::collections::HashMap;

pub(super) struct Read {
    pub tool: String,
    pub args: Value,
    pub result: Value,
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
            && let Some(result) = unpack(&i["result"])
        {
            calls.push(Read {
                tool: i["tool"].as_str().unwrap_or_default().into(),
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
                && let Some(result) = unpack(block)
            {
                calls.push(Read { tool, args, result });
            }
        }
    }
    calls
}
