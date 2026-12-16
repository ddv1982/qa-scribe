import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode, type Ref } from 'react'
import { PanelLeft, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import { ActionButton } from '../components/ActionButton'
import { NextModelSelection } from '../components/NextModelSelection'
import { ProviderSelect } from '../components/ProviderSelect'
import { useSidePanelWidth } from '../hooks/useSidePanelWidth'
import { catalogSelectorEnabled } from '../settings/catalog'
import { SessionChatView } from '../views/SessionChatView'
import { ChatImagePreviewCacheProvider } from '../views/ChatImages'
import { StartNewConversation } from '../views/StartNewConversation'
import { noteReadOnlyReason, useNoteProposalControls } from './useNoteProposalControls'
import type { SessionChatViewProps } from '../views/SessionChatView'
import type { AppController } from './useAppController'
import { deriveChatHandoff, handoffDuringRecordWrites, recoveredSummaryChoiceReason } from './sessionChat.presentation'
import '../styles/ask-ai.css'

const utf8Encoder = new TextEncoder()

export function AppChat({ c, onJira, recordVisible = c.askAi.visible, narrowDocument = false, onConfigureAi, onShowDocument }: {
  c: AppController
  onJira?: (intent: import('../jira/requirements').JiraIntent) => void
  /** Whether a record's Ask AI shows: never beside a new draft, where the Note takes its place. */
  recordVisible?: boolean
  narrowDocument?: boolean
  onConfigureAi: () => void
  onShowDocument?: () => void
}) {
  const notesVisible = Boolean(c.activeSession && c.activeView === 'sessions' && c.sessionMode === 'chat')
  const notesAddedToNote = c.sessionChat.handoff.kind === 'added'
  const notesRef = useRef<HTMLElement>(null)
  const restoreNotesFocus = useRef(false)
  const panelResize = useSidePanelWidth()
  const notesDraftId = c.sessionChat.chat?.draftId
  const notesSessionId = c.sessionChat.chat?.sessionId
  const engine = c.conversations
  const notesMessages = c.sessionChat.chat?.messages
  const notesTranscriptBytes = useMemo(
    () => (notesMessages ?? []).reduce((total, message) => total + utf8Encoder.encode(message.text).length, 0),
    [notesMessages],
  )
  const noteControls = useNoteProposalControls({ chat: c.sessionChat.chat, onRefresh: c.sessionChat.onRefresh, noteBody: c.noteBody, adoptNote: c.adoptRefinedNote,
    saveNote: c.saveAllPendingChanges, blockedReason: c.noteReadOnly ? noteReadOnlyReason : c.pendingRecoveredSummaryDecision ? recoveredSummaryChoiceReason : undefined, recordControls: c.sessionChat.proposalControls })
  useEffect(() => {
    if (notesVisible && notesDraftId && notesSessionId) void engine.select({ sessionId: notesSessionId, draftId: notesDraftId }).catch(() => undefined)
  }, [notesVisible, notesDraftId, notesSessionId, engine])
  useLayoutEffect(() => {
    if (notesVisible && !narrowDocument) notesRef.current?.querySelector<HTMLElement>('textarea:not(:disabled), .chat-completion button:not(:disabled)')?.focus({ preventScroll: true })
    else if (!notesVisible && restoreNotesFocus.current) {
      restoreNotesFocus.current = false
      document.querySelector<HTMLButtonElement>('.session-workspace .ask-ai-trigger')?.focus()
    }
  }, [notesVisible, narrowDocument, c.sessionChat.chat?.draftId, notesAddedToNote])
  const { provider, selection, warning } = c.chatExecution
  const common = {
    providerLabel: provider?.label ?? selection.selectedProvider, modelLabel: selection.selectedModel === 'default' ? 'CLI default' : selection.selectedModel,
    modelSelectionPending: c.settingsWritePending, providerAvailable: Boolean(provider?.available) && !warning,
    providerReason: warning ?? provider?.reason ?? 'Loading provider status', onConfigureAi,
  }
  return <ChatImagePreviewCacheProvider>
    <AskAiPanel panelRef={notesRef} id="notes-ask-ai" kind="notes" visible={notesVisible} label="Notes AI chat" eyebrow="Session note"
      resize={panelResize} onShowDocument={onShowDocument}
      actions={<ConversationOptions>
          {notesVisible ? <ChatExecutionControls c={c} /> : null}
          <div className="chat-buttons"><ActionButton variant="secondary" type="button" onClick={onConfigureAi}>Configure AI</ActionButton>
            {notesAddedToNote ? null : <StartNewConversation state={c.sessionChat} />}</div>
          <p className="chat-counts">{(notesMessages ?? []).length} / 128 messages · {(notesTranscriptBytes / 1024).toFixed(1)} / 128 KiB transcript</p>
      </ConversationOptions>}
      source={<strong>{c.sessionTitle}</strong>} onClose={() => {
        restoreNotesFocus.current = true
        c.setSessionMode('write_note')
      }}>
      <SessionChatView onJira={onJira} {...c.sessionChat} {...common} kind="notes" hidden={!notesVisible} proposalControls={noteControls}
        onOpenOptions={() => openOptionsForPanel(notesRef.current)}
        onOpenNote={() => { restoreNotesFocus.current = true; c.setSessionMode('write_note'); c.setActiveView('sessions') }} />
    </AskAiPanel>
    {c.askAi.panel ? <RecordConversation key={c.activeSession?.id} c={c} visible={recordVisible} narrowDocument={narrowDocument} common={common} resize={panelResize} onShowDocument={onShowDocument} /> : null}
  </ChatImagePreviewCacheProvider>
}

function openOptionsForPanel(panel: HTMLElement | null) {
  const details = panel?.querySelector<HTMLDetailsElement>('.chat-options')
  if (!details) return
  details.open = true
  details.querySelector<HTMLElement>('select, input, button')?.focus({ preventScroll: true })
}

function RecordConversation({ c, visible, narrowDocument, common, resize, onShowDocument }: {
  c: AppController
  visible: boolean
  narrowDocument: boolean
  common: Pick<SessionChatViewProps, 'providerLabel' | 'modelLabel' | 'modelSelectionPending' | 'providerAvailable' | 'providerReason' | 'onConfigureAi'>
  resize: ReturnType<typeof useSidePanelWidth>
  onShowDocument?: () => void
}) {
  const ref = useRef<HTMLElement>(null)
  const restoreRecordFocus = useRef(false)
  const panel = c.askAi.panel!
  const reference = c.askAi.reference
  const handle = reference ? c.conversations.bind(reference) : null
  const state = c.recordChat
  useLayoutEffect(() => {
    if (visible && !narrowDocument && reference) {
      const input = ref.current?.querySelector<HTMLTextAreaElement>('textarea:not(:disabled)')
      input?.focus({ preventScroll: true })
    } else if (!visible && restoreRecordFocus.current) {
      restoreRecordFocus.current = false
      document.querySelector<HTMLButtonElement>('.session-document-area .ask-ai-trigger')?.focus()
    }
  }, [visible, narrowDocument, c.askAi.focusRequest, state.chat?.draftId, reference])
  const source = c.askAi.source!
  const owner = panel.owner
  const focusedCase = owner.kind === 'test_run' && c.askAi.focusedRunCaseId
    ? c.askAi.shownTestRun?.cases?.find(item => item.id === c.askAi.focusedRunCaseId) ?? null
    : null
  const controls = handle && owner.kind === 'record' ? { ...c.proposalControls, applyUnavailable: source.kind === 'available' ? undefined : 'The original source must be available before Update.',
    onUpdate: (id: string, _reference?: import('../bindings').ChatRef, visual?: import('./sessionChat.proposals').VisualUpdate) => c.proposalControls.onUpdate?.(id, reference!, visual) ?? Promise.resolve(),
    onAction: (id: string, action: import('../bindings').RefinementAction) => c.proposalControls.onAction(id, action, reference!) } : undefined
  const noun = owner.kind === 'test_run' ? { eyebrow: 'Test run', missing: 'test run is' }
    : owner.record.kind === 'finding' ? { eyebrow: 'Finding', missing: 'finding is' } : { eyebrow: 'Test cases draft', missing: 'Test cases draft is' }
  return <AskAiPanel panelRef={ref} kind="record" visible={visible} label="Ask AI" eyebrow={noun.eyebrow}
    resize={resize} onShowDocument={onShowDocument}
    actions={visible ? <ConversationOptions>
      <ChatExecutionControls c={c} />
      <div className="chat-buttons">
        <ActionButton variant="secondary" onClick={common.onConfigureAi}>Configure AI</ActionButton>
        {owner.kind === 'test_run' ? <StartNewConversation state={{ ...state, onRestart: c.askAi.newTestRunConversation }} retainHistory /> : null}
      </div>
    </ConversationOptions> : null}
    onClose={() => {
      restoreRecordFocus.current = true
      void c.askAi.close()
    }} source={<>
      {source.kind === 'available' ? <strong title={source.title}>{source.title}</strong>
        : <p role={source.kind === 'error' ? 'alert' : 'status'}>{source.kind === 'loading' ? 'Loading source…' : source.kind === 'error' ? source.message : `This ${noun.missing} no longer available.`}</p>}
      {focusedCase ? <div className="chat-focused-case" role="status">
        <span>Focused case: {focusedCase.title}</span>
        <ActionButton variant="quiet" iconOnly icon={X} aria-label="Clear focused test case" tooltip="Ask about the whole test run" onClick={c.askAi.clearFocusedRunCase} />
      </div> : null}
      {source.kind === 'error' ? <ActionButton variant="secondary" onClick={c.askAi.retrySource}>Try again</ActionButton> : null}
    </>}>
    {panel.phase === 'preparing' ? <p role="status">Preparing conversation…</p> : null}
    {panel.phase === 'error' ? <div><p className="chat-error" role="alert">{panel.error}</p>{panel.blockedReference ? <ActionButton variant="secondary" onClick={() => void c.askAi.openConversation(panel.blockedReference!)}>Return to retained chat</ActionButton> : null}</div> : null}
    {panel.closeError ? <p className="chat-error" role="alert">{panel.closeError}</p> : null}
    {panel.recoveryReason && c.askAi.recovery.some(item => item.reference.draftId === reference?.draftId) ? <p className="chat-recovery-reason" role="status">{panel.recoveryReason}</p> : null}
    {handle && reference ? <div className="conversation-presentation" key={reference.draftId}>
      {panel.legacyOrigin ? <BoundNotes c={c} common={common} hidden={!visible} /> : <SessionChatView {...state} {...common} kind="record" owner={owner} source={source} hidden={!visible}
        onOpenOptions={() => openOptionsForPanel(ref.current)}
        proposalControls={controls} shownTestRun={c.askAi.shownTestRun} activeTarget={c.askAi.context}
        onSetComposer={handle.setComposer} onSend={handle.send} onSuggestEdit={handle.suggestEdit} onAnswerQuestion={handle.answer} onRetry={handle.retry} onCancel={handle.cancel}
        onAttachImages={handle.attachImages} onPasteNativeImage={handle.pasteImage} onRemoveImage={handle.removeImage} onRetryImage={handle.retryImage} onDismissImageFailure={handle.dismissImage}
        onDecidePermission={handle.decidePermission} onRecheck={handle.recheck} />}
    </div> : null}
  </AskAiPanel>
}

/** The one Ask AI shell (R6): header, source line, then the conversation. Notes and records differ only in their body. */
function AskAiPanel({ panelRef, id, kind, visible, label, eyebrow, source, actions, resize, onShowDocument, onClose, children }: {
  panelRef: Ref<HTMLElement>; id?: string; kind: 'notes' | 'record'; visible: boolean; label: string
  eyebrow: string; source: ReactNode; actions?: ReactNode; resize: ReturnType<typeof useSidePanelWidth>
  onShowDocument?: () => void; onClose: () => void; children: ReactNode
}) {
  const resizerRef = useRef<HTMLDivElement>(null)
  const { observePanel } = resize
  const style: CSSProperties | undefined = resize.width ? { '--side-panel-width': `${resize.width}px` } as CSSProperties : undefined
  useLayoutEffect(() => {
    const panel = resizerRef.current?.parentElement ?? null
    if (!visible || !panel) return
    return observePanel(panel)
  }, [visible, observePanel])
  return <aside ref={panelRef} id={id} style={style} className={`side-panel ask-ai-panel ask-ai-panel--${kind}`} hidden={!visible} inert={!visible} aria-label={label}>
    <div
      ref={resizerRef}
      className="side-panel-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize Ask AI panel"
      aria-valuemin={resize.minWidth}
      aria-valuemax={resize.maxWidth}
      aria-valuenow={resize.ariaWidth}
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      onFocus={resize.onFocus}
      onPointerDown={resize.onPointerDown}
      onKeyDown={resize.onKeyDown}
      onDoubleClick={resize.resetWidth}
    />
    <header className="side-panel-header ask-ai-header"><h2><Sparkles size={16} aria-hidden="true" />Ask AI</h2><div className="ask-ai-header-actions">
      {onShowDocument ? <ActionButton variant="quiet" className="side-panel-narrow-toggle" icon={PanelLeft} onClick={onShowDocument}>Document</ActionButton> : null}
      {actions}
      <ActionButton variant="quiet" iconOnly icon={X} aria-label="Close Ask AI" tooltip="Close Ask AI" tooltipAlign="end" onClick={onClose} />
    </div></header>
    <section className="chat-context-card" aria-label="Chat source"><div><span className="eyebrow">{eyebrow}</span>{source}</div></section>
    {children}
  </aside>
}

function BoundNotes({ c, common, hidden }: {
  c: AppController; common: Pick<SessionChatViewProps, 'providerLabel' | 'modelLabel' | 'modelSelectionPending' | 'providerAvailable' | 'providerReason' | 'onConfigureAi'>
  hidden: boolean
}) {
  const handle = c.conversations.bind(c.askAi.reference!)
  const state = c.recordChat
  return <SessionChatView {...state} {...common} kind="notes" recoveryPending={c.noteReadOnly} legacySource={c.askAi.panel?.legacyOrigin ? c.askAi.source ?? undefined : undefined} hidden={hidden}
    handoff={handoffDuringRecordWrites(deriveChatHandoff({ ...state, sessionId: state.chat?.sessionId ?? null, noteEntry: c.noteEntry, recoveryPending: c.noteReadOnly }), Boolean(c.sessionChat.recordWritesPending))}
    activeTarget={c.askAi.context} proposalControls={{ ...c.proposalControls, applyUnavailable: c.askAi.panel?.legacyOrigin && c.askAi.source?.kind !== 'available' ? 'The original source must be available before Apply or Undo.' : undefined, onAction: (id, action) => c.proposalControls.onAction(id, action, handle.reference) }}
    onSetComposer={handle.setComposer} onSend={handle.send} onRetry={handle.retry} onCancel={handle.cancel} onSubmit={handle.submit} onRestart={handle.restart} captureRestart={handle.captureRestart}
    onOpenNote={() => { c.setSessionMode('write_note'); c.setActiveView('sessions') }} onAttachImages={handle.attachImages} onPasteNativeImage={handle.pasteImage}
    onRemoveImage={handle.removeImage} onRetryImage={handle.retryImage} onDismissImageFailure={handle.dismissImage} onAnswerQuestion={handle.answer} onSuggestEdit={handle.suggestEdit}
    onPrepareAction={handle.prepareAction} onDecidePermission={handle.decidePermission} onRecheck={handle.recheck} />
}

function ChatExecutionControls({ c }: { c: AppController }) {
  const { provider, providerChoice, setProviderChoice, selection } = c.chatExecution
  return <>
    <div className="chat-options-section">
      <div className="chat-options-section-heading">
        <span className="eyebrow">Ask AI only</span>
        {providerChoice ? <ActionButton variant="quiet" onClick={() => setProviderChoice('')}>Use default</ActionButton> : null}
      </div>
      <ProviderSelect providers={c.providerStatus?.providers ?? []} value={providerChoice}
        settingsDefault={c.activeProvider?.label ?? c.selectedProvider}
        disabled={!c.modelSelectionReady || c.settingsWritePending} onChange={setProviderChoice} />
      <p className="chat-help">Applies to Ask AI until you change it or close QA Scribe.</p>
    </div>
    <div className="chat-options-section">
      <span className="eyebrow">Saved preference</span>
      <NextModelSelection key={selection.selectedProvider} provider={provider} value={selection.selectedModel}
        pending={c.settingsWritePending} disabled={!c.modelSelectionReady || !provider?.available}
        catalogEnabled={catalogSelectorEnabled(provider, c.providerStatus?.catalogRollout ?? null)}
        onChange={(model) => { void c.persistModelChoice(selection.selectedProvider, model) }} />
    </div>
  </>
}

/** One header icon for model choice, AI setup and restart. It closes on Escape or a press outside, so it never covers the conversation. */
function ConversationOptions({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const close = (event: Event) => {
      const options = ref.current
      if (!options?.open) return
      // A modal opened from the options (restart confirmation) owns Escape and focus until it closes.
      if (document.querySelector('dialog[open]')) return
      // The model menu renders its choices into document.body; they still belong to these options.
      const inside = event.target instanceof Element && (options.contains(event.target) || Boolean(event.target.closest('.model-combobox-popover')))
      // Captured before the combobox handles it: an open model menu closes first.
      const menuOpen = event.target instanceof Element && Boolean(event.target.closest('.model-combobox')?.querySelector('[role="combobox"][aria-expanded="true"]'))
      if (event instanceof KeyboardEvent ? event.key === 'Escape' && !menuOpen : !inside) {
        options.open = false
        if (event instanceof KeyboardEvent) options.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', close, true)
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', close, true) }
  }, [])
  return <details ref={ref} className="chat-options">
    <summary aria-label="Conversation options" title="Conversation options"><SlidersHorizontal size={16} aria-hidden="true" /></summary>
    <div className="chat-options-content">{children}</div>
  </details>
}
