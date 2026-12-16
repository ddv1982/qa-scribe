use super::{
    JiraRequest, Reference,
    events::{Read, reads},
    lookup::{issue, key_matches},
};
use crate::domain::{JiraReport, JiraSourceState as State};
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

pub(super) fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(nodes) => {
            // ADF marks can split one word across adjacent text nodes.
            let mut value = String::new();
            let mut previous_text = false;
            for node in nodes {
                let inline = node.get("type").is_some_and(|kind| kind == "text");
                if !value.is_empty() && !(previous_text && inline) {
                    value.push_str(match node["type"].as_str() {
                        Some("tableCell" | "tableHeader") => " | ",
                        Some("paragraph" | "heading" | "tableRow" | "listItem" | "hardBreak") => {
                            "\n"
                        }
                        _ => " ",
                    });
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
        if req.retry_source.is_some() {
            return Err("A source retry needs a separate verified lookup.".into());
        }
        let lookup = super::Lookup::new(output, target, prefs)?;
        Self::from_lookup(lookup, None, req, prefs)
    }

    pub fn from_lookup(
        mut lookup: super::Lookup,
        extra: Option<&ProviderGenerationOutput>,
        req: &JiraRequest,
        prefs: &JiraPreferences,
    ) -> Result<Self, String> {
        if let Some(source) = &req.retry_source {
            lookup.restrict_to(source)?;
        }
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
        let retry = req.retry_source.is_some();
        if !retry {
            e.add_fields(primary);
        }
        if let Some(description) = e.fragments.get(&format!("{key}/description")) {
            let mut excerpt: String = description.chars().take(6000).collect();
            if excerpt.len() < description.len() {
                excerpt.push('…');
            }
            e.report.description = Some(excerpt);
        }
        let discussion = format!("{key}/comments");
        if prefs.comments && (!retry || req.retry_source.as_ref() == Some(&discussion)) {
            let embedded = if retry {
                &Value::Null
            } else {
                &fields["comment"]
            };
            e.add_comments(&calls, key, embedded, lookup.comment_limit);
        }
        let mut related_read = 0;
        for (index, (k, kind)) in lookup.related.iter().enumerate() {
            if index >= lookup.issue_limit {
                for source in lookup.related.keys().skip(index).take(16) {
                    e.missing(source.clone(), State::Limit);
                }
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
                e.add_fields(item);
            } else {
                let denied = calls
                    .iter()
                    .any(|r| r.tool == "getJiraIssue" && key_matches(r, k) && r.denied);
                e.missing(
                    k.clone(),
                    if denied {
                        State::Denied
                    } else {
                        State::NotRead
                    },
                );
            }
        }
        if !lookup.related.is_empty() {
            e.report.details.push(format!(
                "Related issues read · {related_read} of {}",
                lookup.related.len()
            ));
        }
        let mut pages_read = 0;
        if !retry && prefs.confluence && lookup.pages.is_empty() {
            e.report
                .details
                .push("Confluence skipped · no supported page links in the description".into());
        }
        for (index, page) in lookup.pages.iter().enumerate() {
            let source = format!("Confluence/{page}");
            if index >= lookup.page_limit {
                for id in lookup.pages.iter().skip(index).take(16) {
                    e.missing(format!("Confluence/{id}"), State::Limit);
                }
                e.warnings.push(format!(
                    "Skipped {} Confluence pages at the import limit.",
                    lookup.pages.len() - index
                ));
                break;
            }
            let (title, body) = super::confluence::read_page(&calls, page);
            if let Some(title) = title {
                e.report.labels.insert(source.clone(), title);
            }
            match body {
                Ok(value) => {
                    if e.add(source.clone(), value) {
                        pages_read += 1;
                    } else {
                        e.missing(source, State::Limit);
                    }
                }
                Err(reason) => e.missing(source, reason),
            }
        }
        if !lookup.pages.is_empty() {
            e.report.details.push(format!(
                "Confluence pages read · {pages_read} of {}",
                lookup.pages.len()
            ));
        }
        if !retry {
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
        }
        super::budget::allocate(&mut e);
        if !e.report.duplicates.is_empty() {
            e.report.details.push(format!(
                "Repeated passages sent once · {}",
                e.report.duplicates.len()
            ));
        }
        if !e.fragments.keys().any(|k| !k.ends_with("/summary")) {
            if retry {
                return Err(match e.report.coverage.values().next() {
                    Some(State::Denied) => {
                        "Access denied. Check the connector account and source permissions."
                    }
                    Some(State::Empty) => {
                        "The source returned no text. Check the original page or issue."
                    }
                    Some(State::Unsupported) => {
                        "The source format is unsupported. Open the original and check its content."
                    }
                    _ => "No new text was returned. Check source access and try again.",
                }
                .into());
            }
            return Err(
                "Jira returned no requirement text. Check the description and acceptance fields."
                    .into(),
            );
        }
        Ok(e)
    }

    fn missing(&mut self, source: String, state: State) {
        self.report.coverage.insert(source.clone(), state);
        self.report.unavailable.push(source);
    }

    fn add(&mut self, source: String, value: String) -> bool {
        let mut lines: Vec<_> = value
            .lines()
            .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|s| !s.is_empty())
            .collect();
        // Some exports repeat entire prose blocks. Do not collapse table rows.
        lines.dedup_by(|a, b| a.len() >= 80 && !a.contains('|') && a == b);
        let mut value = lines.join("\n");
        if !source.starts_with("Confluence/") && value.len() <= 800 {
            value = value.replace('\n', " ");
        }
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
        if self.fragments.len() >= 160 || source.len() > 260 {
            if source.len() <= 260
                && self.report.unavailable.len() < 160
                && !source.starts_with("Confluence/")
            {
                self.missing(source, State::Limit);
            }
            if !self.warnings.iter().any(|w| w.starts_with("Source limit")) {
                self.warnings.push(
                    "Source limit reached. Disable optional sources or shorten long field names."
                        .into(),
                );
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
        if limit == 0 {
            if embedded["total"] != 0 {
                self.missing(format!("{key}/comments"), State::Limit);
            }
            return;
        }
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
        if count == 0 && expected != Some(0) {
            let denied = calls
                .iter()
                .any(|r| r.tool == "listJiraIssueComments" && key_matches(r, key) && r.denied);
            self.missing(
                format!("{key}/comments"),
                if denied {
                    State::Denied
                } else {
                    State::NotRead
                },
            );
        } else if expected != Some(count as u64) {
            self.warnings.push(format!(
                "Read {count} comments. The complete discussion could not be verified."
            ));
        }
    }
}
