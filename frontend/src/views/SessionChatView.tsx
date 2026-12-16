import { replyPreview } from '../chatPreview'
import { jiraIntent, type JiraIntent } from '../jira/requirements'
import { ChatLogActivity } from './ChatLogActivity'
import { ActionButton } from '../components/ActionButton'
import { primaryShortcutLabel } from '../app/platformShortcuts'
import { Paperclip } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { occupiedChoiceReason } from '../app/sessionChat.questions'
import type { ChatContextPresentation } from '../app/sessionChat.context'
import type { ChatComposerIntent, ChatSendIntent, ConversationOwner } from '../bindings'
import { ChatMessageList } from './ChatMessageList'
import { ChatImages, ChatImageFailures } from './ChatImages'
import type { ChatImageFailure } from '../app/sessionChat.types'
import { imageFileFromClipboardData, shouldReadNativeClipboardImage } from '../app/attachmentActions'
import { ChatHandoff } from './ChatHandoff'
import { chatIsBusy, type ChatHandoffPresentation } from '../app/sessionChat.presentation'
import '../styles/chat-permissions.css'
import type { AiProvider, ChatImage, ChatPermissionDecision, ChatState, GenerationJobStatus } from '../bindings'
import { MarkdownContent } from '../content/MarkdownContent'
import { useChatTranscriptScroll } from './useChatTranscriptScroll'

export type SharedChatViewProps = {
  onJira?: (intent: JiraIntent) => void
  responseStarting?: ChatSendIntent | ChatComposerIntent
  activeTarget?: ChatContextPresentation
  onSuggestEdit?: (assistantMessageId: string | null) => Promise<void>
  onAnswerQuestion?: (assistantMessageId: string, text: string) => Promise<void>
  onPrepareAction?: (assistantMessageId: string) => Promise<void>
  shownTestRun?: import('../app/conversationPresentation').ShownTestRun | null
  proposalControls?: import('../app/sessionChat.proposals').ProposalControls
  hidden?: boolean
  chat: ChatState | null
  composer: string
  composerImages?: ChatImage[]
  imageFailures?: ChatImageFailure[]
  inputRecoveryPending?: boolean
  job: GenerationJobStatus | null
  loading: boolean
  saving: boolean
  dirty?: boolean
  working: boolean
  permissionWorking?: boolean
  permissionRecoveryPending?: boolean
  error: string | null
  providerLabel: string
  modelLabel: string
  modelSelectionControl?: ReactNode
  modelSelectionPending?: boolean
  providerAvailable: boolean
  providerReason: string
  onSetComposer: (text: string) => void
  onAttachImages?: (files: File[]) => Promise<void>
  onPasteNativeImage?: () => Promise<void>
  onRemoveImage?: (attachmentId: string) => void
  onRetryImage?: (id: string) => Promise<void>
  onDismissImageFailure?: (id: string) => Promise<void>
  onSend: () => Promise<void>
  onRetry: () => Promise<void>
  onCancel: () => Promise<void>
  onConfigureAi: () => void
  onOpenOptions?: () => void
  onDecidePermission?: (requestId: string, decision: ChatPermissionDecision) => Promise<void>
  onRecheck?: () => Promise<void>
}

export type NotesPresentation = { kind: 'notes'; legacySource?: import('../app/conversationPresentation').SourcePresentation; handoff: ChatHandoffPresentation; onOpenNote: () => void;
  onSubmit: () => Promise<void>; onRestart: () => Promise<void>; captureRestart?: () => (() => Promise<void>) | null; recoveryPending?: boolean }
export type RecordPresentation = { kind: 'record'; owner: Exclude<ConversationOwner, { kind: 'notes' }>;
  source: import('../app/conversationPresentation').SourcePresentation; composerIntent: ChatComposerIntent }
export type SessionChatViewProps = SharedChatViewProps & (NotesPresentation | RecordPresentation)

