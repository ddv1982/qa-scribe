use super::{
    JiraRequest, Reference,
    events::{Read, reads},
};
use crate::{ai::ProviderGenerationOutput, domain::JiraPreferences};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub struct Evidence {
    pub(super) key: String,
    pub(super) url: String,
    pub(super) focus: String,
    pub(super) title: String,
    pub(super) updated: Option<String>,
    pub(super) fragments: BTreeMap<String, String>,
    pub(super) warnings: Vec<String>,
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(nodes) => {
            // ADF marks can split one word across adjacent text nodes.
            let mut value = String::new();
            let mut previous_text = false;
            for node in nodes {
                let inline = node.get("type").is_some_and(|kind| kind == "text");
                if !value.is_empty() && !(previous_text && inline) {
                    value.push(' ');
                }
                value.push_str(&text(node));
                previous_text = inline;
            }
            value
        }
        Value::Object(_) => [
            "text",
            "content",
            "value",
            "name",
            "body",
            "storage",
            "view",
            "atlas_doc_format",
        ]
        .iter()
        .find_map(|k| v.get(k).map(text))
        .unwrap_or_default(),
        Value::Number(_) | Value::Bool(_) => v.to_string(),
        _ => String::new(),
    }
}

fn sites(calls: &[Read]) -> BTreeMap<String, String> {
    calls
        .iter()
        .filter(|r| r.tool == "getAccessibleAtlassianResources")
        .flat_map(|r| r.result.as_array().into_iter().flatten())
        .filter_map(|r| {
            let url = r["url"].as_str()?.trim_end_matches('/');
            let id = r.get("cloudId").or_else(|| r.get("id"))?.as_str()?;
            let canonical = super::reference(&format!("{url}/browse/QA-1")).ok()?.site?;
            if id.trim().is_empty() || canonical != url {
                return None;
            }
            if let Some(products) = r.get("products")
                && !products.as_array()?.iter().any(|product| {
                    product["id"] == "jira"
                        && matches!(
                            product["access"].as_str(),
                            Some("read" | "read-only" | "read-write")
                        )
                })
            {
                return None;
            }
            if r["scopes"].as_array().is_some_and(|s| {
                !s.is_empty()
                    && !s
                        .iter()
                        .any(|v| v.as_str().is_some_and(|v| v.contains("jira")))
            }) {
                return None;
            }
            Some((url.to_string(), id.to_string()))
        })
        .collect()
}

fn key_matches(r: &Read, key: &str) -> bool {
    r.args["issueIdOrKey"]
        .as_str()
        .is_some_and(|s| s.eq_ignore_ascii_case(key))
}
fn issue<'a>(calls: &[&'a Read], key: &str) -> Option<&'a Value> {
    calls
        .iter()
        .rev()
        .find(|r| {
            r.tool == "getJiraIssue"
                && key_matches(r, key)
                && r.result["key"] == key
                && r.result["fields"].is_object()
        })
        .map(|r| &r.result)
}

