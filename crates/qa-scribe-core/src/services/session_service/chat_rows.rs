use super::{new_id, now, require_row_in_session, require_session};
use crate::{QaScribeError, Result, domain::*, error::validation};
use rusqlite::{Connection, OptionalExtension, params};

pub(super) fn create(connection: &Connection, session_id: &str) -> Result<ChatState> {
    let id = new_id();
    connection.execute(
        "INSERT INTO chat_drafts (id, session_id, created_at) VALUES (?1, ?2, ?3)",
        params![id, session_id, now()],
    )?;
    touch_activity(connection, &id)?;
    read(connection, &id)
}

pub(super) fn read(connection: &Connection, id: &str) -> Result<ChatState> {
    let (
        session_id,
        revision,
        composer,
        mode,
        submitted_note_id,
        submitted_at,
        kind,
        owner_record_id,
        archived,
        intent,
        last_active_order,
        last_active_at,
    ) = connection
        .query_row(
            "SELECT session_id, revision, composer, mode, submitted_note_id, submitted_at,
                    owner_kind, owner_record_id, archived, composer_intent, last_active_order, last_active_at
             FROM chat_drafts WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i32>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, bool>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, i64>(10)?,
                    r.get::<_, String>(11)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| QaScribeError::NotFound(id.into()))?;
    let mut responses = super::chat_responses::read_for_draft(connection, id)?;
    let mut answers = super::chat_responses::answers_for_draft(connection, id)?;
    let mut message_images = super::chat_images::read_messages_for_draft(connection, id)?;
    let mut contexts = super::chat_context::read_for_draft(connection, id)?;
    let mut statement = connection.prepare(
        "SELECT id, turn_id, role, text, status, error_message, created_at, ai_run_id FROM chat_messages WHERE draft_id = ?1 ORDER BY sequence",
    )?;
    let rows = statement.query_map([id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, Option<String>>(7)?,
        ))
    })?;
    let mut messages = Vec::new();
    for row in rows {
        let (msg_id, turn_id, role, text, status, error_message, created_at, ai_run_id) = row?;
        messages.push(ChatMessage {
            response: responses.remove(&msg_id),
            answer: answers.remove(&msg_id),
            images: message_images.remove(&msg_id).unwrap_or_default(),
            context: contexts.remove(&msg_id).unwrap_or(ChatTarget::Session),
            id: msg_id,
            turn_id,
            role: ChatRole::from_stored(&role)?,
            text,
            status: ChatTurnStatus::from_stored(&status)?,
            error_message,
            created_at,
            ai_run_id,
        });
    }
    let submission = match (submitted_note_id, submitted_at) {
        (Some(note_id), Some(submitted_at)) => Some(ChatSubmissionReceipt {
            draft_id: id.into(),
            note_id,
            submitted_at,
        }),
        (None, None) => None,
        _ => return Err(validation("Invalid stored chat receipt")),
    };
    let mut statement = connection.prepare(&format!(
        "SELECT {} FROM ai_runs WHERE id IN (SELECT ai_run_id FROM chat_messages WHERE draft_id = ?1 AND ai_run_id IS NOT NULL) ORDER BY created_at, id",
        super::super::session_rows::AI_RUN_COLUMNS,
    ))?;
    let ai_runs = statement
        .query_map([id], super::super::session_rows::map_ai_run)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let pending_response = messages
        .iter()
        .find(|m| m.role == ChatRole::User && m.status != ChatTurnStatus::Completed)
        .map(|message| super::chat_responses::contract(connection, &message.id))
        .transpose()?
        .flatten()
        .map(|c| c.purpose());
    Ok(ChatState {
        owner: ConversationOwner::from_stored(session_id.clone(), &kind, owner_record_id)?,
        archived,
        composer_intent: ChatComposerIntent::from_stored(&intent)?,
        last_active_order,
        last_active_at,
        pending_response,
        proposals: super::chat_refinements::read(connection, id)?,
        test_run_suggestions: if kind == "test_run" {
            super::test_run_suggestions::read(connection, id)?
        } else {
            vec![]
        },
        application_log_captures: if kind == "test_run" {
            super::chat_log_evidence::activity(connection, id)?
        } else {
            vec![]
        },
        session_id,
        draft_id: id.into(),
        revision,
        composer,
        composer_images: super::chat_images::read(connection, id, true)?,
        mode: ChatMode::from_stored(&mode)?,
        messages,
        ai_runs,
        submission,
    })
}

pub(super) fn require_owned(connection: &Connection, reference: &ChatRef) -> Result<()> {
    require_session(connection, &reference.session_id)?;
    require_row_in_session(
        connection,
        "chat_drafts",
        &reference.draft_id,
        &reference.session_id,
        "Chat draft must belong to the Session",
    )?;
    Ok(())
}

