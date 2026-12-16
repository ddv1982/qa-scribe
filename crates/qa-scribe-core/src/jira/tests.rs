#[path = "source_tests.rs"]
mod source_tests;
use super::*;
use crate::{
    ai::{GenerationOutputFormat, ProviderGenerationOutput},
    domain::{JiraBinding, SessionDraft, SessionPatch},
    services::SessionService,
};
use serde_json::{Value, json};

fn request() -> JiraRequest {
    JiraRequest {
        depth: None,
        retry_source: None,
        session_id: "s".into(),
        reference: "SHOP-12".into(),
        focus: "expiry".into(),
        attachments: vec![],
    }
}
fn result(events: Vec<Value>, output_format: GenerationOutputFormat) -> ProviderGenerationOutput {
    ProviderGenerationOutput {
        exit_success: Some(true),
        stdout: events
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
            .into_bytes(),
        stderr: vec![],
        assistant_text: Some("SHOP-12".into()),
        output_format,
        cancelled: false,
        model_report: None,
    }
}
fn tool(name: &str, args: Value, value: Value) -> Value {
    json!({"type":"item.completed","item":{"type":"mcp_tool_call","server":"qa_scribe_atlassian","tool":name,"arguments":args,"status":"completed","result":{"content":[{"type":"text","text":value.to_string()}]}}})
}
fn events() -> Vec<Value> {
    vec![
        tool(
            "getAccessibleAtlassianResources",
            json!({}),
            json!([{"id":"shop","url":"https://shop.atlassian.net"}]),
        ),
        tool(
            "getJiraIssue",
            json!({"cloudId":"shop","issueIdOrKey":"SHOP-12"}),
            json!({"key":"SHOP-12","names":{"customfield_10":"Acceptance criteria"},"fields":{
            "summary":"Reset password","customfield_10":"Expire links after 15 minutes.",
            "description":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Reject reused links."}]}]},
            "subtasks":[{"key":"SHOP-13"}],"attachment":[{"filename":"example.csv"}]}}),
        ),
        tool(
            "listJiraIssueComments",
            json!({"cloudId":"shop","issueIdOrKey":"SHOP-12"}),
            json!({"total":2,"comments":[{"id":"101","body":"Maybe 30 minutes?"}]}),
        ),
        tool(
            "getJiraIssue",
            json!({"cloudId":"shop","issueIdOrKey":"SHOP-13"}),
            json!({"key":"SHOP-13","fields":{"summary":"Track retries","description":"No duplicate sends"}}),
        ),
    ]
}
fn collect(
    events: Vec<Value>,
    req: &JiraRequest,
    prefs: &JiraPreferences,
) -> Result<Evidence, String> {
    Evidence::collect(
        &result(events, GenerationOutputFormat::CodexJsonl),
        &reference(&req.reference)?,
        req,
        prefs,
    )
}
fn review() -> Value {
    json!({"goal":"Reject used reset links","points":[{"kind":"requirement","source":"SHOP-12/description","quote":"Reject reused links.","text":"Reject reused links."}]})
}
#[test]
fn normalizes_trusted_links_and_rejects_ambiguous_or_command_like_references() {
    assert_eq!(
        reference("https://example.atlassian.net/browse/shop-412?x=3")
            .unwrap()
            .key,
        "SHOP-412"
    );
    assert_eq!(reference("app_2-1").unwrap().key, "APP_2-1");
    for invalid in [
        "SHOP-1 SHOP-2",
        "AC-0",
        "X-2; echo unsafe",
        "https://evil.test/browse/SHOP-1",
        "https://user@site.atlassian.net/browse/SHOP-1",
        "https://site.atlassian.net/browse/KEY-1/extra",
    ] {
        assert!(reference(invalid).is_err());
    }
}
#[test]
fn a_claim_without_a_verified_issue_read_is_never_an_import() {
    let req = request();
    let prefs = JiraPreferences::default();
    assert!(collect(vec![], &req, &prefs).is_err());
    for (field, value) in [
        ("status", "failed"),
        ("server", "other"),
        ("tool", "searchJiraIssuesUsingJql"),
    ] {
        let mut data = events();
        data[1]["item"][field] = json!(value);
        assert!(collect(data, &req, &prefs).is_err());
    }
    let mut data = events();
    data[1]["item"]["arguments"]["cloudId"] = json!("another");
    assert!(collect(data, &req, &prefs).is_err());
    let mut data = events();
    data[1]["item"]["result"]["isError"] = json!(true);
    assert!(collect(data, &req, &prefs).is_err());
    let mut data = events();
    data[0] = tool(
        "getAccessibleAtlassianResources",
        json!({}),
        json!([{"id":"shop","url":"https://shop.atlassian.net"},{"id":"other","url":"https://other.atlassian.net"}]),
    );
    assert!(collect(data.clone(), &req, &prefs).is_err());
    assert!(
        collect(
            data.clone(),
            &JiraRequest {
                reference: "https://shop.atlassian.net/browse/SHOP-12".into(),
                ..request()
            },
            &prefs
        )
        .is_ok()
    );
    assert!(
        collect(
            data,
            &JiraRequest {
                reference: "https://other.atlassian.net/browse/SHOP-12".into(),
                ..request()
            },
            &prefs
        )
        .is_err()
    );
}
#[test]
fn includes_only_selected_context_and_exposes_incomplete_reads() {
    let mut req = request();
    let mut prefs = JiraPreferences::default();
    let e = collect(events(), &req, &prefs).unwrap();
    let prompt = e.prompt(&prefs, None);
    for expected in [
        "Reject reused links.",
        "15 minutes",
        "Maybe 30 minutes",
        "No duplicate sends",
        "expiry",
    ] {
        assert!(prompt.contains(expected));
    }
    assert!(e.warnings.iter().any(|w| w.contains("discussion")));
    assert!(e.warnings.iter().any(|w| w.contains("example.csv")));
    prefs.comments = false;
    prefs.subtasks = false;
    req.attachments.push(JiraAttachment {
        name: "example.csv".into(),
        text: "sample input".into(),
    });
    let e = collect(events(), &req, &prefs).unwrap();
    let prompt = e.prompt(&prefs, None);
    assert!(!prompt.contains("Maybe 30 minutes"));
    assert!(!prompt.contains("No duplicate sends"));
    assert!(prompt.contains("sample input"));
    req.attachments[0].name = "unrelated.csv".into();
    assert!(collect(events(), &req, &prefs).is_err());
}