impl Evidence {
    pub fn collect(
        output: &ProviderGenerationOutput,
        target: &Reference,
        req: &JiraRequest,
        prefs: &JiraPreferences,
    ) -> Result<Self, String> {
        let events = reads(output);
        let sites = sites(&events);
        if sites.is_empty() {
            return Err("The connector returned no verifiable Jira sites. Check Atlassian sign-in and Jira read access for the selected provider.".into());
        }
        let site = match &target.site {
            Some(url) => url,
            None if sites.len() == 1 => sites.keys().next().unwrap(),
            None => {
                return Err(
                    "Several Jira sites are connected. Paste the full Jira browse link.".into(),
                );
            }
        };
        let id = sites
            .get(site)
            .ok_or("The connected Jira sites do not match this link. Check the link or the Atlassian account used by your provider.")?;
        let calls: Vec<_> = events
            .iter()
            .filter(|r| r.args["cloudId"] == *id || r.args["cloudId"] == *site)
            .collect();
        let key = &target.key;
        let primary = issue(&calls, key).ok_or(
            "No successful Jira read matched this site and issue. Check access, sign-in and the issue key.",
        )?;
        let fields = &primary["fields"];
        let mut e = Self {
            key: key.clone(),
            url: format!("{site}/browse/{key}"),
            focus: req.focus.trim().into(),
            title: text(&fields["summary"]),
            updated: fields["updated"].as_str().map(String::from),
            fragments: BTreeMap::new(),
            warnings: Vec::new(),
        };
        if e.title.trim().is_empty() || e.title.len() > 2000 {
            return Err("The Jira response is missing a usable summary.".into());
        }
        e.add_fields(primary);
        if prefs.comments {
            e.add_comments(&calls, key);
        }
        let mut related = BTreeSet::new();
        if prefs.subtasks {
            for child in fields["subtasks"].as_array().into_iter().flatten() {
                if let Some(k) = child["key"].as_str() {
                    related.insert(k);
                }
            }
        }
        if prefs.linked_issues {
            if let Some(parent) = fields["parent"]["key"].as_str() {
                related.insert(parent);
            }
            for link in fields["issuelinks"].as_array().into_iter().flatten() {
                for dir in ["inwardIssue", "outwardIssue"] {
                    if let Some(k) = link[dir]["key"].as_str() {
                        related.insert(k);
                    }
                }
            }
        }
        if related.len() > 8 {
            e.warnings
                .push("Only the first eight related issues were considered.".into())
        }
        for k in related.into_iter().take(8) {
            if let Some(item) = issue(&calls, k) {
                e.add_fields(item)
            } else {
                e.warnings.push(format!("{k} was not read."))
            }
        }
        if prefs.confluence {
            let raw = fields["description"].to_string();
            let page_ids = raw
                .split(&format!("{site}/wiki/"))
                .skip(1)
                .filter_map(|s| {
                    let path = s.split(['"', ' ', '<', '>', '\n']).next()?;
                    let (_, rest) = path.split_once("/pages/")?;
                    rest.split(['/', '?', '#']).next()
                })
                .collect::<BTreeSet<_>>();
            let mut found = false;
            for r in calls.iter().filter(|r| r.tool == "getConfluenceContent") {
                let page = text(&r.result["id"]);
                if !page.is_empty()
                    && page.bytes().all(|b| b.is_ascii_digit())
                    && page_ids.contains(page.as_str())
                {
                    found |= e.add(format!("Confluence/{page}"), text(&r.result["body"]));
                }
            }
            if !found {
                e.warnings
                    .push("No referenced Confluence page could be verified.".into())
            }
        }
        for file in &req.attachments {
            if !fields["attachment"]
                .as_array()
                .is_some_and(|files| files.iter().any(|a| a["filename"] == file.name))
            {
                return Err(
                    "Choose text attachments whose filenames match files on this issue.".into(),
                );
            }
            e.add(format!("Local copy/{}", file.name), file.text.clone());
        }
        for file in fields["attachment"].as_array().into_iter().flatten() {
            if let Some(name) = file["filename"].as_str()
                && !req.attachments.iter().any(|a| a.name == name)
            {
                e.warnings.push(format!("Attachment not read: {name}"));
            }
        }
        if !e.fragments.keys().any(|k| !k.ends_with("/summary")) {
            return Err(
                "Jira returned no requirement text. Check the description and acceptance fields."
                    .into(),
            );
        }
        Ok(e)
    }

    fn add(&mut self, source: String, value: String) -> bool {
        let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
        if value.is_empty() {
            return false;
        }
        let left = 64_000usize.saturating_sub(self.fragments.values().map(String::len).sum());
        if value.len() > left || self.fragments.len() >= 160 || source.len() > 260 {
            if !self.warnings.iter().any(|w| w.starts_with("Some content")) {
                self.warnings
                    .push("Some content exceeded the import limit and was omitted.".into())
            }
            return false;
        }
        self.fragments.insert(source, value);
        true
    }

    fn add_fields(&mut self, issue: &Value) {
        let key = text(&issue["key"]);
        let fields = &issue["fields"];
        for field in ["summary", "description"] {
            self.add(format!("{key}/{field}"), text(&fields[field]));
        }
        for (field, v) in fields.as_object().into_iter().flatten() {
            let label = issue["names"][field].as_str().unwrap_or(field);
            let name = label.to_lowercase();
            if name.contains("acceptance")
                || name.contains("acceptatie")
                || name.contains("business rule")
                || name.contains("requirement")
                || name.contains("test data")
                || name.contains("precondition")
                || name.contains("definition of done")
            {
                self.add(format!("{key}/{label} ({field})"), text(v));
            }
        }
        if issue["names"].is_null()
            && fields
                .as_object()
                .is_some_and(|f| f.keys().any(|k| k.starts_with("customfield_")))
        {
            self.warnings.push(format!(
                "{key} has unnamed custom fields. Check Jira for additional criteria."
            ));
        }
    }

    fn add_comments(&mut self, calls: &[&Read], key: &str) {
        let mut count = 0;
        let mut expected = None;
        for r in calls
            .iter()
            .filter(|r| r.tool == "listJiraIssueComments" && key_matches(r, key))
        {
            expected = r.result["total"].as_u64().or(expected);
            for comment in r.result["comments"]
                .as_array()
                .or_else(|| r.result.as_array())
                .into_iter()
                .flatten()
                .take(100)
            {
                let id = text(&comment["id"]);
                let source = format!("{key}/comment/{id}");
                if !id.is_empty()
                    && !self.fragments.contains_key(&source)
                    && count < 100
                    && self.add(source, text(&comment["body"]))
                {
                    count += 1;
                }
            }
        }
        if expected != Some(count) {
            self.warnings.push(format!(
                "Read {count} comments. The complete discussion could not be verified."
            ));
        }
    }
}
