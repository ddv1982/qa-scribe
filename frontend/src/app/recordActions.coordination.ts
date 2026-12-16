import type { Dispatch, SetStateAction } from 'react'
import { updateDraft, updateFinding, type Draft, type Finding, type EditorStage, type StageOrigin, type RecordWriteGuard } from '../tauri'
import { recordWriteGuard, RecordWriteConflict } from './recordWriteGuards'
import {
  managedAttachmentImagesInDocument,
  richEditorDocumentFromStoredBody,
  type StoredRichBody,
} from '../editor/editorDocument'
import { formatError } from '../ui/format'
import type { InlineImageMaterialization } from './attachmentActions'
import type { RecordPersistenceContext } from './recordPersistence'

export type RecordAttachmentOwner = { kind: 'draft' | 'finding'; id: string }

export function isDraftRecord(record: Draft | Finding): record is Draft {
  return record.kind === 'testware' || record.kind === 'session_report'
}

export type BoundProposalStage = EditorStage & { origin: StageOrigin }

type EditorWriteBase = Pick<RecordWriteGuard, 'sessionId' | 'expectedStoredBase'>

type RecordIntent<T> = {
  generation: number
  kind: 'save' | 'discard' | 'canonicalize' | 'delete'
  restore: T | null
  compensationPending?: boolean
  expected?: RecordWriteGuard
  origin?: StageOrigin
}

type ConfirmedRecordWrite =
  | { kind: 'draft'; record: Draft; guard: RecordWriteGuard; generation: number; stageOrigin?: StageOrigin }
  | { kind: 'finding'; record: Finding; guard: RecordWriteGuard; generation: number; stageOrigin?: StageOrigin }

