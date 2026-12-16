use std::{
    sync::{
        Arc, Barrier,
        mpsc::{Receiver, TryRecvError},
    },
    thread,
};

use qa_scribe_core::domain::AiProvider;

use super::{
    ChatPermissionDecision, ChatPermissionDecisionRequest, ChatPermissionDetails,
    GenerationJobState, GenerationJobStatus, JobControl, JobStore,
};

fn details() -> ChatPermissionDetails {
    ChatPermissionDetails {
        can_approve: true,
        provider: AiProvider::ClaudeCode,
        title: "Read a file".into(),
        tool_name: Some("read_file".into()),
        server_name: Some("local".into()),
        input_json: Some(r#"{"path":"README.md"}"#.into()),
        log_query: None,
    }
}

fn connector_read() -> ChatPermissionDetails {
    ChatPermissionDetails {
        server_name: None,
        tool_name: Some("mcp__claude_ai_Atlassian_MCP__getAccessibleAtlassianResources".into()),
        input_json: Some("{}".into()),
        ..details()
    }
}

fn insert(store: &JobStore, action: &str, running: bool) -> JobControl {
    let (_, control) = store
        .insert_generation_job("job".into(), "session".into(), action.into())
        .expect("job inserts");
    if running {
        store.mark_running("job", "run".into(), "Ready").unwrap();
    }
    control
}

fn publish(store: &JobStore) -> (GenerationJobStatus, Receiver<super::PermissionReply>) {
    store
        .publish_chat_permission("job", details())
        .expect("running chat requests permission")
}

fn decision(status: &GenerationJobStatus) -> ChatPermissionDecisionRequest {
    let pending = status.pending_permission.as_ref().expect("pending request");
    ChatPermissionDecisionRequest {
        job_id: status.job_id.clone(),
        session_id: status.session_id.clone(),
        request_id: pending.request_id.clone(),
        provider: pending.provider,
        decision: ChatPermissionDecision::Approve,
    }
}

fn assert_cleared(store: &JobStore, receiver: &Receiver<super::PermissionReply>) {
    assert!(store.status("job").unwrap().pending_permission.is_none());
    assert_eq!(receiver.try_recv(), Err(TryRecvError::Disconnected));
}

#[test]
fn chat_permission_bulk_is_single_use_bound_to_prompt_and_respects_unavailable_approval() {
    let bulk: ChatPermissionDecision = serde_json::from_str("\"approveResponse\"").unwrap();
    let store = JobStore::default();
    insert(&store, "chat", true);
    store
        .enable_chat_reads(
            "job",
            vec![qa_scribe_core::domain::GenerationReadSource::Jira],
        )
        .unwrap();
    let (status, receiver) = store
        .publish_chat_permission("job", connector_read())
        .unwrap();
    let mut request = decision(&status);
    request.decision = bulk;
    for field in ["job", "session", "token", "provider"] {
        let mut forged = request.clone();
        match field {
            "job" => forged.job_id = "another-job".into(),
            "session" => forged.session_id = "another-session".into(),
            "token" => forged.request_id = "another-token".into(),
            _ => forged.provider = AiProvider::CodexCli,
        }
        assert!(store.decide_chat_permission(forged).is_err());
        assert_eq!(receiver.try_recv(), Err(TryRecvError::Empty));
    }
    let grant = store
        .decide_chat_permission(request.clone())
        .unwrap()
        .automatic_approvals
        .unwrap();
    assert_eq!(receiver.try_recv(), Ok(bulk));
    assert!(store.decide_chat_permission(request.clone()).is_err());
    let (next, auto) = store
        .publish_chat_permission("job", connector_read())
        .unwrap();
    assert!(next.pending_permission.is_none());
    assert_eq!(auto.try_recv(), Ok(ChatPermissionDecision::Approve));
    assert_eq!(next.automatic_approvals.unwrap().count, 2);
    let (manual, reply) = publish(&store);
    assert!(manual.pending_permission.is_some());
    request.decision = ChatPermissionDecision::StopAutomatic;
    assert!(store.decide_chat_permission(request.clone()).is_err());
    request.request_id = grant.grant_id;
    let stopped = store.decide_chat_permission(request).unwrap();
    assert!(stopped.automatic_approvals.is_none());
    assert_eq!(stopped.pending_permission, manual.pending_permission);
    store.decide_chat_permission(decision(&manual)).unwrap();
    assert_eq!(reply.try_recv(), Ok(ChatPermissionDecision::Approve));
    let (next, reply) = store
        .publish_chat_permission("job", connector_read())
        .unwrap();
    assert!(next.pending_permission.is_some());
    store.decide_chat_permission(decision(&next)).unwrap();
    assert_eq!(reply.try_recv(), Ok(ChatPermissionDecision::Approve));

    let mut metadata = details();
    metadata.can_approve = false;
    let (status, receiver) = store.publish_chat_permission("job", metadata).unwrap();
    let mut request = decision(&status);
    request.decision = bulk;
    assert!(store.decide_chat_permission(request.clone()).is_err());
    assert_eq!(store.status("job").unwrap(), status);
    assert_eq!(receiver.try_recv(), Err(TryRecvError::Empty));
    request.decision = ChatPermissionDecision::Deny;
    store.decide_chat_permission(request).unwrap();
    assert_eq!(receiver.try_recv(), Ok(ChatPermissionDecision::Deny));
}

#[test]
fn response_grant_expires_on_cancellation_deletion_or_terminal_state() {
    for ending in ["cancel", "delete", "fail", "complete"] {
        let store = JobStore::default();
        insert(&store, "chat", true);
        store
            .enable_chat_reads(
                "job",
                vec![qa_scribe_core::domain::GenerationReadSource::Jira],
            )
            .unwrap();
        let (status, approved) = store
            .publish_chat_permission("job", connector_read())
            .unwrap();
        let mut grant = decision(&status);
        grant.decision = ChatPermissionDecision::ApproveResponse;
        let active = store.decide_chat_permission(grant.clone()).unwrap();
        grant.request_id = active.automatic_approvals.unwrap().grant_id;
        grant.decision = ChatPermissionDecision::StopAutomatic;
        assert_eq!(
            approved.try_recv(),
            Ok(ChatPermissionDecision::ApproveResponse)
        );
        let (status, receiver) = publish(&store);
        assert!(status.automatic_approvals.is_some());
        let request = decision(&status);
        let deletion = if ending == "delete" {
            Some(store.begin_session_deletion("session").unwrap())
        } else {
            None
        };
        match ending {
            "cancel" => {
                store.cancel("job").unwrap();
            }
            "delete" => {
                deletion.as_ref().unwrap().cancel_jobs().unwrap();
            }
            "fail" => {
                store.fail("job", "failed").unwrap();
            }
            _ => {
                store.complete("job").unwrap();
            }
        }
        assert!(store.decide_chat_permission(request).is_err());
        assert!(store.decide_chat_permission(grant).is_err());
        assert!(store.status("job").unwrap().automatic_approvals.is_none());
        assert_cleared(&store, &receiver);
    }
}

#[test]
fn chat_permission_unavailable_approve_keeps_token_for_explicit_deny() {
    let store = JobStore::default();
    insert(&store, "chat", true);
    let mut metadata = details();
    metadata.provider = AiProvider::CopilotCli;
    metadata.can_approve = false;
    let (status, receiver) = store.publish_chat_permission("job", metadata).unwrap();
    assert!(!status.pending_permission.as_ref().unwrap().can_approve);
    assert_eq!(
        serde_json::to_value(&status).unwrap()["pendingPermission"]["canApprove"],
        false
    );
    let pending_json = serde_json::to_value(status.pending_permission.as_ref().unwrap()).unwrap();
    let roundtrip: super::ChatPermissionRequest = serde_json::from_value(pending_json).unwrap();
    assert!(!roundtrip.can_approve);
    let mut request = decision(&status);
    assert!(store.decide_chat_permission(request.clone()).is_err());
    assert_eq!(store.status("job").unwrap(), status);
    assert_eq!(receiver.try_recv(), Err(TryRecvError::Empty));
    request.decision = ChatPermissionDecision::Deny;
    assert!(
        store
            .decide_chat_permission(request.clone())
            .unwrap()
            .pending_permission
            .is_none()
    );
    assert_eq!(receiver.try_recv(), Ok(ChatPermissionDecision::Deny));
    assert_eq!(receiver.try_recv(), Err(TryRecvError::Disconnected));
    assert!(store.decide_chat_permission(request).is_err());
}

#[test]
fn chat_permission_publish_exposes_metadata_and_opaque_uuid() {
    let store = JobStore::default();
    insert(&store, "chat", true);
    let (status, receiver) = publish(&store);
    assert_eq!(status.state, GenerationJobState::Running);
    let pending = status.pending_permission.as_ref().unwrap();
    assert!(uuid::Uuid::parse_str(&pending.request_id).is_ok());
    assert_eq!(pending.provider, details().provider);
    assert!(pending.can_approve);
    assert_eq!(pending.title, details().title);
    assert_eq!(pending.tool_name, details().tool_name);
    assert_eq!(pending.server_name, details().server_name);
    assert_eq!(pending.input_json, details().input_json);
    assert_eq!(store.status("job").unwrap(), status);
    assert_eq!(store.active_jobs().unwrap(), vec![status.clone()]);
    assert_eq!(receiver.try_recv(), Err(TryRecvError::Empty));
    let json = serde_json::to_value(status).unwrap();
    assert_eq!(json["pendingPermission"]["toolName"], "read_file");
    assert!(json["pendingPermission"]["requestId"].is_string());
    assert!(json["pendingPermission"].get("canApprove").is_none());
    assert!(
        serde_json::to_value(details())
            .unwrap()
            .get("canApprove")
            .is_none()
    );
    let legacy: super::ChatPermissionRequest =
        serde_json::from_value(json["pendingPermission"].clone()).unwrap();
    assert!(legacy.can_approve);
}

#[test]
fn chat_permission_absent_payload_and_decision_wire_contract() {
    let store = JobStore::default();
    insert(&store, "chat", false);
    let json = serde_json::to_value(store.status("job").unwrap()).unwrap();
    assert!(json.get("pendingPermission").is_none());
    assert_eq!(
        serde_json::to_value(ChatPermissionDecision::Approve).unwrap(),
        "approve"
    );
    assert_eq!(
        serde_json::to_value(ChatPermissionDecision::Deny).unwrap(),
        "deny"
    );
    let request: ChatPermissionDecisionRequest = serde_json::from_value(serde_json::json!({
        "jobId": "job", "sessionId": "session", "requestId": "token",
        "provider": "claude_code", "decision": "deny"
    }))
    .unwrap();
    assert_eq!(request.decision, ChatPermissionDecision::Deny);
    assert_eq!(request.session_id, "session");
}

#[test]
fn chat_permission_approve_and_deny_delivered_once_with_unique_tokens() {
    let store = JobStore::default();
    insert(&store, "chat", true);
    let (first, receiver) = publish(&store);
    let request = decision(&first);
    let decided = store
        .decide_chat_permission(request.clone())
        .expect("approve");
    assert!(decided.pending_permission.is_none());
    assert_eq!(receiver.try_recv(), Ok(ChatPermissionDecision::Approve));
    assert_eq!(receiver.try_recv(), Err(TryRecvError::Disconnected));
    assert!(store.decide_chat_permission(request.clone()).is_err());
    let (second, receiver) = publish(&store);
    let mut deny = decision(&second);
    assert_ne!(request.request_id, deny.request_id);
    assert!(store.decide_chat_permission(request).is_err());
    assert_eq!(store.status("job").unwrap(), second);
    deny.decision = ChatPermissionDecision::Deny;
    store.decide_chat_permission(deny).expect("deny");
    assert_eq!(receiver.try_recv(), Ok(ChatPermissionDecision::Deny));
    assert_eq!(receiver.try_recv(), Err(TryRecvError::Disconnected));
}

#[test]
fn chat_permission_forged_identity_does_not_consume_pending_request() {
    let store = JobStore::default();
    insert(&store, "chat", true);
    let (status, receiver) = publish(&store);
    let legitimate = decision(&status);
    for field in ["job", "session", "token", "batch", "provider"] {
        let mut forged = legitimate.clone();
        match field {
            "job" => forged.job_id = "other-job".into(),
            "session" => forged.session_id = "other-session".into(),
            "token" => forged.request_id = uuid::Uuid::new_v4().to_string(),
            _ => forged.provider = AiProvider::CodexCli,
        }
        assert!(store.decide_chat_permission(forged).is_err(), "{field}");
        assert_eq!(store.status("job").unwrap(), status);
        assert_eq!(receiver.try_recv(), Err(TryRecvError::Empty));
    }
    assert!(store.publish_chat_permission("job", details()).is_err());
    assert_eq!(store.status("job").unwrap(), status);
    store.decide_chat_permission(legitimate).unwrap();
    assert_eq!(receiver.try_recv(), Ok(ChatPermissionDecision::Approve));
}

#[test]
fn chat_permission_rejects_nonchat_starting_and_missing_jobs() {
    for (action, running) in [("chat", false), ("testware", true), ("summary", true)] {
        let store = JobStore::default();
        insert(&store, action, running);
        let before = store.status("job").unwrap();
        assert!(store.publish_chat_permission("job", details()).is_err());
        assert_eq!(store.status("job").unwrap(), before);
    }
    assert!(
        JobStore::default()
            .publish_chat_permission("missing", details())
            .is_err()
    );
}

#[test]
fn chat_permission_invalid_metadata_rejected_without_poisoning_next_request() {
    for field in [
        "empty-title",
        "blank-title",
        "title",
        "tool",
        "server",
        "input",
    ] {
        let store = JobStore::default();
        insert(&store, "chat", true);
        let mut invalid = details();
        let oversized = "x".repeat(1_000_000);
        match field {
            "empty-title" => invalid.title.clear(),
            "blank-title" => invalid.title = " \n\t".into(),
            "title" => invalid.title = oversized,
            "tool" => invalid.tool_name = Some(oversized),
            "server" => invalid.server_name = Some(oversized),
            _ => invalid.input_json = Some(format!("\"{oversized}\"")),
        }
        assert!(
            store.publish_chat_permission("job", invalid).is_err(),
            "{field}"
        );
        assert!(store.status("job").unwrap().pending_permission.is_none());
        let (_, receiver) = publish(&store);
        assert_eq!(receiver.try_recv(), Err(TryRecvError::Empty));
    }
}

#[test]
fn chat_permission_cancel_and_terminal_paths_disconnect_pending_receiver() {
    for ending in ["cancel", "complete", "fail", "delete"] {
        let store = JobStore::default();
        insert(&store, "chat", true);
        let (status, receiver) = publish(&store);
        match ending {
            "cancel" => {
                store.cancel("job").unwrap();
                assert_cleared(&store, &receiver);
                store.mark_cancelled("job").unwrap();
            }
            "complete" => {
                store.complete("job").unwrap();
            }
            "fail" => {
                store.fail("job", "provider failed").unwrap();
            }
            _ => {
                let deletion = store.begin_session_deletion("session").unwrap();
                deletion.cancel_jobs().unwrap();
            }
        }
        assert_cleared(&store, &receiver);
        assert!(store.decide_chat_permission(decision(&status)).is_err());
        assert!(store.publish_chat_permission("job", details()).is_err());
    }
}

#[test]
fn chat_permission_direct_control_cancel_rejects_publish_and_decision() {
    let store = JobStore::default();
    let control = insert(&store, "chat", true);
    let (status, receiver) = publish(&store);
    control.request_cancel().unwrap();
    assert!(store.decide_chat_permission(decision(&status)).is_err());
    assert_cleared(&store, &receiver);
    assert!(store.publish_chat_permission("job", details()).is_err());

    let store = JobStore::default();
    let control = insert(&store, "chat", true);
    control.request_cancel().unwrap();
    assert!(store.publish_chat_permission("job", details()).is_err());
}

#[test]
fn chat_permission_public_cancel_races_decision_without_leaking_pending() {
    let store = Arc::new(JobStore::default());
    insert(&store, "chat", true);
    let (status, receiver) = publish(&store);
    let request = decision(&status);
    let barrier = Arc::new(Barrier::new(2));
    let cancelling = {
        let store = Arc::clone(&store);
        let barrier = Arc::clone(&barrier);
        thread::spawn(move || {
            barrier.wait();
            store.cancel("job").expect("public cancel accepted")
        })
    };
    barrier.wait();
    let result = store.decide_chat_permission(request);
    assert_eq!(
        cancelling.join().unwrap().state,
        GenerationJobState::Cancelling
    );
    if result.is_ok() {
        assert_eq!(receiver.try_recv(), Ok(ChatPermissionDecision::Approve));
    }
    assert_cleared(&store, &receiver);
}

#[test]
fn log_and_provider_permissions_share_the_visible_slot_without_sharing_approval() {
    let store = JobStore::default();
    insert(&store, "chat", true);
    let (native, native_reply) = publish(&store);
    let mut log = details();
    log.input_json = None;
    log.log_query = Some(crate::jobs::ChatLogQueryApproval {
        target: qa_scribe_core::domain::ApplicationLogSource {
            label: "Acceptance".into(),
            resource_id: "/application".into(),
        },
        kql: "print hello".into(),
        start: "2026-11-24T10:00:00Z".into(),
        end: "2026-11-24T10:15:00Z".into(),
    });
    assert!(
        store
            .try_publish_chat_permission("job", log.clone())
            .unwrap()
            .is_none()
    );
    store.decide_chat_permission(decision(&native)).unwrap();
    assert_eq!(
        native_reply.try_recv().unwrap(),
        ChatPermissionDecision::Approve
    );
    let (approval, log_reply) = store
        .try_publish_chat_permission("job", log)
        .unwrap()
        .unwrap();
    assert!(
        store
            .try_publish_chat_permission("job", details())
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .show_queued_chat_permissions("job", [details()].into_iter())
            .unwrap()
            .is_none()
    );
    let mut batch = decision(&approval);
    batch.decision = ChatPermissionDecision::ApproveResponse;
    assert!(store.decide_chat_permission(batch).is_err());
    assert!(store.decide_chat_permission(decision(&native)).is_err());
    assert_eq!(log_reply.try_recv(), Err(TryRecvError::Empty));
    store.decide_chat_permission(decision(&approval)).unwrap();
    assert_eq!(
        log_reply.try_recv().unwrap(),
        ChatPermissionDecision::Approve
    );
    assert!(
        store
            .try_publish_chat_permission("job", details())
            .unwrap()
            .is_some()
    );
}
