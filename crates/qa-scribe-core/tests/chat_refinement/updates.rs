use super::outcomes::{begin, finish};
use super::*;

fn update_request(chat: &ChatState) -> ApplyRefinementRequest {
    ApplyRefinementRequest {
        reference: ChatRef {
            session_id: chat.session_id.clone(),
            draft_id: chat.draft_id.clone(),
        },
        proposal_id: chat.proposals[0].id.clone(),
    }
}

fn stored_record(
    service: &SessionService,
    finding: &Finding,
    test_cases: bool,
) -> serde_json::Value {
    if test_cases {
        serde_json::to_value(&service.list_drafts(&finding.session_id).unwrap()[0]).unwrap()
    } else {
        serde_json::to_value(&service.list_findings(&finding.session_id).unwrap()[0]).unwrap()
    }
}

#[test]
fn atomic_update_saves_both_kinds_and_retry_never_overwrites_a_later_edit() {
    for test_cases in [false, true] {
        let (service, finding, _, start) = begin(test_cases, "Improve this record", false);
        let kind = if test_cases {
            "test_cases_draft"
        } else {
            "finding"
        };
        let chat = finish(
            &service,
            start,
            json!({"kind":"edit","patch":{"kind":kind,"title":"After","bodyMarkdown":"**Expected:** Keep the error visible."}}),
        );
        let request = update_request(&chat);
        let result = service.apply_refinement(request.clone()).unwrap();
        assert_eq!(result.chat.proposals[0].state, RefinementState::Applied);
        let saved = stored_record(&service, &finding, test_cases);
        assert_eq!(saved["title"], "After");
        assert!(
            saved["body"]
                .as_str()
                .unwrap()
                .contains("<strong>Expected:</strong>")
        );
        assert!(
            saved["bodyJson"]
                .as_str()
                .unwrap()
                .contains("qa-scribe-attachment://original")
        );
        assert_eq!(
            saved["metadataJson"],
            chat.proposals[0]
                .before
                .metadata_json
                .clone()
                .map(serde_json::Value::String)
                .unwrap_or_default()
        );
        let stages: i64 = service
            .database()
            .connection()
            .query_row("SELECT COUNT(*) FROM chat_editor_stages", [], |r| r.get(0))
            .unwrap();
        assert_eq!(stages, 0);
        let table = if test_cases { "drafts" } else { "findings" };
        service
            .database()
            .connection()
            .execute(&format!("UPDATE {table} SET title='Later manual edit'"), [])
            .unwrap();
        let retry = service.apply_refinement(request).unwrap();
        assert_eq!(retry.chat.revision, result.chat.revision);
        assert_eq!(
            stored_record(&service, &finding, test_cases)["title"],
            "Later manual edit"
        );
    }
}

#[test]
fn atomic_update_rejects_stale_records_and_unrelated_conversations() {
    for test_cases in [false, true] {
        let (service, finding, _, start) = begin(test_cases, "Improve this record", false);
        let kind = if test_cases {
            "test_cases_draft"
        } else {
            "finding"
        };
        let chat = finish(
            &service,
            start,
            json!({"kind":"edit","patch":{"kind":kind,"title":"After"}}),
        );
        let mut request = update_request(&chat);
        let other = service.load_chat(&finding.session_id).unwrap();
        request.reference.draft_id = other.draft_id;
        assert!(service.apply_refinement(request).is_err());
        let table = if test_cases { "drafts" } else { "findings" };
        service
            .database()
            .connection()
            .execute(
                &format!("UPDATE {table} SET title='Newer saved record'"),
                [],
            )
            .unwrap();
        let before = stored_record(&service, &finding, test_cases);
        assert!(service.apply_refinement(update_request(&chat)).is_err());
        assert_eq!(stored_record(&service, &finding, test_cases), before);
        assert_eq!(
            service
                .read_chat(&update_request(&chat).reference)
                .unwrap()
                .proposals[0]
                .state,
            RefinementState::Offered
        );
    }
}

#[test]
fn atomic_update_rolls_back_record_when_proposal_completion_cannot_be_saved() {
    for test_cases in [false, true] {
        let (service, finding, _, start) = begin(test_cases, "Improve this record", false);
        let kind = if test_cases {
            "test_cases_draft"
        } else {
            "finding"
        };
        let chat = finish(
            &service,
            start,
            json!({"kind":"edit","patch":{"kind":kind,"title":"After"}}),
        );
        let before = stored_record(&service, &finding, test_cases);
        service.database().connection().execute_batch("CREATE TRIGGER fail_update BEFORE UPDATE ON chat_refinements BEGIN SELECT RAISE(ABORT, 'disk full'); END;").unwrap();
        assert!(service.apply_refinement(update_request(&chat)).is_err());
        assert_eq!(stored_record(&service, &finding, test_cases), before);
        assert_eq!(
            service.read_chat(&update_request(&chat).reference).unwrap(),
            chat
        );
    }
}

