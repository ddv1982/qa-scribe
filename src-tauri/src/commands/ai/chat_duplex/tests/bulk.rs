#[test]
fn response_grant_handles_queued_and_sequential_reads_but_stops_for_writes() {
    use qa_scribe_core::domain::GenerationReadSource::{Confluence, Jira};
    for provider in [
        AiProvider::ClaudeCode,
        AiProvider::CodexCli,
        AiProvider::CopilotCli,
    ] {
        let fixture = Fixture::new(provider);
        fixture
            .jobs
            .enable_chat_reads("job", vec![Jira, Confluence])
            .unwrap();
        let mut decided = 0;
        let mut approved = 0;
        let result = fixture
            .run(
                "bulk",
                "string",
                |_| {},
                |status| {
                    if let Some(grant) = status.automatic_approvals {
                        approved = grant.count;
                    }
                    let Some(pending) = status.pending_permission else {
                        return;
                    };
                    if decided == 0 && status.queued_permissions.len() != 2 {
                        return;
                    }
                    let choice = if provider == AiProvider::CopilotCli {
                        assert!(pending.eligible_read.is_none());
                        if decided == 2 {
                            ChatPermissionDecision::Deny
                        } else {
                            ChatPermissionDecision::Approve
                        }
                    } else if decided == 0 {
                        ChatPermissionDecision::ApproveResponse
                    } else {
                        assert!(pending.eligible_read.is_none());
                        ChatPermissionDecision::Deny
                    };
                    fixture
                        .jobs
                        .decide_chat_permission(ChatPermissionDecisionRequest {
                            job_id: status.job_id,
                            session_id: status.session_id,
                            request_id: pending.request_id,
                            provider,
                            decision: choice,
                        })
                        .unwrap();
                    decided += 1;
                },
            )
            .unwrap();
        assert!(
            result.success(),
            "{provider:?}: {}",
            result.failure_message()
        );
        if provider == AiProvider::CopilotCli {
            assert_eq!((decided, approved), (13, 0));
        } else {
            assert_eq!((decided, approved), (2, 12));
        }
        assert_eq!(
            fs::read_to_string(fixture.dir.join("tool-marker"))
                .unwrap()
                .lines()
                .count(),
            12
        );
    }
}
