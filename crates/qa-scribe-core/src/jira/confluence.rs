use super::{events::Read, evidence::text};
use crate::domain::JiraSourceState;
use dom_query::Document;
use serde_json::Value;

pub(super) fn read_page(
    calls: &[&Read],
    page: &str,
) -> (Option<String>, Result<String, JiraSourceState>) {
    let mut reason = JiraSourceState::NotRead;
    let mut title = None;
    for r in calls
        .iter()
        .rev()
        .filter(|r| r.tool == "getConfluenceContent")
    {
        let requested = r
            .args
            .get("pageId")
            .or_else(|| r.args.get("contentId"))
            .or_else(|| r.args.get("id"));
        if requested.is_some_and(|id| text(id) != page) {
            continue;
        }
        if r.denied && requested.is_some() {
            reason = JiraSourceState::Denied;
        }
        if text(&r.result["id"]) != page {
            continue;
        }
        if let Some(label) = r.result["title"].as_str().filter(|s| !s.trim().is_empty()) {
            title = Some(label.chars().take(140).collect());
        }
        match page_text(&r.result) {
            Ok(body) => return (title, Ok(body)),
            Err(problem) => reason = problem,
        }
    }
    (title, Err(reason))
}

fn page_text(page: &Value) -> Result<String, JiraSourceState> {
    let mut unsupported = false;
    for key in [
        "body",
        "markdown",
        "content",
        "storage",
        "atlas_doc_format",
        "text",
    ] {
        if let Some(value) = page.get(key) {
            match decode(value, key, 0) {
                Some(s) if !s.trim().is_empty() => return Ok(s),
                None => unsupported = true,
                _ => {}
            }
        }
    }
    Err(if unsupported {
        JiraSourceState::Unsupported
    } else {
        JiraSourceState::Empty
    })
}

fn decode(value: &Value, format: &str, depth: usize) -> Option<String> {
    if depth > 6 {
        return None;
    }
    match value {
        Value::Null => Some(String::new()),
        Value::String(s) => {
            let raw = s.trim();
            if raw.is_empty() {
                return Some(String::new());
            }
            if format == "atlas_doc_format"
                || format == "adf"
                || raw.starts_with('{') && raw.contains("\"content\"")
            {
                let doc: Value = serde_json::from_str(raw).ok()?;
                return decode(&doc, "doc", depth + 1);
            }
            if matches!(format, "storage" | "html" | "view" | "export_view")
                || raw.starts_with('<') && raw.contains("</")
            {
                let document = Document::from(raw);
                document
                    .select("script,style,noscript,template,ac\\:parameter")
                    .remove();
                for cell in document.select("td, th").nodes() {
                    let content = cell
                        .formatted_text()
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ");
                    cell.set_text(format!("{content} | "));
                }
                document.select("h1,h2,h3,h4,h5,h6").prepend_html("# ");
                return Some(document.select("body").formatted_text().to_string());
            }
            Some(raw.to_string())
        }
        Value::Array(_) => Some(text(value)),
        Value::Object(_) if value["type"] == "doc" => Some(text(value)),
        Value::Object(obj) => {
            let mut empty = obj.is_empty();
            let mut unknown = false;
            for key in [
                "markdown",
                "atlas_doc_format",
                "adf",
                "storage",
                "view",
                "export_view",
                "html",
                "value",
                "text",
                "content",
            ] {
                if let Some(v) = obj.get(key) {
                    let kind = if key == "value" {
                        value["representation"].as_str().unwrap_or(format)
                    } else {
                        key
                    };
                    match decode(v, kind, depth + 1) {
                        Some(s) if !s.trim().is_empty() => return Some(s),
                        Some(_) => empty = true,
                        None => unknown = true,
                    }
                }
            }
            (empty && !unknown).then(String::new)
        }
        _ => None,
    }
}