const messageLimit = 16 * 1024
const transcriptLimit = 128 * 1024
const maxMessages = 128
const permissionPreviewLimit = 4096
const permissionProviderLabels: Record<AiProvider, string> = {
  claude_code: 'Claude Code',
  codex_cli: 'Codex',
  copilot_cli: 'GitHub Copilot',
}
const utf8Encoder = new TextEncoder()
const byteLength = (text: string) => utf8Encoder.encode(text).length

export function SessionChatView(props: SessionChatViewProps) {
  const {
    chat, composer, job, loading, saving, working, error, dirty = false,
    permissionWorking = false, permissionRecoveryPending = false,
    providerAvailable, providerReason, modelSelectionPending = false,
    onSetComposer, onAttachImages, onPasteNativeImage, onRemoveImage, onSend, onRetry, onCancel, onConfigureAi,
    onDecidePermission, onRecheck,
  } = props
  const notes = props.kind === 'notes' ? props : null
  const record = props.kind === 'record' ? props : null
  const testRun = record?.owner.kind === 'test_run'
  const recoveryPending = notes?.recoveryPending ?? false
  const addedToNote = notes?.handoff.kind === 'added'
  const hydrationPending = Boolean(chat && job?.state === 'completed' && (!job.aiRunId || !chat.messages.some(m => m.role === 'assistant' && m.aiRunId === job.aiRunId)))
  const structuredOutput = Boolean(props.responseStarting || chat?.pendingResponse)
  // Every Notes turn may answer or rewrite the Note, so a Note refinement is announced as an ordinary reply.
  const refinementOutput = props.responseStarting?.kind === 'refine_record'
    || (chat?.pendingResponse?.kind === 'refinement' && chat.pendingResponse.recordKind !== 'note')
  const id = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const composerInput = useRef<HTMLTextAreaElement>(null)
  const composerImages = props.composerImages ?? chat?.composerImages ?? []
  const imageFailures = props.imageFailures ?? []
  const inputRecoveryPending = props.inputRecoveryPending ?? false
  const [expandedPermissionKey, setExpandedPermissionKey] = useState<string | null>(null)
  const attentionRef = useRef<HTMLElement>(null)
  const permissionContextRef = useRef<HTMLDivElement>(null)
  const permissionHeadingRef = useRef<HTMLHeadingElement>(null)
  const chatMessages = chat?.messages
  const messages = chatMessages ?? []
  const latest = messages.at(-1)
  const submitted = Boolean(chat?.submission || chat?.archived)
  const recovering = recoveryPending
  const activeJob = job?.state === 'starting' || job?.state === 'running' || job?.state === 'cancelling'
  const running = messages.some((message) => message.status === 'running')
  const busy = chatIsBusy(props)
  const recheckDisabled = loading || saving || permissionWorking || recoveryPending
    || job?.state === 'cancelling' || (working && !activeJob)
  const pendingPermission = chat && job?.sessionId === chat.sessionId
    && job.action === 'chat' && job.state === 'running' ? job.pendingPermission : null
  const permissionDisabled = permissionWorking || !onDecidePermission
  const approvalUnavailable = pendingPermission?.canApprove === false
  const logQuery = pendingPermission?.logQuery
  const permissionKey = pendingPermission && job
    ? JSON.stringify([job.sessionId, job.jobId, pendingPermission.requestId]) : null
  const permissionExpanded = permissionKey !== null && expandedPermissionKey === permissionKey
  const permissionInput = pendingPermission?.inputJson
  const queuedPermissions = !approvalUnavailable && permissionInput != null ? job?.queuedPermissions ?? [] : []
  const grant = chat && job?.sessionId === chat.sessionId && job.action === 'chat' && job.state === 'running'
    ? job.automaticApprovals : null
  const canApproveResponse = pendingPermission?.eligibleRead && !logQuery && !approvalUnavailable && !grant
  const permissionPreview = permissionExpanded ? permissionInput : permissionInput?.slice(0, permissionPreviewLimit)
  const permissionTruncated = !permissionExpanded && Boolean(permissionInput && permissionInput.length > permissionPreviewLimit)
  const permissionAttention = Boolean(pendingPermission || permissionRecoveryPending)
  const preview = structuredOutput && activeJob && !refinementOutput ? replyPreview(job?.partialText ?? '') : ''
  const { viewportRef, transcriptRef } = useChatTranscriptScroll({ conversationId: chat?.draftId ?? null,
    userTurnId: latest?.role === 'user' ? latest.turnId : null, messageId: latest?.id ?? null,
    partialText: structuredOutput ? preview || null : job?.partialText ?? null, activeOutput: activeJob || running || hydrationPending,
    paused: Boolean(props.hidden) || permissionAttention || inputRecoveryPending })
  useLayoutEffect(() => {
    const node = composerInput.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(160, Math.max(64, node.scrollHeight))}px`
  }, [composer, props.hidden])

  const needsProviderRecovery = inputRecoveryPending || permissionRecoveryPending || !providerAvailable || Boolean(error || job?.errorMessage)
  const locked = !chat || busy || submitted || recovering
  const attachmentsLocked = locked || inputRecoveryPending || composerImages.length >= 4 || !onAttachImages
  const unresolved = messages.filter((message) => message.status !== 'completed')
  const retryable = latest?.role === 'user'
    && ['failed', 'cancelled', 'interrupted'].includes(latest.status)
    && unresolved.length === 1
  const mixedHistory = unresolved.length > 0 && !retryable && !running && !activeJob
  const composerBytes = byteLength(composer)
  const transcriptBytes = useMemo(
    () => (chatMessages ?? []).reduce((total, message) => total + byteLength(message.text), 0),
    [chatMessages],
  )
  const atLimit = messages.length + 2 > maxMessages || transcriptBytes + composerBytes > transcriptLimit
  const responseLabel = job?.state === 'completed' ? 'Final response pending save' : 'Partial response'
  const activeSource = record?.source ?? notes?.legacySource
  const sourceReason = activeSource && activeSource.kind !== 'available' ? activeSource.kind === 'loading' ? 'Loading source…' : activeSource.kind === 'error' ? 'Reload the source before sending a new message.' : 'The source is unavailable. Saved messages and snapshot Retry remain available.' : ''
  const restartInstruction = record && !testRun
    ? 'Close and reopen Ask AI to start a new conversation.'
    : 'Start a new conversation to continue.'
  const sendReason = sourceReason || (modelSelectionPending ? 'Wait for the model preference to finish saving.' : !chat ? 'Conversation is not ready.'
    : loading ? 'Loading conversation…'
    : saving ? 'Saving conversation…'
    : busy ? 'Wait for the current operation to finish.'
    : recovering ? 'Recover the Session Note before starting a new conversation.'
    : submitted ? 'Start a new conversation to send another message.'
    : inputRecoveryPending ? 'Recheck status to recover the previous send before continuing.'
    : mixedHistory ? `An earlier turn is unresolved. ${restartInstruction}`
    : retryable ? 'Retry the previous response before sending another message.'
    : !providerAvailable ? providerReason || 'Configure an available AI provider to send.'
    : imageFailures.length ? 'Retry or remove failed images before sending.'
    : composerBytes > messageLimit ? 'Message exceeds the 16 KiB limit. Shorten it before sending.'
    : atLimit ? (record && !testRun ? 'Conversation limit reached. Close and reopen Ask AI to start a new conversation.' : 'Conversation limit reached. Submit completed messages or start a new conversation.')
    : !composer.trim() && !composerImages.length ? 'Write a message or attach an image to send.' : '')
  const story = props.onJira && !mixedHistory && !composerImages.length && !imageFailures.length && !locked && !retryable && !inputRecoveryPending ? jiraIntent(composer) : null
  const send = () => {
    if (story) props.onJira?.(story)
    else if (!sendReason) void onSend()
  }
  const retryReason = modelSelectionPending ? 'Wait for the model preference to finish saving.' : locked ? 'Wait until the conversation is ready.'
    : !providerAvailable ? providerReason || 'Configure an available AI provider to retry.'
    : inputRecoveryPending ? 'Recheck status to recover the previous send before continuing.'
    : imageFailures.length ? 'Retry or remove failed images before retrying the response.'
    : composerImages.length ? 'Clear the unsent message and images before retrying. Your content is kept until you clear it.'
    : composer !== '' ? 'Clear the unsent message before retrying. Your text is kept until you clear it.' : ''
  const status = loading ? 'Loading conversation…' : saving ? 'Saving conversation…'
    : recovering ? 'Session Note recovery required'
    : inputRecoveryPending ? 'Response status recovery required'
    : permissionRecoveryPending ? 'Permission status recovery required'
    : dirty && error ? 'Save failed' : dirty ? 'Unsaved changes'
    : job?.state === 'cancelling' ? 'Cancelling response…'
    : pendingPermission ? 'Waiting for tool permission'
    : activeJob ? job?.progressMessage || 'Waiting for a response…'
    : working || running ? 'Working…' : !chat ? 'Conversation unavailable' : 'Conversation saved'

  function revealPermission() {
    const panel = attentionRef.current
    if (!panel) return
    const bounds = panel.getBoundingClientRect()
    let top = 0
    let bottom = window.innerHeight
    for (let parent = panel.parentElement; parent; parent = parent.parentElement) {
      if (!/(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowY)) continue
      const rect = parent.getBoundingClientRect()
      top = Math.max(top, rect.top + parent.clientTop)
      bottom = Math.min(bottom, rect.top + parent.clientTop + parent.clientHeight)
    }
    if (bounds.top < top || bounds.bottom > bottom) panel.scrollIntoView({ block: 'start', inline: 'nearest' })
  }

  useLayoutEffect(() => {
    if (permissionContextRef.current) permissionContextRef.current.scrollTop = 0
    if (!props.hidden) revealPermission()
  }, [permissionKey, permissionRecoveryPending, props.hidden])

  const permissionPanel = permissionAttention ? (
        <section ref={attentionRef} className="chat-permission" aria-label={pendingPermission ? 'Tool permission' : 'Permission status recovery'} aria-describedby={pendingPermission ? `${id}-permission-scope` : undefined}>
          <header className="chat-permission-identity" data-read={pendingPermission?.eligibleRead || undefined}>
            <h3 ref={permissionHeadingRef} tabIndex={-1}>{permissionRecoveryPending ? 'Permission status recovery' : 'Tool permission'}</h3>
            {pendingPermission ? <p className="chat-help" aria-live="polite">{permissionProviderLabels[pendingPermission.provider]}{pendingPermission.eligibleRead
              ? ' · ' + pendingPermission.eligibleRead
              : ' is waiting for your decision.' + (pendingPermission.toolName ? ' · ' + pendingPermission.toolName : '')}</p> : null}
          </header>
          <div ref={permissionContextRef} className="chat-permission-context" role="region" aria-label="Permission context" tabIndex={0}>
            {error || job?.errorMessage ? <p className="chat-error" role="alert">{error || job?.errorMessage}</p> : null}
            {needsProviderRecovery ? (
              <div className="chat-provider-recovery">
                <p className="chat-help">
                  {permissionRecoveryPending
                    ? 'The permission decision could not be confirmed. Recheck status to recover its current state without repeating the decision.'
                    : 'Configure AI to review provider setup or sign-in. Rechecking status does not send a message or retry a response.'}
                </p>
              </div>
            ) : null}
            {pendingPermission ? <>
              {logQuery ? <div className="chat-permission-details chat-log-query-approval">
                <h3>Query application logs</h3>
                <p className="chat-help">Azure uses your signed-in account’s permissions. KQL and saved functions can read beyond the primary target.</p>
                <p className="chat-help">Shares up to 100 rows or 32 KiB and a query-bearing Azure Portal link with {permissionProviderLabels[pendingPermission.provider]}. That provider can reuse the capture in this conversation while enabled.</p>
                <dl>
                  <dt>Primary target</dt><dd>{logQuery.target.label}<br /><bdi>{logQuery.target.resourceId}</bdi></dd>
                  <dt>Start (UTC)</dt><dd><time>{logQuery.start}</time></dd>
                  <dt>End (UTC)</dt><dd><time>{logQuery.end}</time></dd>
                </dl>
                <p className="chat-help">Full KQL</p>
                <pre className="chat-message-text chat-permission-input" tabIndex={0} aria-label="Full KQL" dir="ltr">{logQuery.kql}</pre>
              </div> : <div className="chat-permission-details">
                {pendingPermission.eligibleRead ? null : <>
                <p className="chat-help">{pendingPermission.toolName == null ? 'Provider description' : 'Request'}</p>
                <p className="chat-message-text">{pendingPermission.title}</p>
                {pendingPermission.serverName != null ? <>
                  <p className="chat-help">Server</p>
                  <p className="chat-message-text">{pendingPermission.serverName}</p>
                </> : null}
                {pendingPermission.toolName != null ? <>
                  <p className="chat-help">Tool</p>
                  <p className="chat-message-text">{pendingPermission.toolName}</p>
                </> : <p className="chat-help">The provider did not supply a named tool identity.</p>}
                </>}
                {permissionInput != null ? <>
                  <p className="chat-help">{permissionExpanded ? 'Complete arguments' : 'Arguments preview'}</p>
                  <p id={`${id}-permission-input`} className="chat-message-text chat-permission-input" tabIndex={0} aria-label={permissionExpanded ? 'Complete arguments' : 'Arguments preview'}>{permissionPreview}</p>
                  {permissionTruncated ? <>
                    <p className="chat-help">Arguments preview truncated to the first {permissionPreviewLimit.toLocaleString('en-US')} characters.</p>
                    <ActionButton variant="secondary" type="button" aria-controls={`${id}-permission-input`} onClick={() => setExpandedPermissionKey(permissionKey)}>Show complete arguments</ActionButton>
                  </> : null}
                </> : null}
              </div>}
              {queuedPermissions.length ? <>
                <ul className="chat-queued-permissions" aria-label="Additional permission requests">
                  {queuedPermissions.map(request => <li key={request.requestId}>
                    <p className="chat-message-text">{request.toolName ?? request.title}{request.serverName ? ` · ${request.serverName}` : ''}</p>
                    <p className="chat-message-text chat-permission-input">{request.inputJson}</p>
                  </li>)}
                </ul>
              </> : null}
              <p className="chat-help" id={`${id}-permission-scope`}>{canApproveResponse
                ? 'Approve all covers this and later eligible reads from enabled sources for this response. Other actions still ask.'
                : 'Approval covers this request only.'}</p>
              {approvalUnavailable ? <p className="chat-help" id={`${id}-permission-approval-reason`}>The provider does not offer one-time approval.</p> : null}
              {permissionWorking ? <p className="chat-help">Sending permission decision… You can still cancel the response.</p>
                : !onDecidePermission ? <p className="chat-help">Permission decisions are unavailable. You can cancel the response.</p> : null}
            </> : null}
          </div>
          <footer className="chat-permission-decisions">
            {pendingPermission ? (
              <div className="chat-buttons" key={permissionKey}>
                <ActionButton variant="primary" type="button" disabled={permissionDisabled || approvalUnavailable}
                  aria-describedby={approvalUnavailable ? `${id}-permission-approval-reason` : `${id}-permission-scope`}
                  onClick={() => {
                    if (permissionDisabled || approvalUnavailable) return
                    void onDecidePermission?.(pendingPermission.requestId, 'approve')
                  }}>{logQuery ? 'Approve this query' : canApproveResponse ? 'Approve once' : 'Approve this request'}</ActionButton>
                {canApproveResponse ? <ActionButton variant="secondary" type="button" disabled={permissionDisabled || permissionTruncated}
                  aria-describedby={`${id}-permission-scope`}
                  onClick={() => void onDecidePermission?.(pendingPermission.requestId, 'approveResponse')}>
                  Approve all for this response
                </ActionButton> : null}
                <ActionButton variant="secondary" type="button" disabled={permissionDisabled} onClick={() => { if (!permissionDisabled) void onDecidePermission?.(pendingPermission.requestId, 'deny') }}>Deny</ActionButton>
              </div>
            ) : null}
            <div className="chat-buttons">
              {needsProviderRecovery && onRecheck ? <ActionButton variant="secondary" type="button" disabled={recheckDisabled} onClick={() => { if (!recheckDisabled) void onRecheck() }}>Recheck status</ActionButton> : null}
              {activeJob ? <ActionButton variant="secondary" type="button" disabled={job?.state === 'cancelling'} onClick={() => void onCancel()}>{record ? 'Stop' : 'Cancel response'}</ActionButton> : null}
            </div>
          </footer>
        </section>
      ) : null

  return (
    <section className="session-chat" aria-label={record ? 'Record conversation' : 'Session chat'} data-conversation-id={chat?.draftId}>
        {grant ? <div className="chat-read-approvals">
          <details>
            <summary>Automatic approvals active · {grant.count} approved</summary>
            <small>Recent connector reads for this response</small>
            <ol>{grant.recent.map((tool, i) => <li key={i}>{tool}</li>)}</ol>
          </details>
          <ActionButton type="button" variant="quiet" disabled={permissionDisabled}
            onClick={() => void onDecidePermission?.(grant.grantId, 'stopAutomatic')}>Stop automatic approvals</ActionButton>
        </div> : null}
      {notes ? permissionPanel : null}
      <div ref={viewportRef} className="chat-scroll-region" role="region" aria-label="Conversation and actions" tabIndex={0}>
        {record ? permissionPanel : null}
        {/* One quiet row: conversation state on the left, options on the right (R6). */}
        <div className="chat-toolbar">
        {notes || loading || saving || working || activeJob || inputRecoveryPending || permissionRecoveryPending || error ? <p className={`chat-help chat-status${status === 'Conversation saved' ? ' sr-only' : ''}`} role="status" aria-live="polite">{status}</p> : null}
        </div>
        {needsProviderRecovery && !permissionAttention ? (
          <div className="chat-provider-recovery">
            <p className="chat-help">
              {permissionRecoveryPending
                ? 'The permission decision could not be confirmed. Recheck status to recover its current state without repeating the decision.'
                : 'Configure AI to review provider setup or sign-in. Rechecking status does not send a message or retry a response.'}
            </p>
            <div className="chat-buttons">
              <ActionButton variant="secondary" type="button" onClick={onConfigureAi} disabled={busy}>Configure AI</ActionButton>
              {onRecheck ? <ActionButton variant="secondary" type="button" disabled={recheckDisabled} onClick={() => { if (!recheckDisabled) void onRecheck() }}>Recheck status</ActionButton> : null}
            </div>
          </div>
        ) : null}

        <ChatLogActivity captures={chat?.applicationLogCaptures} />
        <section ref={transcriptRef} className="chat-transcript" aria-label="Conversation transcript" tabIndex={0}>
          {messages.length === 0 ? <div className="chat-empty-state">
            {loading ? <p className="chat-help">Loading saved messages…</p> : record?.owner.kind === 'test_run' ? (
              <p className="chat-help">Describe what happened to get suggested results, or ask about this test run.</p>
            ) : record?.owner.kind === 'record' ? <>
              <h3>Improve this {record.owner.record.kind === 'finding' ? 'finding' : 'test case'}</h3>
              <p className="chat-help">{record.owner.record.kind === 'finding' ? 'Ask for clearer wording, better steps, or missing details.' : 'Ask for clearer steps, better coverage, or expected results.'}</p>
              <p className="chat-help chat-jira-tip">You can also ask to add it to Jira.</p>
            </> : <>
              <h3>Work on this note</h3>
              <p className="chat-help">Ask a question, or ask for clearer wording, structure, or missing test ideas. AI reads your saved note.</p>
            </>}
          </div> : (
            <ChatMessageList reference={chat ? { sessionId: chat.sessionId, draftId: chat.draftId } : undefined} presentation={record ? 'record' : 'notes'} messages={messages} aiRuns={chat?.aiRuns ?? []} proposals={testRun ? undefined : chat?.proposals} proposalControls={submitted || testRun ? undefined : props.proposalControls}
              onSuggestEdit={!testRun && !submitted && !locked && !sourceReason && providerAvailable && !inputRecoveryPending && !modelSelectionPending && !atLimit
                && !composer && !composerImages.length && !imageFailures.length ? props.onSuggestEdit : undefined}
              userContextLabel={testRun ? 'Test run' : undefined}
              testRunSuggestions={testRun ? chat?.testRunSuggestions : undefined} shownTestRun={props.shownTestRun}
              questionControls={submitted || testRun ? undefined : { target: props.activeTarget ?? { kind: 'session' },
                blockedReason: sourceReason || (composer !== '' || composerImages.length || imageFailures.length ? occupiedChoiceReason
                  : busy || inputRecoveryPending || recovering || permissionRecoveryPending || modelSelectionPending || hydrationPending ? 'Wait until the conversation and images are ready. Your input is retained.'
                  : !providerAvailable ? providerReason : ''), onAnswer: props.onAnswerQuestion, onPrepareAction: props.onPrepareAction ? async assistantId => { await props.onPrepareAction?.(assistantId); composerInput.current?.focus({ preventScroll: true }) } : undefined }} />
          )}
          {job && (hydrationPending || (structuredOutput && activeJob) || (job.partialText && job.state !== 'completed')) ? (
            <section className="chat-partial" aria-label={responseLabel}>
              <h3>{structuredOutput && !activeJob && !running && !hydrationPending ? 'Response not completed' : refinementOutput ? 'Preparing suggested changes' : structuredOutput && !preview ? 'Preparing reply' : responseLabel}</h3>
              <p className="chat-help">{structuredOutput && !preview ? 'The completed reply will be available when the response finishes.' : job.state === 'completed' ? 'Waiting for the saved transcript to refresh.' : 'Not a completed transcript message.'}</p>
              {preview ? <p className="chat-preview">{preview}</p> : null}
              {job.partialText && !structuredOutput ? <MarkdownContent text={job.partialText} /> : null}
            </section>
          ) : null}
        </section>

        {notes && !addedToNote && (messages.length > 0 || recovering) ? <ChatHandoff state={notes} onOpenNote={notes.onOpenNote} onSubmit={notes.onSubmit} /> : null}
      </div>
      <div className={`chat-composer${addedToNote ? ' chat-completion' : ''}`}>
        {!permissionAttention && (error || job?.errorMessage) ? <p className="chat-error" role="alert">{error || job?.errorMessage}</p> : null}
        {addedToNote && notes ? <ChatHandoff state={notes} onOpenNote={notes.onOpenNote} onSubmit={notes.onSubmit} /> : <>
        <div className="chat-composer-label">
          <label htmlFor={`${id}-message`}>Message</label>
          {props.onOpenOptions ? (
            <button type="button" className="chat-model-trigger" onClick={props.onOpenOptions}>
              Next turn · {props.providerLabel} · {props.modelLabel}
            </button>
          ) : (
            <span className="chat-help">Next turn · {props.providerLabel} · {props.modelLabel}</span>
          )}
        </div>
        <ChatImages images={composerImages} disabled={locked || inputRecoveryPending} onRemove={onRemoveImage}
          unverifiedIds={imageFailures.flatMap(failure => failure.recovery?.images.map(image => image.attachmentId) ?? [])} />
        <ChatImageFailures failures={imageFailures} images={composerImages} disabled={locked || inputRecoveryPending}
          onRetry={props.onRetryImage} onRemove={props.onDismissImageFailure} onRemoveImage={onRemoveImage} />
        <div className="chat-compose-box">
        <textarea
          ref={composerInput} id={`${id}-message`} rows={3} value={composer} disabled={!chat || loading || submitted || recovering}
          aria-describedby={`${id}-shortcut ${id}-send-reason`}
          onChange={(event) => onSetComposer(event.target.value)}
          onPaste={(event) => {
            if (!onAttachImages || locked || inputRecoveryPending) return
            const file = imageFileFromClipboardData(event.clipboardData)
            if (file) {
              event.preventDefault()
              void onAttachImages([file])
            } else if (onPasteNativeImage && shouldReadNativeClipboardImage(event.clipboardData)) {
              event.preventDefault()
              void onPasteNativeImage()
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (!event.repeat) send()
            }
          }}
          placeholder={testRun ? 'Ask about this test run…' : record ? "Tell AI what you'd like to improve…" : 'Ask about this note or what to improve…'}
        />
        <input ref={fileInput} className="chat-image-input" type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif"
          aria-label="Choose chat images" tabIndex={-1} onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (!attachmentsLocked && files.length) void onAttachImages?.(files)
          }} />
        <div className="chat-compose-actions">
          <span id={`${id}-shortcut`} className="chat-help">{story ? 'Review requirements before importing' : `Paste or attach images · ${primaryShortcutLabel('Enter')} to send`}</span>
          <div className="chat-buttons">
            {permissionAttention ? <ActionButton variant="secondary" type="button" onClick={() => { revealPermission(); permissionHeadingRef.current?.focus({ preventScroll: true }) }}>Review permission</ActionButton> : activeJob ? <ActionButton variant="secondary" type="button" disabled={job?.state === 'cancelling'} onClick={() => void onCancel()}>{record ? 'Stop' : 'Cancel response'}</ActionButton> : null}
            {retryable && !submitted && composer.trim() && !composerImages.length && !locked ? <ActionButton variant="quiet" type="button" onClick={() => onSetComposer('')}>Clear draft</ActionButton> : null}
            {retryable && !submitted ? <ActionButton variant="secondary" type="button" disabled={Boolean(retryReason)} aria-describedby={`${id}-retry-reason`} onClick={() => { if (!retryReason) void onRetry() }}>Retry response</ActionButton> : null}
            <div className="chat-send-buttons">
            <ActionButton variant="quiet" type="button" iconOnly icon={Paperclip} aria-label="Attach images"
              title="Attach up to 4 images, 10 MiB each" disabled={attachmentsLocked} onClick={() => fileInput.current?.click()} />
            {!story && !testRun && !submitted && props.onSuggestEdit ? <ActionButton variant="secondary" type="button" disabled={Boolean(sendReason)}
              onClick={() => { if (!sendReason) void props.onSuggestEdit?.(null) }}>Suggest edit</ActionButton> : null}
            {story ? <ActionButton variant="quiet" disabled={Boolean(sendReason)} onClick={() => void onSend()}>Send as chat</ActionButton> : null}
            <ActionButton variant="primary" type="button" disabled={!story && Boolean(sendReason)} aria-describedby={story ? undefined : `${id}-send-reason`} onClick={send}>{story ? 'Import Jira story' : 'Send'}</ActionButton>
            </div>
          </div>
        </div>
        </div>
        <p className={`chat-help${!sendReason || sendReason === 'Write a message or attach an image to send.' || sendReason === 'Saving conversation…' ? ' sr-only' : ''}`} id={`${id}-send-reason`}>{sendReason || 'Send this message to the selected AI provider.'}</p>
        {retryable && !submitted ? <p className="chat-help" id={`${id}-retry-reason`}>{retryReason || 'Retry sends the previous message again and may repeat tool actions or incur another AI usage charge. Check uncertain external results before retrying.'}</p> : null}
        </>}
      </div>
    </section>
  )
}
