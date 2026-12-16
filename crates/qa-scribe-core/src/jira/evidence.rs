use super::{
    JiraRequest, Reference,
    events::{Read, reads},
    lookup::{issue, key_matches},
};
use crate::domain::JiraReport;
use crate::{ai::ProviderGenerationOutput, domain::JiraPreferences};
use serde_json::Value;
use std::collections::BTreeMap;

pub struct Evidence {
    pub report: JiraReport,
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

impl Evidence {
    pub fn add_warning(&mut self, warning: &str) {
        self.warnings.push(warning.into());
    }

    pub fn collect(
        output: &ProviderGenerationOutput,
        target: &Reference,
        req: &JiraRequest,
        prefs: &JiraPreferences,
    ) -> Result<Self, String> {
        let lookup = super::Lookup::new(output, target, prefs)?;
        Self::from_lookup(lookup, None, req, prefs)
    }

    pub fn from_lookup(
        lookup: super::Lookup,
        extra: Option<&ProviderGenerationOutput>,
        req: &JiraRequest,
        prefs: &JiraPreferences,
    ) -> Result<Self, String> {
        let key = &lookup.key;
        let primary = &lookup.primary;
        let site = &lookup.site;
        let optional = extra.map(reads).unwrap_or_default();
        let calls: Vec<_> = lookup
            .events
            .iter()
            .chain(&optional)
            .filter(|r| r.args["cloudId"] == lookup.id || r.args["cloudId"] == *site)
            .collect();
        let fields = &primary["fields"];
        let mut e = Self {
            report: JiraReport {
                depth: prefs.depth,
                ..Default::default()
            },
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
        if let Some(description) = e.fragments.get(&format!("{key}/description")) {
            let mut excerpt: String = description.chars().take(6000).collect();
            if excerpt.len() < description.len() {
                excerpt.push('…');
            }
            e.report.description = Some(excerpt);
        }
        if prefs.comments {
            e.add_comments(&calls, key, &fields["comment"], lookup.comment_limit);
        }
        let mut related_read = 0;
        for (index, (k, kind)) in lookup.related.iter().enumerate() {
            if index >= lookup.issue_limit {
                e.warnings.push(format!(
                    "Skipped {} related issues at the import limit.",
                    lookup.related.len() - index
                ));
                break;
            } else if let Some(item) = issue(&calls, k) {
                let title = text(&item["fields"]["summary"]);
                e.report.labels.insert(
                    k.clone(),
                    format!("{kind} · {}", title.chars().take(140).collect::<String>()),
                );
                related_read += 1;
                e.add_fields(item)
            } else {
                e.report.unavailable.push(k.clone());
                e.warnings.push(format!("{k} was not read."))
            }
        }
        if !lookup.related.is_empty() {
            e.report.details.push(format!(
                "Related issues read · {related_read} of {}",
                lookup.related.len()
            ));
        }
        let mut pages_read = 0;
        if prefs.confluence && lookup.pages.is_empty() {
            e.report
                .details
                .push("Confluence skipped · no supported page links in the description".into());
        }
        for (index, page) in lookup.pages.iter().enumerate() {
            let source = format!("Confluence/{page}");
            if index >= lookup.page_limit {
                e.warnings.push(format!(
                    "Skipped {} Confluence pages at the import limit.",
                    lookup.pages.len() - index
                ));
                break;
            } else if let Some(r) = calls
                .iter()
                .find(|r| r.tool == "getConfluenceContent" && text(&r.result["id"]) == *page)
            {
                let title = text(&r.result["title"]);
                if !title.is_empty() {
                    e.report
                        .labels
                        .insert(source.clone(), title.chars().take(140).collect());
                }
                if e.add(source.clone(), text(&r.result["body"])) {
                    pages_read += 1;
                } else {
                    e.report.unavailable.push(source);
                    e.warnings
                        .push(format!("No usable text from Confluence page {page}."));
                }
            } else {
                e.report.unavailable.push(source);
                e.warnings
                    .push(format!("Confluence page {page} was not read."));
            }
        }
        if !lookup.pages.is_empty() {
            e.report.details.push(format!(
                "Confluence pages read · {pages_read} of {}",
                lookup.pages.len()
            ));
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
        if !e.report.duplicates.is_empty() {
            e.report.details.push(format!(
                "Repeated passages sent once · {}",
                e.report.duplicates.len()
            ));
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
        if source.len() <= 260
            && !source.ends_with("/summary")
            && !self.fragments.contains_key(&source)
            && !self.report.duplicates.contains_key(&source)
            && self.report.duplicates.len() < 160
            && let Some((original, _)) = self
                .fragments
                .iter()
                .find(|(k, v)| !k.ends_with("/summary") && **v == value)
        {
            self.report.duplicates.insert(source, original.clone());
            return true;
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

    fn add_comments(&mut self, calls: &[&Read], key: &str, embedded: &Value, limit: usize) {
        let mut count = 0;
        let mut expected = None;
        for page in std::iter::once(embedded).chain(
            calls
                .iter()
                .filter(|r| r.tool == "listJiraIssueComments" && key_matches(r, key))
                .map(|r| &r.result),
        ) {
            expected = page["total"].as_u64().or(expected);
            for comment in page["comments"]
                .as_array()
                .or_else(|| page.as_array())
                .into_iter()
                .flatten()
                .take(100)
            {
                let id = text(&comment["id"]);
                let source = format!("{key}/comment/{id}");
                if !id.is_empty()
                    && !self.fragments.contains_key(&source)
                    && !self.report.duplicates.contains_key(&source)
                    && count < limit
                    && self.add(source, text(&comment["body"]))
                {
                    count += 1;
                }
            }
        }
        self.report.details.push(format!("Comments read · {count}"));
        if expected != Some(count as u64) {
            self.warnings.push(format!(
                "Read {count} comments. The complete discussion could not be verified."
            ));
        }
    }
}