export function createRecordActionCoordination(ctx: RecordPersistenceContext, hasForcedPass = () => false) {
  const draftIntents = new Map<string, RecordIntent<Draft>>()
  const findingIntents = new Map<string, RecordIntent<Finding>>()
  const proposalStages = new Map<string, BoundProposalStage>()
  const latestWriteGuards = new Map<string, RecordWriteGuard>()
  const changeListeners = new Set<(kind?: 'finding' | 'draft', id?: string, reason?: 'saved' | 'discard' | 'conflict', origin?: StageOrigin) => void>()
  const events = {
    onChanged: (kind?: 'finding' | 'draft', id?: string, reason?: 'saved' | 'discard' | 'conflict', origin?: StageOrigin) => {
      for (const listener of changeListeners) listener(kind, id, reason, origin)
    },
  }
  const pendingWriteOperations = new Set<Promise<unknown>>()

  async function settleImportedRecordAttachments(
    owner: RecordAttachmentOwner,
    record: StoredRichBody | null,
  ): Promise<boolean> {
    const attachmentIds = ctx.importedAttachments.pending(owner)
    if (attachmentIds.length === 0) return true
    const staleIds = attachmentsNotReferencedByRecord(attachmentIds, record)
    if (!await ctx.cleanupMaterializedAttachments(staleIds)) return false
    ctx.importedAttachments.forget(owner, attachmentIds)
    return true
  }

  function trackWrite<T>(operation: Promise<T>): Promise<T> {
    const tracked = operation.finally(() => { pendingWriteOperations.delete(tracked); events.onChanged() })
    pendingWriteOperations.add(tracked)
    events.onChanged()
    return tracked
  }

  async function waitForPendingRecordWrites(): Promise<void> {
    while (pendingWriteOperations.size > 0) {
      await Promise.allSettled(Array.from(pendingWriteOperations))
    }
  }

  function coordinator<T extends Draft | Finding>(
    type: 'draft' | 'finding', intents: Map<string, RecordIntent<T>>,
    recordsRef: { current: T[] }, savedRef: { current: T[] }, dirty: { current: Set<string> },
    setRecords: Dispatch<SetStateAction<T[]>>, restore: (item: T, guard: RecordWriteGuard) => Promise<T>,
  ) {
    const table = type === 'draft' ? 'drafts' : 'findings'
    function reserve(id: string, kind: RecordIntent<T>['kind'], restore: T | null = null) {
      const previous = intents.get(id)
      const intent: RecordIntent<T> = {
        generation: (previous?.generation ?? 0) + 1,
        kind,
        restore: kind === 'save' ? restore ?? previous?.restore ?? null : restore,
        compensationPending: kind === 'save' ? previous?.compensationPending : undefined,
        expected: previous?.expected,
        origin: proposalStages.get(`${type}:${id}`)?.origin ?? previous?.origin,
      }
      intents.set(id, intent)
      return intent.generation
    }


    function markPending(record: T, cause: unknown) {
      const intent = intents.get(record.id)
      if (intent) intent.compensationPending = true
      if (ctx.session.activeSessionIdRef.current === record.sessionId && !dirty.current.has(record.id)) {
        dirty.current.add(record.id)
        const next = replaceRecord(recordsRef.current, record)
        recordsRef.current = next
        setRecords(next)
      }
      ctx.feedback.setError(`Could not reconcile the latest ${type === 'draft' ? 'Testware' : 'Finding'} write. ${formatError(cause)}`)
    }
    async function reconcile(id: string): Promise<boolean> {
      const intent = intents.get(id)
      if (!intent?.restore) return true
      try {
        const expected = intent.expected ?? await recordWriteGuard(savedRef.current.find(record => record.id === id) ?? intent.restore, table)
        if (intents.get(id) !== intent) return true
        const lease = latestWriteGuards.get(`${type}:${id}`)
        const restored = await trackWrite(restore(intent.restore, expected))
        const restoredGuard = await recordWriteGuard(restored, table)
        if (intents.get(id) !== intent) {
          publishRetiredRestoration(`${type}:${id}`, intent, intents.get(id), expected, lease, restored, restoredGuard)
          return true
        }
        if (latestWriteGuards.get(`${type}:${id}`)?.origin.kind !== 'proposal') latestWriteGuards.set(`${type}:${id}`, restoredGuard)
        if (ctx.session.activeSessionIdRef.current === restored.sessionId) {
          savedRef.current = replaceRecord(savedRef.current, restored)
        }
        const hasNewerLocalEdit = dirty.current.has(id)
        if (ctx.session.activeSessionIdRef.current === restored.sessionId && !hasNewerLocalEdit) {
          setRecords((previous) => {
            const next = replaceRecord(previous, restored)
            recordsRef.current = next
            return next
          })
        }
        if (!hasNewerLocalEdit) dirty.current.delete(id)
        intent.compensationPending = false
        events.onChanged(type, id, 'saved', intent.origin)
        return true
      } catch (cause) {
        if (intents.get(id) !== intent) return true
        if (adoptConflict(cause, intent.origin)) { intent.compensationPending = false; return false }
        markPending(intent.restore, cause)
        return false
      }
    }

    return { reserve, markPending, reconcile }
  }
  const { reserve: reserveDraftIntent, markPending: markDraftCompensationPending, reconcile: reconcileDraftIntent } =
    coordinator<Draft>('draft', draftIntents, ctx.records.draftsRef, ctx.records.savedDraftsRef, ctx.records.dirtyDraftIdsRef,
      ctx.records.setDrafts, (item, guard) => updateDraft(item.id, draftPersistencePatch(item), guard))
  const { reserve: reserveFindingIntent, markPending: markFindingCompensationPending, reconcile: reconcileFindingIntent } =
    coordinator<Finding>('finding', findingIntents, ctx.records.findingsRef, ctx.records.savedFindingsRef, ctx.records.dirtyFindingIdsRef,
      ctx.records.setFindings, (item, guard) => updateFinding(item.id, findingPersistencePatch(item), guard))

  function publishRetiredRestoration<T extends Draft | Finding>(
    key: string,
    owner: RecordIntent<T>,
    current: RecordIntent<T> | undefined,
    expected: RecordWriteGuard,
    lease: RecordWriteGuard | undefined,
    restored: T,
    restoredGuard: RecordWriteGuard,
  ) {
    if (!current || current.kind !== 'save' || current.generation <= owner.generation
      || current.restore !== owner.restore || current.expected !== expected
      || expected.origin.kind !== 'compensation' || expected.origin.restoredBase !== restoredGuard.expectedStoredBase
      || !lease || lease.origin.kind !== 'editor' || latestWriteGuards.get(key) !== lease
      || proposalStages.has(key) || lease.sessionId !== expected.sessionId
      || restored.sessionId !== expected.sessionId || restored.id !== owner.restore?.id
      || lease.expectedStoredBase !== expected.expectedStoredBase) return
    latestWriteGuards.set(key, restoredGuard)
    events.onChanged()
  }

  async function cleanupUnreferencedRecordAttachments(kind: 'finding' | 'draft', id: string, attachmentIds: string[]) {
    const records = kind === 'finding' ? ctx.records.findingsRef.current : ctx.records.draftsRef.current
    const saved = kind === 'finding' ? ctx.records.savedFindingsRef.current : ctx.records.savedDraftsRef.current
    const restore = kind === 'finding' ? findingIntents.get(id)?.restore : draftIntents.get(id)?.restore
    let unreferenced = attachmentIds
    for (const record of [records.find(record => record.id === id), saved.find(record => record.id === id), restore]) {
      unreferenced = attachmentsNotReferencedByRecord(unreferenced, record)
    }
    return unreferenced.length === 0 || await ctx.cleanupMaterializedAttachments(unreferenced)
  }

  async function retryPendingRecordCompensations(sessionId: string): Promise<boolean> {
    for (const [id, intent] of draftIntents) {
      if (intent.restore?.sessionId !== sessionId || !intent.compensationPending) continue
      if (!await reconcileDraftIntent(id)) return false
    }
    for (const [id, intent] of findingIntents) {
      if (intent.restore?.sessionId !== sessionId || !intent.compensationPending) continue
      if (!await reconcileFindingIntent(id)) return false
    }
    return true
  }

  function hasPendingRecordCompensations(): boolean {
    return hasForcedPass() || pendingWriteOperations.size > 0
      || Array.from(draftIntents.values()).some((intent) => intent.compensationPending)
      || Array.from(findingIntents.values()).some((intent) => intent.compensationPending)
  }

  async function retryAllPendingRecordCompensations(): Promise<boolean> {
    let reconciled = true
    for (const [id, intent] of draftIntents) {
      if (intent.compensationPending && !await reconcileDraftIntent(id)) reconciled = false
    }
    for (const [id, intent] of findingIntents) {
      if (intent.compensationPending && !await reconcileFindingIntent(id)) reconciled = false
    }
    return reconciled
  }

  async function materializeRecordBody(
    record: StoredRichBody,
    isCurrent: () => boolean,
  ): Promise<InlineImageMaterialization> {
    const document = richEditorDocumentFromStoredBody(record)
    return ctx.materializeInlineImages(document, { entryId: null, isCurrent })
  }

  function adoptConflict(cause: unknown, stageOrigin?: StageOrigin): boolean {
    if (!(cause instanceof RecordWriteConflict)) return false
    const record = cause.current
    const isDraft = isDraftRecord(record)
    const kind = isDraft ? 'draft' : 'finding'
    const records = isDraft ? ctx.records.draftsRef.current : ctx.records.findingsRef.current
    const isActiveSession = ctx.session.activeSessionIdRef.current === record.sessionId
    if (!isActiveSession || !records.some(item => item.id === record.id && item.sessionId === record.sessionId)) {
      ctx.feedback.setError(isActiveSession
        ? 'A Save for a record not open in this workspace reported a conflict. Reopen its Session to review the latest saved record.'
        : 'A Save from another Session reported a conflict. Reopen its Session to review the latest saved record.')
      return true
    }
    if (isDraftRecord(record)) {
      ctx.records.savedDraftsRef.current = replaceRecord(ctx.records.savedDraftsRef.current, record)
      ctx.records.dirtyDraftIdsRef.current.add(record.id)
    } else {
      ctx.records.savedFindingsRef.current = replaceRecord(ctx.records.savedFindingsRef.current, record)
      ctx.records.dirtyFindingIdsRef.current.add(record.id)
    }
    ctx.feedback.setError(cause.message)
    events.onChanged(kind, record.id, 'conflict', stageOrigin ?? proposalStages.get(`${kind}:${record.id}`)?.origin ?? (kind === 'finding' ? findingIntents.get(record.id)?.origin : draftIntents.get(record.id)?.origin))
    return true
  }

  async function guardFor(record: Finding | Draft, kind: 'finding' | 'draft'): Promise<RecordWriteGuard> {
    const key = `${kind}:${record.id}`
    const stage = proposalStages.get(key)
    const pinned = latestWriteGuards.get(key)
    if (pinned) return pinned
    const saved = kind === 'finding' ? ctx.records.savedFindingsRef.current.find(item => item.id === record.id) : ctx.records.savedDraftsRef.current.find(item => item.id === record.id)
    const guard = await recordWriteGuard(saved ?? record, kind === 'finding' ? 'findings' : 'drafts', stage)
    if (!latestWriteGuards.has(key)) latestWriteGuards.set(key, guard)
    return latestWriteGuards.get(key) ?? guard
  }

  async function advanceConfirmedIntent<T extends Draft | Finding>(
    intents: Map<string, RecordIntent<T>>, record: T, next: RecordWriteGuard,
    guard: RecordWriteGuard, generation: number, table: 'drafts' | 'findings',
  ) {
    const intent = intents.get(record.id)
    if (!intent || intent.kind === 'delete' || guard.sessionId !== record.sessionId) return
    if (intent.generation === generation && (intent.kind === 'save' || intent.kind === 'canonicalize')) {
      intents.set(record.id, { ...intent, restore: record, compensationPending: false,
        expected: { ...next, origin: { kind: 'compensation', stageId: null, restoredBase: next.expectedStoredBase } } })
      return
    }
    const restore = intent.restore
    const restoredBase = restore ? await recordWriteGuard(restore, table) : next
    intent.expected = { ...next, origin: { kind: 'compensation', stageId: guard.origin.kind === 'editor' ? null : guard.origin.stageId, restoredBase: restoredBase.expectedStoredBase } }
  }

  async function confirmedWrite(write: ConfirmedRecordWrite) {
    const { record, kind, guard } = write
    const key = `${kind}:${record.id}`
    const association = proposalStages.get(key)
    const origin = write.stageOrigin ?? (association && guard.origin.kind !== 'editor' && association.id === guard.origin.stageId ? association.origin : undefined)
    const next = await recordWriteGuard(record, kind === 'finding' ? 'findings' : 'drafts')
    const ownsAssociation = association !== undefined && guard.origin.kind === 'proposal'
      && association.id === guard.origin.stageId && guard.sessionId === record.sessionId
      && proposalStages.get(key) === association && latestWriteGuards.get(key) === guard
    latestWriteGuards.set(key, next)
    if (ownsAssociation && proposalStages.get(key) === association && latestWriteGuards.get(key) === next) {
      proposalStages.delete(key)
    }
    if (origin) events.onChanged(kind, record.id, 'saved', origin)
    if (write.kind === 'finding') await advanceConfirmedIntent(findingIntents, write.record, next, guard, write.generation, 'findings')
    else await advanceConfirmedIntent(draftIntents, write.record, next, guard, write.generation, 'drafts')
    return origin
  }

  function bindStage(kind: 'finding' | 'draft', id: string, sessionId: string, stage: BoundProposalStage) {
    const key = `${kind}:${id}`
    const association = proposalStages.get(key)
    if (association) {
      if (association.id !== stage.id) throw new Error('Another prepared change is already bound to this record.')
      return
    }
    if (stage.id !== stage.origin.stageId || sessionId !== stage.origin.reference.sessionId || stage.origin.record.recordId !== id || (stage.origin.record.kind === 'finding' ? 'finding' : 'draft') !== kind) throw new Error('Prepared change belongs to another record.')
    const pinned = latestWriteGuards.get(key)
    proposalStages.set(key, stage)
    latestWriteGuards.set(key, { sessionId, expectedStoredBase: pinned?.expectedStoredBase ?? stage.storedBaseToken, origin: { kind: 'proposal', stageId: stage.id } })
  }

  function releaseStage(kind: 'finding' | 'draft', id: string, base: EditorWriteBase, expectedStageId: string | null) {
    const key = `${kind}:${id}`
    const association = proposalStages.get(key)
    if ((association?.id ?? null) !== expectedStageId) return
    const pinned = latestWriteGuards.get(key)
    latestWriteGuards.set(key, pinned?.origin.kind === 'editor' ? pinned : {
      sessionId: pinned?.sessionId ?? base.sessionId,
      expectedStoredBase: pinned?.expectedStoredBase ?? base.expectedStoredBase,
      origin: { kind: 'editor' },
    })
    proposalStages.delete(key)
    events.onChanged()
  }

  function clearStage(kind: 'finding' | 'draft', id: string, reason: 'saved' | 'discard' = 'saved', origin = proposalStages.get(`${kind}:${id}`)?.origin) {
    const key = `${kind}:${id}`
    const association = proposalStages.get(key)
    if (!association || association.id === origin?.stageId) {
      proposalStages.delete(key)
      latestWriteGuards.delete(key)
    }
    events.onChanged(kind, id, reason, origin)
  }

  function beginRecordOperation() {
    let settle = () => {}
    const operation = new Promise<void>(resolve => { settle = resolve })
    pendingWriteOperations.add(operation); events.onChanged()
    return () => { pendingWriteOperations.delete(operation); settle(); events.onChanged() }
  }

  function subscribeChanges(listener: typeof events.onChanged) {
    changeListeners.add(listener)
    return () => { changeListeners.delete(listener) }
  }

  return {
    subscribeChanges, beginRecordOperation, cleanupUnreferencedRecordAttachments,
    proposalStages, latestWriteGuards, bindStage, releaseStage, events, adoptConflict, guardFor, confirmedWrite, clearStage,
    attachmentsNotReferencedByRecord,
    draftIntents,
    draftPersistencePatch,
    findingIntents,
    findingPersistencePatch,
    hasPendingRecordCompensations,
    markDraftCompensationPending,
    markFindingCompensationPending,
    materializeRecordBody,
    reconcileDraftIntent,
    reconcileFindingIntent,
    replaceRecord,
    reserveDraftIntent,
    reserveFindingIntent,
    retryAllPendingRecordCompensations,
    retryPendingRecordCompensations,
    settleImportedRecordAttachments,
    trackWrite,
    waitForPendingRecordWrites,
  }
}

export type RecordActionCoordination = ReturnType<typeof createRecordActionCoordination>

function replaceRecord<T extends { id: string }>(records: T[], saved: T): T[] {
  return records.some((record) => record.id === saved.id)
    ? records.map((record) => record.id === saved.id ? saved : record)
    : [saved, ...records]
}

function draftPersistencePatch(draft: Pick<Draft, 'title' | 'body' | 'bodyJson' | 'bodyFormat' | 'metadataJson'>) {
  return {
    title: draft.title,
    body: draft.body,
    bodyJson: draft.bodyJson,
    bodyFormat: draft.bodyFormat,
    metadataJson: draft.metadataJson,
  }
}

function findingPersistencePatch(finding: Finding) {
  return {
    ...draftPersistencePatch(finding),
    kind: finding.kind,
    metadataJson: finding.metadataJson,
  }
}

function attachmentsNotReferencedByRecord(
  attachmentIds: string[],
  record: StoredRichBody | null | undefined,
): string[] {
  if (!record) return attachmentIds
  const referencedIds = new Set(
    managedAttachmentImagesInDocument(richEditorDocumentFromStoredBody(record))
      .map((image) => image.attachmentId),
  )
  return attachmentIds.filter((id) => !referencedIds.has(id))
}