#[test]
fn title_only_update_preserves_the_stored_rich_body_exactly() {
    for test_cases in [false, true] {
        let (service, finding, _, start) = begin(test_cases, "Improve the title", false);
        let kind = if test_cases {
            "test_cases_draft"
        } else {
            "finding"
        };
        let chat = finish(
            &service,
            start,
            json!({"kind":"edit","patch":{"kind":kind,"title":"After"}}),
        );
        let before = stored_record(&service, &finding, test_cases);
        service.apply_refinement(update_request(&chat)).unwrap();
        let after = stored_record(&service, &finding, test_cases);
        for field in ["body", "bodyJson", "bodyFormat", "metadataJson"] {
            assert_eq!(after[field], before[field]);
        }
    }
}

#[test]
fn title_only_update_includes_unsaved_editor_content_and_user_selected_finding_kind() {
    for test_cases in [false, true] {
        let (service, finding, _, start) = begin(test_cases, "Improve the title", true);
        let kind = if test_cases {
            "test_cases_draft"
        } else {
            "finding"
        };
        let chat = finish(
            &service,
            start,
            json!({"kind":"edit","patch":{"kind":kind,"title":"After"}}),
        );
        service.apply_refinement(update_request(&chat)).unwrap();
        let saved = stored_record(&service, &finding, test_cases);
        assert_eq!(saved["kind"], if test_cases { "testware" } else { "risk" });
        assert_eq!(saved["bodyJson"], chat.proposals[0].after.document_json);
        assert!(saved["body"].as_str().unwrap().contains("Before body"));
        assert!(
            saved["body"]
                .as_str()
                .unwrap()
                .contains("qa-scribe-attachment://original")
        );
    }
}

#[test]
fn compact_findings_accept_title_and_metadata_edits_without_rewriting_the_document() {
    for (count, patch) in [
        (450, json!({"kind":"finding","title":"Revised title"})),
        (
            1100,
            json!({"kind":"finding","metadata":{"severity":"high"}}),
        ),
    ] {
        let (service, seed) = setup();
        let paragraph =
            json!({"type":"paragraph","content":[{"type":"text","text":"Check the receipt."}]});
        let document =
            json!({"schemaVersion":1,"doc":{"type":"doc","content":vec![paragraph;count]}})
                .to_string();
        assert!(document.len() > 32 * 1024);
        let record = service
            .create_finding(FindingDraft {
                session_id: seed.session_id.clone(),
                title: "Checkout".into(),
                kind: FindingKind::Bug,
                body: "<p>Check the receipt.</p>".repeat(count),
                body_json: Some(document.clone()),
                body_format: Some("tiptap_json".into()),
                metadata_json: None,
            })
            .unwrap();
        let mut context = target(&record);
        let ChatTarget::Finding { snapshot } = &mut context else {
            unreachable!()
        };
        snapshot.document_json = document.clone();
        let chat = service
            .begin_record_chat(BeginRecordChatRequest {
                session_id: record.session_id.clone(),
                draft_id: uuid::Uuid::new_v4().to_string(),
                record: ConversationRecord::Finding {
                    record_id: record.id.clone(),
                },
            })
            .unwrap();
        let chat = service
            .save_chat_composer(ChatComposerRequest {
                scope: scope(&chat),
                intent: ChatComposerIntent::Message,
                composer: "Update the finding".into(),
                mode: ChatMode::Chat,
                attachment_ids: vec![],
            })
            .unwrap();
        let start = service
            .start_chat_turn_with_response(
                ChatStartRequest {
                    scope: scope(&chat),
                },
                context,
                ChatRequestIntent::Message,
            )
            .unwrap();
        let chat = finish(&service, start, json!({"kind":"edit","patch":patch}));
        assert_eq!(chat.proposals.len(), 1);
        if count == 1100 {
            let staged = action(&service, &chat, RefinementAction::Stage);
            assert!(matches!(
                staged.proposals[0].state,
                RefinementState::Staged { .. }
            ));
        }
        let request = update_request(&chat);
        service.apply_refinement(request.clone()).unwrap();
        let reopened = service.read_chat(&request.reference).unwrap();
        assert_eq!(reopened.proposals[0].state, RefinementState::Applied);
        let saved = service
            .list_findings(&record.session_id)
            .unwrap()
            .into_iter()
            .find(|f| f.id == record.id)
            .unwrap();
        assert_eq!(saved.body_json.as_deref(), Some(document.as_str()));
        assert_eq!(saved.body, record.body);
        if count == 450 {
            assert_eq!(saved.title, "Revised title");
        } else {
            assert_eq!(
                saved.metadata_json.as_deref(),
                Some(r#"{"severity":"high"}"#)
            );
        }
    }
}
