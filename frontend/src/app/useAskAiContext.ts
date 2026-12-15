import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { beginRecordChat, beginTestRunChat, listChatHistory, listTestRuns, type ChatHistoryEntry, type ChatRef, type ChatTarget, type ConversationOwner, type ConversationRecord, type StageOrigin } from '../tauri'
import type { MainView } from '../ui/types'
import { formatError } from '../ui/format'
import { captureRecordContext, type RecordChatSelection, type ChatContextPresentation } from './sessionChat.context'
import type { RecordWorkspace } from './types'
import type { ConversationEngine } from './sessionChat.actions'
import { sameReference } from './sessionChat.workspaces'
import { presentRun, unfinishedConversations, sameOwner, sameRecord, type AskAiOwner, type RecordRevealRequest, type ShownTestRun, type SourcePresentation, type UnfinishedConversation } from './conversationPresentation'
import type { RecordLoadState } from './useRecordHydration'

type RecordOwner = Extract<ConversationOwner, { kind: 'record' }>
type Panel = { owner: AskAiOwner; reference: ChatRef | null; open: boolean; closeError?: string; recoveryReason?: string; focusRequest: number; legacyOrigin?: StageOrigin }
  & ({ phase: 'preparing' } | { phase: 'ready' } | { phase: 'error'; error: string; blockedReference?: ChatRef })
type Launch = { reference: ChatRef; owner: AskAiOwner; pending: { promise: Promise<void>; current: () => boolean } | null }
type Context = {
  conversations: ConversationEngine
  findingLoadState: RecordLoadState; draftLoadState: RecordLoadState
  findingLoadError: string | null; draftLoadError: string | null
  findingSourceIds: ReadonlySet<string> | null; draftSourceIds: ReadonlySet<string> | null
  retrySource: (record: ConversationRecord) => void
  revealOwner: (owner: ConversationOwner, reveal: (() => Promise<boolean>) | null, recoverInput?: boolean, preserveEditor?: boolean) => Promise<boolean>
  openNotes: () => void
  restoredReference?: ChatRef | null
}

function presentSource(owner: AskAiOwner, sessionId: string | null, records: RecordWorkspace, ctx: Context, selection: RecordChatSelection | null, shown: ShownTestRun | null): SourcePresentation {
  if (owner.sessionId !== sessionId) return { kind: 'loading' }
  if (owner.kind === 'test_run') return presentRun(owner, shown)
  const state = owner.record.kind === 'finding' ? ctx.findingLoadState : ctx.draftLoadState
  if (state === 'idle' || state === 'loading') return { kind: 'loading' }
  if (state === 'error') return { kind: 'error', message: (owner.record.kind === 'finding' ? ctx.findingLoadError : ctx.draftLoadError) ?? 'The source could not be loaded.' }
  const sourceIds = owner.record.kind === 'finding' ? ctx.findingSourceIds : ctx.draftSourceIds
  if (sourceIds && !sourceIds.has(owner.record.recordId)) return { kind: 'unavailable' }
  const record = (owner.record.kind === 'finding' ? records.findings : records.drafts.filter(row => row.kind === 'testware')).find(row => row.id === owner.record.recordId && row.sessionId === owner.sessionId)
  return record ? { kind: 'available', title: record.title, unsaved: Boolean(sameRecord(selection, owner.record) && selection?.unsaved) } : { kind: 'unavailable' }
}

type SessionRuns = { sessionId: string; ids: ReadonlySet<string> }