fn claude_output(events: &[Value]) -> ProviderGenerationOutput {
    let mut log = vec![];
    for (i, e) in events.iter().enumerate() {
        let item = &e["item"];
        let name = format!(
            "mcp__claude_ai_Atlassian_MCP__{}",
            item["tool"].as_str().unwrap()
        );
        log.push(json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":i.to_string(),"name":name,"input":item["arguments"]}]}}));
        log.push(json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":i.to_string(),"content":item["result"]["content"]}]}}));
    }
    result(log, GenerationOutputFormat::ClaudeStreamJson)
}

#[test]
fn claude_requires_the_corresponding_successful_atlassian_tool_result() {
    let read = |output: &ProviderGenerationOutput| {
        Evidence::collect(
            output,
            &reference("SHOP-12").unwrap(),
            &request(),
            &JiraPreferences::default(),
        )
    };
    let output = claude_output(&events());
    assert!(read(&output).is_ok());
    let mut log: Vec<_> = output.claude_events().collect();
    log[3]["message"]["content"][0]["tool_use_id"] = json!("unrelated");
    assert!(read(&result(log, GenerationOutputFormat::ClaudeStreamJson)).is_err());
}

#[test]
fn claude_resource_discovery_accepts_links_and_keys_only_for_readable_jira_sites() {
    let site = json!({"url":"https://shop.atlassian.net","cloudId":"shop",
        "products":[{"id":"jira","access":"read-write"}]});
    let other = json!({"url":"https://other.atlassian.net","cloudId":"other",
        "products":[{"id":"confluence","access":"read-write"}]});
    let read = |resources: Value, input: &str| {
        let mut events = events();
        events[0] = tool(
            "getAccessibleAtlassianResources",
            json!({}),
            json!({"data":{"resources":resources}}),
        );
        let req = JiraRequest {
            reference: input.into(),
            ..request()
        };
        Evidence::collect(
            &claude_output(&events),
            &reference(input)?,
            &req,
            &JiraPreferences::default(),
        )
    };
    let link = "https://shop.atlassian.net/browse/SHOP-12";
    for input in [link, "shop-12"] {
        assert_eq!(read(json!([site, other]), input).unwrap().url, link);
    }
    let mut second = other.clone();
    second["products"] = json!([{"id":"jira","access":"read-only"}]);
    assert!(
        read(json!([site, second]), "SHOP-12")
            .err()
            .unwrap()
            .contains("Several")
    );
    assert!(read(json!([site, second]), link).is_ok());
    assert!(read(json!([second]), link).is_err());
    let mut invalid = site.clone();
    invalid["cloudId"] = json!("unrelated");
    assert!(read(json!([invalid]), link).is_err());
    invalid["cloudId"] = json!("shop");
    for products in [
        json!([]),
        other["products"].clone(),
        json!([{"id":"jira","access":"none"}]),
    ] {
        invalid["products"] = products;
        assert!(read(json!([invalid]), link).is_err());
    }
}

#[test]
fn wrapped_issue_and_comment_reads_still_require_the_requested_key_and_a_successful_call() {
    let mut data = events();
    let args = json!({"cloudId":"shop", "issueIdOrKey":"SHOP-12"});
    let wrapped = json!({"data":{"issue":{"key":"SHOP-12","fields":{
        "summary":"Reset","description":"Expire old codes."
    }}}});
    data[1] = tool("getJiraIssue", args.clone(), wrapped.clone());
    data[2] = tool(
        "listJiraIssueComments",
        args.clone(),
        json!({"data":{
            "comments":[{"id":"123","body":"Also test retries."}],"total":1
        }}),
    );
    let read = |events: &[Value]| {
        Evidence::collect(
            &claude_output(events),
            &reference("SHOP-12")?,
            &request(),
            &JiraPreferences::default(),
        )
    };
    let e = read(&data).unwrap();
    assert_eq!(e.fragments["SHOP-12/description"], "Expire old codes.");
    assert_eq!(e.fragments["SHOP-12/comment/123"], "Also test retries.");
    let mut wrong = wrapped.clone();
    wrong["data"]["issue"]["key"] = json!("SHOP-99");
    data[1] = tool("getJiraIssue", args.clone(), wrong);
    assert!(read(&data).is_err());
    let mut failed = wrapped;
    failed["isError"] = json!(true);
    data[1] = tool("getJiraIssue", args, failed);
    assert!(read(&data).is_err());
}

#[test]
fn ungrounded_quotes_and_malformed_reviews_are_rejected() {
    let parse = |response: &str| {
        collect(events(), &request(), &JiraPreferences::default())
            .unwrap()
            .extract(response)
    };
    assert!(parse("not json").is_err());
    for (field, value) in [
        ("quote", "Expire after 24 hours."),
        ("kind", "assistant"),
        ("source", "SHOP-99/description"),
        ("text", "one\ntwo"),
    ] {
        let mut invalid = review();
        invalid["points"][0][field] = json!(value);
        assert!(parse(&invalid.to_string()).is_err());
    }
}
#[test]
fn snapshot_and_criteria_save_together_and_reject_stale_refreshes() {
    let service = SessionService::in_memory().unwrap();
    let session = service
        .create_session(SessionDraft {
            title: "Reset".into(),
            ..Default::default()
        })
        .unwrap();
    let story = collect(events(), &request(), &JiraPreferences::default())
        .unwrap()
        .extract(&review().to_string())
        .unwrap();
    let snap = JiraSnapshot {
        story,
        bindings: vec![JiraBinding {
            id: "AC-1".into(),
            point: 0,
            approved: "Reject reused links.".into(),
        }],
        retired: vec![],
        needs_review: vec![],
        excluded: vec![],
    };
    let patch = SessionPatch {
        acceptance_criteria: Some(Some("AC-1 Reject reused links.".into())),
        related_reference: Some(Some(snap.story.url.clone())),
        jira_snapshot: Some(Some(snap.clone())),
        expected_sheet_version: Some(session.updated_at),
        ..Default::default()
    };
    service.update_session(&session.id, patch).unwrap();
    assert!(
        service
            .update_session(
                &session.id,
                SessionPatch {
                    expected_sheet_version: Some("stale".into()),
                    jira_snapshot: Some(None),
                    acceptance_criteria: Some(None),
                    ..Default::default()
                }
            )
            .is_err()
    );
    let saved = service.reopen_session(&session.id).unwrap();
    assert_eq!(saved.jira_snapshot, Some(snap));
    assert_eq!(
        saved.acceptance_criteria.as_deref(),
        Some("AC-1 Reject reused links.")
    );
}

#[test]
fn formatted_identifiers_survive_jira_extraction_and_quote_verification() {
    let mut data = events();
    data[1] = tool(
        "getJiraIssue",
        json!({"cloudId":"shop", "issueIdOrKey":"SHOP-12"}),
        json!({"key":"SHOP-12","fields":{"summary":"Error messages","description":{
            "type":"doc","content":[
                {"type":"paragraph","content":[
                    {"type":"text","text":"Return ERR_"},
                    {"type":"text","text":"AUTH","marks":[{"type":"strong"}]},
                    {"type":"text","text":"."},
                    {"type":"hardBreak"},
                    {"type":"text","text":"Retry."}
                ]},
                {"type":"paragraph","content":[{"type":"text","text":"Stop."}]}
            ]
        }}}),
    );
    let evidence = collect(data, &request(), &JiraPreferences::default()).unwrap();
    let mut draft = review();
    draft["points"][0]["quote"] = json!("Return ERR_AUTH. Retry. Stop.");
    draft["points"][0]["text"] = json!("Return ERR_AUTH.");
    assert_eq!(
        evidence.fragments["SHOP-12/description"],
        "Return ERR_AUTH. Retry. Stop."
    );
    assert!(evidence.extract(&draft.to_string()).is_ok());
}

#[test]
fn optional_reads_only_request_explicit_same_site_sources_and_missing_comments() {
    let target = reference("SHOP-12").unwrap();
    let mut prefs = JiraPreferences {
        confluence: true,
        subtasks: false,
        ..Default::default()
    };
    let primary = |description: &str| {
        let mut data = events();
        data[1] = tool(
            "getJiraIssue",
            json!({"cloudId":"shop","issueIdOrKey":"SHOP-12"}),
            json!({
                "key":"SHOP-12","fields":{"summary":"Reset","description":description,
                    "comment":{"total":0,"comments":[]},"parent":{"key":"SHOP-99"}}
            }),
        );
        data.truncate(2);
        result(data, GenerationOutputFormat::CodexJsonl)
    };
    let no_pages = primary("See https://other.atlassian.net/wiki/spaces/M/pages/111/Title");
    let lookup = Lookup::new(&no_pages, &target, &prefs).unwrap();
    assert!(lookup.follow_up().is_none());
    let e = Evidence::from_lookup(lookup, None, &request(), &prefs).unwrap();
    assert!(e.warnings.is_empty());
    assert!(
        e.report
            .details
            .iter()
            .any(|d| d.contains("Confluence skipped"))
    );
    let linked = primary(
        "See https://shop.atlassian.net/wiki/spaces/M/pages/222/Title and https://other.atlassian.net/wiki/spaces/M/pages/111/Title",
    );
    let lookup = Lookup::new(&linked, &target, &prefs).unwrap();
    let (prompt, tools) = lookup.follow_up().unwrap();
    assert_eq!(tools, vec!["getConfluenceContent"]);
    assert!(prompt.contains("222") && !prompt.contains("111") && !prompt.contains("SHOP-99"));
    let e = Evidence::from_lookup(lookup, None, &request(), &prefs).unwrap();
    assert_eq!(e.report.unavailable, vec!["Confluence/222"]);
    prefs.depth = crate::domain::JiraDepth::Quick;
    assert!(
        Lookup::new(&linked, &target, &prefs)
            .unwrap()
            .follow_up()
            .is_none()
    );
}

#[test]
fn duplicate_passages_keep_citations_and_reuse_only_identical_extractions() {
    let mut data = events();
    data[2] = tool(
        "listJiraIssueComments",
        json!({"cloudId":"shop","issueIdOrKey":"SHOP-12"}),
        json!({"total":2,"comments":[{"id":"20","body":"Reject reused links."},{"id":"21","body":"Reject reused links."}]}),
    );
    let req = request();
    let prefs = JiraPreferences::default();
    let e = collect(data, &req, &prefs).unwrap();
    assert_eq!(
        e.prompt(&prefs, None)
            .matches("Reject reused links.")
            .count(),
        1
    );
    assert_eq!(
        e.report.duplicates["SHOP-12/comment/20"],
        "SHOP-12/description"
    );
    let saved = JiraSnapshot {
        story: e.parse_review(&review().to_string()).unwrap(),
        bindings: vec![],
        retired: vec![],
        excluded: vec![],
        needs_review: vec![],
    };
    let mut saved = saved;
    assert!(e.reuse(Some(&saved), &prefs, "model").is_none());
    let mut report = e.report.clone();
    report.fingerprint = e.fingerprint(&prefs, "model", &saved.story);
    saved.story.report = Some(report);
    let refreshed = e.reuse(Some(&saved), &prefs, "model").unwrap();
    assert!(
        refreshed
            .sources
            .contains(&"SHOP-12/comment/21".to_string())
    );
    assert!(e.reuse(Some(&saved), &prefs, "other").is_none());
    let changed = JiraPreferences {
        prompt: "Different instructions".into(),
        ..prefs.clone()
    };
    assert!(e.reuse(Some(&saved), &changed, "model").is_none());
    let new_data = collect(events(), &req, &prefs).unwrap();
    assert!(new_data.reuse(Some(&saved), &prefs, "model").is_none());
}