pub(super) fn owned(connection: &Connection, scope: &ChatRevision) -> Result<ChatState> {
    owned_id(
        connection,
        &ChatRef {
            session_id: scope.session_id.clone(),
            draft_id: scope.draft_id.clone(),
        },
    )
}

pub(super) fn owned_id(connection: &Connection, reference: &ChatRef) -> Result<ChatState> {
    require_owned(connection, reference)?;
    read(connection, &reference.draft_id)
}

pub(super) fn touch_activity(connection: &Connection, id: &str) -> Result<()> {
    connection.execute("UPDATE chat_drafts SET last_active_at=?1, last_active_order=(SELECT COALESCE(MAX(last_active_order),0)+1 FROM chat_drafts WHERE session_id=(SELECT session_id FROM chat_drafts WHERE id=?2)) WHERE id=?2", params![now(), id])?;
    Ok(())
}

pub(super) fn notes(chat: &ChatState) -> Result<()> {
    if !matches!(chat.owner, ConversationOwner::Notes { .. }) {
        return Err(validation(
            "Only Notes conversations support Note submission or restart",
        ));
    }
    Ok(())
}

pub(super) fn checked(connection: &Connection, scope: &ChatRevision) -> Result<ChatState> {
    let chat = owned(connection, scope)?;
    if chat.revision != scope.expected_revision {
        return Err(validation(
            "Chat changed. Reload the conversation before retrying.",
        ));
    }
    if chat.archived {
        return Err(validation("Chat draft is no longer active"));
    }
    Ok(chat)
}

pub(super) fn editable(chat: &ChatState) -> Result<()> {
    if chat.submission.is_some() {
        return Err(validation(
            "Chat has already been submitted. Start a new conversation.",
        ));
    }
    Ok(())
}

pub(super) fn idle(chat: &ChatState) -> Result<()> {
    if chat
        .messages
        .iter()
        .any(|m| m.status == ChatTurnStatus::Running)
    {
        return Err(validation("Chat turn is still running"));
    }
    Ok(())
}

pub(super) fn active_turn(chat: &ChatState, turn_id: &str) -> Result<()> {
    editable(chat)?;
    if !chat.messages.iter().any(|m| {
        m.turn_id == turn_id && m.role == ChatRole::User && m.status == ChatTurnStatus::Running
    }) {
        return Err(validation("Chat turn is no longer running"));
    }
    Ok(())
}

pub(super) fn text(label: &str, text: &str, blank_allowed: bool) -> Result<()> {
    if !blank_allowed && text.trim().is_empty() {
        return Err(validation(format!("{label} is required")));
    }
    if text.chars().count() > TEXT_BODY_MAX_LENGTH {
        return Err(validation(format!("{label} is too long")));
    }
    Ok(())
}

/// Durable limits include failed turns, not just the completed replay projection.
pub(super) fn append_capacity(
    chat: &ChatState,
    text: &str,
    reserved_messages: usize,
) -> Result<()> {
    use crate::chat::{MAX_CHAT_MESSAGE_BYTES, MAX_CHAT_MESSAGES, MAX_CHAT_TRANSCRIPT_BYTES};
    if text.len() > MAX_CHAT_MESSAGE_BYTES {
        return Err(validation(format!(
            "Chat message exceeds {MAX_CHAT_MESSAGE_BYTES} bytes"
        )));
    }
    if chat.messages.len().saturating_add(reserved_messages) > MAX_CHAT_MESSAGES {
        return Err(validation(
            "Chat has reached its message limit. Start a new conversation.",
        ));
    }
    let total: usize = chat
        .messages
        .iter()
        .map(|message| super::chat_questions::readable_message(message).len())
        .sum();
    if total.saturating_add(text.len()) > MAX_CHAT_TRANSCRIPT_BYTES {
        return Err(validation(
            "Chat has reached its text limit. Start a new conversation.",
        ));
    }
    Ok(())
}

pub(super) fn bump(connection: &Connection, id: &str) -> Result<()> {
    connection.execute(
        "UPDATE chat_drafts SET revision = revision + 1 WHERE id = ?1",
        [id],
    )?;
    Ok(())
}

pub(super) fn append(
    connection: &Connection,
    draft: &str,
    turn: &str,
    role: ChatRole,
    text: &str,
    status: ChatTurnStatus,
) -> Result<()> {
    connection.execute(
        "INSERT INTO chat_messages (id, draft_id, turn_id, sequence, role, text, status, created_at)
         VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(sequence) + 1, 0) FROM chat_messages WHERE draft_id = ?2), ?4, ?5, ?6, ?7)",
        params![new_id(), draft, turn, role.as_str(), text, status.as_str(), now()],
    )?;
    Ok(())
}
