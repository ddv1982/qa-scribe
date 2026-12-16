use super::*;
use crate::domain::JiraSourceState as State;

fn linked() -> Vec<Value> {
    let mut data = events();
    data[1] = tool(
        "getJiraIssue",
        json!({"cloudId":"shop","issueIdOrKey":"SHOP-12"}),
        json!({"key":"SHOP-12","fields":{"summary":"Reset password",
            "description":"Issue reset links. https://shop.atlassian.net/wiki/spaces/T/pages/111/Rules https://shop.atlassian.net/wiki/spaces/T/pages/222/Access",
            "subtasks":[{"key":"SHOP-13"}]}}),
    );
    data
}

fn page(id: &str, body: Value) -> Value {
    tool(
        "getConfluenceContent",
        json!({"cloudId":"shop","pageId":id}),
        json!({"data":{"page":{"id":id,"title":"Policy","body":body}}}),
    )
}

fn prefs() -> JiraPreferences {
    JiraPreferences {
        confluence: true,
        ..Default::default()
    }
}

#[test]
fn claude_shares_budget_and_preserves_a_late_table_and_unicode_quotes() {
    let mut data = linked();
    let html = format!(
        "<p>{}</p><script>hidden</script><h2>Reset policy</h2><table><tr><th>Plan</th><th>Expiry</th></tr><tr><td><p>Guest</p></td><td><p>Must expire after 1 hour</p></td></tr></table>",
        "長".repeat(24000)
    );
    data.push(page("111", json!({"storage":{"value":html}})));
    data.push(page("222",json!({"markdown":format!("{}\n# Rules\nAn administrator must approve access.","💡".repeat(20000))})));
    let e = Evidence::collect(
        &claude_output(&data),
        &reference("SHOP-12").unwrap(),
        &request(),
        &prefs(),
    )
    .unwrap();
    assert!(e.fragments.values().map(String::len).sum::<usize>() <= 64000);
    for id in ["111", "222"] {
        assert_eq!(
            e.report.coverage[&format!("Confluence/{id}")],
            State::Partial
        );
    }
    assert!(e.report.unavailable.is_empty());
    let rules = &e.fragments["Confluence/111"];
    assert!(rules.contains("Guest | Must expire after 1 hour"));
    assert!(rules.contains("Plan | Expiry") && rules.contains("Reset policy"));
    assert!(!rules.contains("hidden") && !rules.contains("<tr>"));
    assert!(e.fragments["Confluence/222"].contains("administrator must approve"));
    assert!(e.fragments["SHOP-12/description"].starts_with("Issue reset links"));
    let mut response = review();
    response["points"][0]["source"] = json!("Confluence/111");
    response["points"][0]["quote"] = json!("Must expire after 1 hour");
    e.extract(&response.to_string()).unwrap();
}

#[test]
fn retry_is_restricted_to_verified_links_and_only_sends_the_selected_page() {
    let target = reference("SHOP-12").unwrap();
    let data = claude_output(&linked());
    let new_lookup = || Lookup::new(&data, &target, &prefs()).unwrap();
    for invalid in ["Confluence/333", "SHOP-88", "Confluence/111 extra"] {
        assert!(new_lookup().restrict_to(invalid).is_err());
    }
    let mut lookup = new_lookup();
    lookup.restrict_to("Confluence/222").unwrap();
    let (prompt, tools) = lookup.follow_up().unwrap();
    assert_eq!(tools, vec!["getConfluenceContent"]);
    assert!(prompt.contains("222") && !prompt.contains("111") && !prompt.contains("SHOP-13"));
    let adf = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Revoke tokens."}]}]});
    let extra = claude_output(&[
        page("111", json!("unrelated")),
        page("222", json!({"atlas_doc_format":{"value":adf.to_string()}})),
    ]);
    let req = JiraRequest {
        retry_source: Some("Confluence/222".into()),
        ..request()
    };
    let e = Evidence::from_lookup(lookup, Some(&extra), &req, &prefs()).unwrap();
    assert_eq!(e.fragments.len(), 1);
    assert_eq!(e.fragments["Confluence/222"], "Revoke tokens.");
    assert!(!e.prompt(&prefs(), None).contains("Issue reset links"));
}

#[test]
fn distinguishes_empty_unknown_and_denied_without_echoing_tool_errors() {
    let mut data = linked();
    data.push(page("111", json!({"value":"   "})));
    data.push(page("222", json!({"unknown":"payload"})));
    let e = collect(data.clone(), &request(), &prefs()).unwrap();
    assert_eq!(e.report.coverage["Confluence/111"], State::Empty);
    assert_eq!(e.report.coverage["Confluence/222"], State::Unsupported);
    let mut log: Vec<_> = claude_output(&data).claude_events().collect();
    let last = &mut log.last_mut().unwrap()["message"]["content"][0];
    last["is_error"] = json!(true);
    last["content"] = json!("Permission denied. Private diagnostic.");
    let output = result(log, GenerationOutputFormat::ClaudeStreamJson);
    let e = Evidence::collect(
        &output,
        &reference("SHOP-12").unwrap(),
        &request(),
        &prefs(),
    )
    .unwrap();
    assert_eq!(e.report.coverage["Confluence/222"], State::Denied);
    assert!(
        !serde_json::to_string(&e.report)
            .unwrap()
            .contains("Private diagnostic")
    );
}

#[test]
fn quick_depth_marks_unread_discussion_as_limited_unless_known_empty() {
    let prefs = JiraPreferences {
        depth: crate::domain::JiraDepth::Quick,
        ..Default::default()
    };
    for total in [json!(2), Value::Null, json!(0)] {
        let mut data = events();
        data.truncate(2);
        data[1] = tool(
            "getJiraIssue",
            json!({"cloudId":"shop","issueIdOrKey":"SHOP-12"}),
            json!({"key":"SHOP-12","fields":{"summary":"Reset","description":"Expire links.",
                "comment":{"total":total,"comments":[]}}}),
        );
        let evidence = collect(data, &request(), &prefs).unwrap();
        assert_eq!(
            evidence.report.coverage.get("SHOP-12/comments"),
            (total != 0).then_some(&State::Limit)
        );
    }
}