export function useAskAiContext(sessionId: string | null, view: MainView, records: RecordWorkspace, ctx: Context) {
  const [panel, setPanelState] = useState<Panel | null>(null)
  const panelRef = useRef(panel)
  function setPanel(next: Panel | null) { panelRef.current = next; setPanelState(next) }
  const live = useRef({ sessionId, view, records, ctx })
  useLayoutEffect(() => { live.current = { sessionId, view, records, ctx } })
  const selectionEpoch = useRef(0)
  const openingEpoch = useRef(0)
  const [selection, setSelection] = useState<RecordChatSelection | null>(null)
  /** The test run on the run screen, told by the Test cases view. */
  const [shownRun, setShownRunState] = useState<ShownTestRun | null>(null)
  const shownRunRef = useRef<ShownTestRun | null>(null)
  /** The Session's test runs as of the last recovery refresh; null until a run conversation needed them. */
  /** The test runs of one Session as last read. They say nothing about a run of another Session. */
  const [runIds, setRunIds] = useState<SessionRuns | null>(null)
  const runIdsRef = useRef<SessionRuns | null>(null)
  const testwareShown = useRef<((shown: boolean) => void) | null>(null)
  useLayoutEffect(() => {
    if (view !== 'testware' || !testwareShown.current) return
    const finish = testwareShown.current
    testwareShown.current = null
    finish(true)
  }, [view])
  const selected = useRef<RecordChatSelection | null>(null)
  const attempts = useRef(new Map<string, Launch>())
  const revealWaiter = useRef<{ request: RecordRevealRequest; finish: (accepted: boolean) => void } | null>(null)
  const [revealRequest, setRevealRequest] = useState<RecordRevealRequest | null>(null)
  const internalReveal = useRef<number | null>(null)
  const [recoveryRows, setRecoveryRows] = useState<ChatHistoryEntry[]>([])
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const [, changed] = useState(0)
  const recoveryEpoch = useRef(0)
  useEffect(() => ctx.conversations.subscribeAttention(() => changed(value => value + 1)), [ctx.conversations])
  useLayoutEffect(() => () => {
    ++selectionEpoch.current
    if (!internalReveal.current) { ++openingEpoch.current; if (panelRef.current) setPanel({ ...panelRef.current, open: false }) }
    selected.current = null
  }, [sessionId, view])
  function invalidateNavigation() {
    ++openingEpoch.current; ++selectionEpoch.current
    internalReveal.current = null
    const waiter = revealWaiter.current
    revealWaiter.current = null; setRevealRequest(null); waiter?.finish(false)
    testwareShown.current?.(false); testwareShown.current = null
  }
  useLayoutEffect(() => invalidateNavigation, [sessionId])
  async function refreshRecovery() {
    const active = live.current.sessionId
    const epoch = ++recoveryEpoch.current
    if (!active) { setRecoveryRows([]); return }
    try {
      const rows = await listChatHistory({ kind: 'session', sessionId: active })
      const unfinished = rows.filter(row => row.unresolvedStages.length || ['running', 'failed', 'interrupted', 'cancelled'].includes(row.lastTurnStatus ?? ''))
      // Which runs still exist decides whether an unfinished run conversation is recovered here or on its run screen.
      const runs = unfinished.some(row => row.owner.kind === 'test_run')
        ? { sessionId: active, ids: new Set((await listTestRuns(active)).map(run => run.id)) }
        : runIdsRef.current?.sessionId === active ? runIdsRef.current : null
      if (live.current.sessionId === active && recoveryEpoch.current === epoch) { runIdsRef.current = runs; setRunIds(runs); setRecoveryRows(unfinished); setRecoveryError(null) }
    } catch (cause) { if (live.current.sessionId === active && recoveryEpoch.current === epoch) setRecoveryError(formatError(cause)) }
  }
  /** A run conversation whose test run was deleted: it can only be reached from the recovery list. */
  function runGone(owner: AskAiOwner, runs: SessionRuns | null = runIdsRef.current) {
    return owner.kind === 'test_run' && runs?.sessionId === owner.sessionId && !runs.ids.has(owner.runId)
  }
  useEffect(() => { void Promise.resolve().then(() => { setRecoveryRows([]); return refreshRecovery() }) }, [sessionId])
  useEffect(() => {
    const reference = ctx.restoredReference
    if (!reference || reference.sessionId !== sessionId) return
    let current = true
    const handle = ctx.conversations.bind(reference)
    void handle.refresh().then(() => {
      const chat = handle.snapshot().chat
      if (current && chat?.owner.kind === 'record' && sameReference(chat, reference) && chat.owner.sessionId === sessionId && !panelRef.current) {
        setPanel({ owner: chat.owner, reference, open: false, focusRequest: 0, phase: 'ready' })
      }
    }).catch(() => undefined)
    return () => { current = false }
  }, [ctx.conversations, ctx.restoredReference, sessionId])

  function capture(sendSessionId: string, owner?: ConversationOwner | null): ChatTarget {
    const current = live.current
    if (current.sessionId !== sendSessionId) throw new Error('The active Session changed before sending.')
    if (owner?.kind === 'notes' || owner?.kind === 'test_run') return { kind: 'session' }
    if (owner?.kind === 'record') return captureRecordContext(sendSessionId, owner.record, current.records)
    return current.view !== 'sessions' && selected.current ? captureRecordContext(sendSessionId, selected.current, current.records) : { kind: 'session' }
  }
  function captureNotesContext(sendSessionId: string): ChatTarget {
    const current = panelRef.current
    if (current?.open && current.legacyOrigin && current.owner.kind === 'record' && current.owner.sessionId === sendSessionId) {
      if (sourceFor(current.owner).kind !== 'available') throw new Error('Reload the original source before sending a new message.')
      return captureRecordContext(sendSessionId, current.owner.record, live.current.records)
    }
    return capture(sendSessionId)
  }
  function sourceFor(owner: AskAiOwner): SourcePresentation {
    const current = live.current
    return presentSource(owner, current.sessionId, current.records, current.ctx, selected.current, shownRunRef.current)
  }
  /** Told by the Test cases view which test run its run screen shows. Showing another run, or none, closes a run's panel. */
  function onShowRun(next: ShownTestRun | null) {
    const previous = shownRunRef.current
    shownRunRef.current = next
    setShownRunState(next)
    if (previous?.runId === next?.runId && previous?.sessionId === next?.sessionId) return
    ++openingEpoch.current
    const current = panelRef.current
    if (current?.open && current.owner.kind === 'test_run' && (current.owner.runId !== next?.runId || current.owner.sessionId !== next.sessionId)) setPanel({ ...current, open: false })
    // A run that left the screen may have been deleted with its conversation still unfinished.
    void refreshRecovery()
  }
  function onSelectRecord(target: RecordChatSelection | null, requestId?: string) {
    if (target) {
      const dirty = target.kind === 'finding' ? live.current.records.dirtyFindingIdsRef : live.current.records.dirtyDraftIdsRef
      target = { ...target, unsaved: dirty.current.has(target.recordId) }
    }
    const identityChanged = selected.current === null || target === null ? selected.current !== target : !sameRecord(selected.current, target)
    selected.current = target
    setSelection(previous => JSON.stringify(previous) === JSON.stringify(target) ? previous : target)
    if (identityChanged) ++selectionEpoch.current
    const revealing = requestId && revealRequest?.requestId === requestId
    if (revealing && !revealWaiter.current) setRevealRequest(null)
    if (identityChanged && !revealing && !internalReveal.current) {
      ++openingEpoch.current
      const current = panelRef.current
      // A run's panel follows the run screen instead (onShowRun).
      if (current?.open && current.owner.kind === 'record' && (!target || !sameRecord(current.owner.record, target))) setPanel({ ...current, open: false })
    }
  }
  function acknowledgeReveal(request: RecordRevealRequest) {
    const waiter = revealWaiter.current
    if (!waiter || waiter.request.requestId !== request.requestId || request.sessionId !== live.current.sessionId
      || !sameRecord(waiter.request.record, request.record) || !sameRecord(selected.current, request.record)) return
    revealWaiter.current = null; setRevealRequest(null); waiter.finish(true)
  }
  useEffect(() => {
    const waiter = revealWaiter.current
    if (!waiter) return
    const state = sourceFor({ kind: 'record', sessionId: waiter.request.sessionId, record: waiter.request.record })
    if (state.kind === 'unavailable' || state.kind === 'error') {
      void Promise.resolve().then(() => { if (revealWaiter.current === waiter) { revealWaiter.current = null; waiter.finish(true) } })
    }
  }, [revealRequest, ctx.findingLoadState, ctx.draftLoadState, ctx.findingLoadError, ctx.draftLoadError, records, sessionId])
  async function close() {
    const epoch = ++openingEpoch.current
    const current = panelRef.current
    if (!current) return
    const flushed = await ctx.conversations.flushInputs()
    if (openingEpoch.current !== epoch || panelRef.current !== current) return
    if (!flushed) {
      setPanel({ ...current, closeError: 'Some conversation input could not be saved. Resolve failed saves or images in the affected conversation, then try Close again.' })
      return
    }
    setPanel({ ...current, open: false, closeError: undefined })
    await refreshRecovery()
  }
  async function openConversation(reference: ChatRef, origin?: StageOrigin, recoveryReason = 'Unfinished conversation', launchPanel?: Extract<Panel, { phase: 'preparing' }>) {
    const epoch = ++openingEpoch.current
    const active = live.current.sessionId
    const current = () => openingEpoch.current === epoch && live.current.sessionId === active && reference.sessionId === active
    const handle = ctx.conversations.bind(reference)
    function fail(cause: unknown) {
      if (!current()) return
      const error = formatError(cause)
      setRecoveryError(error)
      if (launchPanel && panelRef.current === launchPanel) setPanel({ ...launchPanel, phase: 'error', error })
    }
    try {
      await handle.refresh()
      const chat = handle.snapshot().chat
      if (!current() || !chat || !sameReference(chat, reference) || chat.owner.sessionId !== active) return
      const owner = chat.owner
      if (owner.kind === 'test_run') {
        // A run conversation lives on its run screen. Once the run is deleted it opens in the Test cases
        // tab without a source, so Stop and a waiting permission stay reachable.
        if (sourceFor(owner).kind === 'unavailable') {
          if (!runGone(owner)) throw new Error('Open this test run to continue its conversation.')
          internalReveal.current = epoch
          // Holds the reveal open until the Test cases tab has rendered, so leaving the old view does not cancel it.
          const reveal = live.current.view === 'testware' ? null : () => new Promise<boolean>(finish => { testwareShown.current = finish })
          let accepted: boolean
          try { accepted = await ctx.revealOwner(owner, reveal, Boolean(handle.snapshot().error || handle.snapshot().imageFailures.length)) }
          finally { if (internalReveal.current === epoch) internalReveal.current = null }
          if (!accepted || !current()) return
        }
        await ctx.conversations.select(reference)
        if (!current() || !sameOwner(handle.snapshot().chat?.owner, owner)) return
        setPanel({ owner, recoveryReason, reference, open: true, focusRequest: (panelRef.current?.focusRequest ?? 0) + 1, phase: 'ready' })
        void refreshRecovery()
        return
      }
      if (origin && (!sameReference(origin.reference, reference) || !chat.proposals?.some(proposal => proposal.id === origin.proposalId && proposal.state.kind === 'staged' && proposal.state.stage.id === origin.stageId && proposal.target.kind === origin.record.kind && proposal.target.snapshot.recordId === origin.record.recordId))) throw new Error('The prepared change is no longer available.')
      const sourceOwner: RecordOwner | null = origin ? { kind: 'record', sessionId: reference.sessionId, record: origin.record } : owner.kind === 'record' ? owner : null
      internalReveal.current = epoch
      const sourceView = sourceOwner?.record.kind === 'finding' ? 'findings' : 'testware'
      const reveal = sourceOwner && (live.current.view !== sourceView || sourceFor(sourceOwner).kind !== 'unavailable') ? () => new Promise<boolean>(finish => {
        const request = { requestId: crypto.randomUUID(), sessionId: sourceOwner.sessionId, record: sourceOwner.record }
        revealWaiter.current?.finish(false); revealWaiter.current = { request, finish }; setRevealRequest(request)
      }) : null
      let accepted: boolean
      try { accepted = await ctx.revealOwner(sourceOwner ?? owner, reveal, Boolean(handle.snapshot().error || handle.snapshot().imageFailures.length), Boolean(sourceOwner && sameRecord(selected.current, sourceOwner.record))) }
      finally { if (internalReveal.current === epoch) internalReveal.current = null }
      if (!accepted || !current()) return
      await ctx.conversations.select(reference)
      if (!current() || !sameOwner(handle.snapshot().chat?.owner, owner)) return
      if (!sourceOwner) { setPanel(null); ctx.openNotes(); return }
      setPanel({ owner: sourceOwner, legacyOrigin: origin, recoveryReason, reference, open: true, focusRequest: (panelRef.current?.focusRequest ?? 0) + 1, phase: 'ready' })
      void refreshRecovery()
    } catch (cause) { fail(cause) }
    finally { if (launchPanel && panelRef.current === launchPanel) fail(new Error('The retained conversation could not be opened. Try Ask AI again.')) }
  }
  function onAskAi(target: RecordChatSelection) {
    if (!sessionId) return Promise.resolve()
    return launchOwner({ kind: 'record', sessionId, record: { kind: target.kind, recordId: target.recordId } })
  }
  const runFocus = useRef<{ runId: string; caseId: string } | null>(null)
  const [focusedRunCaseState, setFocusedRunCaseState] = useState<{ runId: string; caseId: string } | null>(null)
  function focusedRunCase(runId: string) {
    return runFocus.current?.runId === runId ? runFocus.current.caseId : undefined
  }
  function clearFocusedRunCase() {
    runFocus.current = null
    setFocusedRunCaseState(null)
  }
  function onAskAiRun(runId: string, caseId?: string) {
    const nextFocus = caseId ? { runId, caseId } : null
    runFocus.current = nextFocus
    setFocusedRunCaseState(nextFocus)
    if (!sessionId) return Promise.resolve()
    return launchOwner({ kind: 'test_run', sessionId, runId })
  }
  async function newTestRunConversation() {
    const owner = panelRef.current?.owner
    if (owner?.kind !== 'test_run') return
    runFocus.current = null
    setFocusedRunCaseState(null)
    await launchOwner(owner, true)
  }
  function launchOwner(owner: AskAiOwner, forceNew = false) {
    const previous = panelRef.current
    const handle = previous?.reference ? ctx.conversations.bind(previous.reference) : null
    if (!forceNew && previous?.open && previous.phase === 'ready' && sameOwner(previous.owner, owner) && handle) {
      setPanel({ ...previous, focusRequest: previous.focusRequest + 1 }); return Promise.resolve()
    }
    const key = JSON.stringify(owner)
    let launch = attempts.current.get(key)
    if (launch?.pending?.current()) return launch.pending.promise
    const earlier = launch?.pending?.promise
    if (!launch) { launch = { owner, reference: { sessionId: owner.sessionId, draftId: crypto.randomUUID() }, pending: null }; attempts.current.set(key, launch) }
    const captured = launch
    const epoch = ++openingEpoch.current
    const recordEpoch = selectionEpoch.current
    const current = () => openingEpoch.current === epoch && selectionEpoch.current === recordEpoch && live.current.sessionId === owner.sessionId
    const preparing: Extract<Panel, { phase: 'preparing' }> = { owner, reference: null, open: true, focusRequest: previous?.focusRequest ?? 0, phase: 'preparing' }
    setPanel(preparing)
    const pending = (async () => {
      try {
        await earlier
        if (!current()) return
        if (!await ctx.conversations.flushInputs()) throw new Error('Your earlier input could not be saved. Return to its conversation before starting another chat.')
        if (!current()) return
        const rows = await listChatHistory({ kind: 'session', sessionId: owner.sessionId })
        if (!current()) return
        setRecoveryRows(rows.filter(row => row.unresolvedStages.length || ['running', 'failed', 'interrupted', 'cancelled'].includes(row.lastTurnStatus ?? '')))
        const latest = rows.find(row => !row.archived && sameOwner(row.owner, owner))
        const latestWithEvidence = owner.kind === 'test_run' && (latest?.hasTestRunSuggestions || latest?.hasTestRunLogCaptures) ? latest : undefined
        const unfinished = unfinishedConversations(rows, ctx.conversations.attention(owner.sessionId)).find(item =>
          sameOwner(item.owner, owner) && (!latestWithEvidence || item.reference.draftId === latestWithEvidence.reference.draftId))
        if (unfinished && !forceNew) { attempts.current.delete(key); await openConversation(unfinished.reference, unfinished.origin, unfinished.reason, preparing); return }
        if (!forceNew && latestWithEvidence) {
          attempts.current.delete(key)
          await openConversation(latestWithEvidence.reference, undefined, '', preparing)
          return
        }
        const bound = ctx.conversations.bind(captured.reference)
        const chat = bound.snapshot().chat ?? await (owner.kind === 'record'
          ? beginRecordChat({ ...captured.reference, record: owner.record }) : beginTestRunChat({ ...captured.reference, runId: owner.runId }))
        if (!sameReference(chat, captured.reference) || !sameOwner(chat.owner, owner)) throw new Error('Creation returned an unexpected conversation.')
        await bound.refresh()
        if (!current()) { void refreshRecovery(); return }
        await ctx.conversations.select(captured.reference)
        if (!current()) return
        if (attempts.current.get(key) === captured) attempts.current.delete(key)
        setPanel({ owner, reference: captured.reference, open: true, focusRequest: (previous?.focusRequest ?? 0) + 1, phase: 'ready' })
        void refreshRecovery()
      } catch (cause) {
        if (current()) setPanel(previous?.reference && sameOwner(previous.owner, owner) ? { ...previous, open: true, phase: 'error', error: formatError(cause) }
          : { owner, reference: null, open: true, focusRequest: 0, phase: 'error', error: formatError(cause), blockedReference: previous?.reference ?? undefined })
      }
    })().finally(() => { if (captured.pending?.promise === pending) captured.pending = null })
    captured.pending = { promise: pending, current }
    return pending
  }
  const current = panel?.owner.sessionId === sessionId ? panel : null
  const source = current ? presentSource(current.owner, sessionId, records, ctx, selection, shownRun) : null
  const recordView = view === 'findings' || view === 'testware'
  const owner = current?.owner
  // A test run's panel shows beside its own run screen, or in the Test cases tab once its run is deleted.
  const visible = Boolean(current?.open && (owner?.kind === 'test_run' ? view === 'testware' && (shownRun?.runId === owner.runId || runGone(owner, runIds)) : recordView))
  const context: ChatContextPresentation = owner?.kind === 'record' ? { ...owner.record, title: source?.kind === 'available' ? source.title : 'Unavailable source', unsaved: source?.kind === 'available' && source.unsaved }
    : owner ? { kind: 'session' } : selection && recordView ? selection : { kind: 'session' }
  const attention = sessionId ? ctx.conversations.attention(sessionId) : []
  return {
    invalidateNavigation, newTestRunConversation,
    shownTestRun: owner?.kind === 'test_run' && shownRun?.runId === owner.runId && shownRun.sessionId === owner.sessionId ? shownRun : null,
    selectionEpoch, visible,
    openRecordId: visible && owner?.kind === 'record' ? owner.record.recordId : null,
    openRunId: visible && owner?.kind === 'test_run' ? owner.runId : null,
    focusRequest: current?.focusRequest ?? 0, panel: current, reference: current?.reference ?? null, source,
    context, contextError: source?.kind === 'unavailable' ? 'This record is no longer available in this Session.' : source?.kind === 'error' ? source.message : null,
    capture, captureNotesContext, onAskAi, onAskAiRun, focusedRunCase,
    focusedRunCaseId: owner?.kind === 'test_run' && focusedRunCaseState?.runId === owner.runId ? focusedRunCaseState.caseId : null,
    clearFocusedRunCase, onShowRun, onSelectRecord, close, openConversation, openStage: (origin: StageOrigin) => openConversation(origin.reference, origin), revealRequest, acknowledgeReveal,
    retrySource: () => { if (owner?.kind === 'record') ctx.retrySource(owner.record); else shownRun?.retry() },
    // An existing run's conversation is recovered through Ask AI on its run; a deleted run's from here.
    recovery: unfinishedConversations(recoveryRows.filter(row => row.reference.sessionId === sessionId), attention).filter(item => item.owner.kind === 'record' || runGone(item.owner, runIds)), recoveryError,
    recover: (item: UnfinishedConversation) => openConversation(item.reference, item.origin, item.reason),
  }
}
