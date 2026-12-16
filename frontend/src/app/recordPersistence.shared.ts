import type { MutableRefObject } from 'react'
import type { Draft, Finding, RecordWriteGuard, StageOrigin } from '../tauri'
import { richEditorDocumentToStoredBody, type StoredRichBody } from '../editor/editorDocument'
import { formatError } from '../ui/format'
import type { RecordPersistenceContext } from './recordPersistence'
import type { RecordActionCoordination } from './recordActions.coordination'

export type RecordPersistResult = 'saved' | 'superseded' | 'failed'

export type TypedRecordPersistenceConfig<T extends Draft | Finding> = {
  kind: 'draft' | 'finding'
  intents: Map<string, { generation: number; kind: string; restore: T | null }>
  reserveIntent: (id: string, kind: 'save' | 'discard' | 'canonicalize' | 'delete', restore?: T | null) => number
  reconcileIntent: (id: string) => Promise<boolean>
  markCompensationPending: (record: T, cause: unknown) => void
  dirtyIdsRef: MutableRefObject<Set<string>>
  recordsRef: MutableRefObject<T[]>
  savedRecordsRef: MutableRefObject<T[]>
  setRecords: (next: T[]) => void
  guardFor: (record: T) => Promise<RecordWriteGuard>
  confirmedWrite: (record: T, guard: RecordWriteGuard, generation: number, stageOrigin?: StageOrigin) => Promise<StageOrigin | undefined>
  updateRemote: (record: T, storedBody: StoredRichBody, guard: RecordWriteGuard) => Promise<T>
  updateCanonicalRemote: (record: T, guard: RecordWriteGuard) => Promise<T>
  editableFieldsMatch: (left: T, right: T) => boolean
}

export function createTypedRecordPersistence<T extends Draft | Finding>(
  ctx: RecordPersistenceContext,
  coordination: RecordActionCoordination,
  config: TypedRecordPersistenceConfig<T>,
) {
  const { intents } = config

  // Only an identical immutable edit with the same write intent may share a save.
  // Discard, replacement and proposal changes must never join an older operation.
  const pending = new Map<string, { record: T; generation?: number; stage?: StageOrigin; result: Promise<RecordPersistResult> }>()
  function persist(record: T): Promise<RecordPersistResult> {
    const current = pending.get(record.id)
    const stage = coordination.proposalStages.get(`${config.kind}:${record.id}`)?.origin
    if (current?.record === record && current.generation === intents.get(record.id)?.generation && current.stage === stage) return current.result
    const result = save(record).finally(() => {
      if (pending.get(record.id)?.result === result) pending.delete(record.id)
    })
    pending.set(record.id, { record, generation: intents.get(record.id)?.generation, stage, result })
    return result
  }

  async function save(record: T): Promise<RecordPersistResult> {
    if (intents.get(record.id)?.kind === 'delete') return 'superseded'
    const stageOrigin = coordination.proposalStages.get(`${config.kind}:${record.id}`)?.origin
    const intentGeneration = config.reserveIntent(record.id, 'save')
    const finishOperation = coordination.beginRecordOperation()
    let importedAttachmentIds: string[] = []
    try {
      ctx.feedback.setError(null)
      const guard = await config.guardFor(record)
      const materialized = await coordination.materializeRecordBody(
        record,
        () => intents.get(record.id)?.generation === intentGeneration,
      )
      importedAttachmentIds = materialized.importedAttachmentIds
      if (intents.get(record.id)?.generation !== intentGeneration) {
        return await ctx.cleanupMaterializedAttachments(importedAttachmentIds) ? 'superseded' : 'failed'
      }
      const storedBody = richEditorDocumentToStoredBody(materialized.document)
      const saved = await coordination.trackWrite(config.updateRemote(record, storedBody, guard))
      const completedOrigin = await config.confirmedWrite(saved, guard, intentGeneration, stageOrigin)
      const latestIntent = intents.get(record.id)
      if (!latestIntent || latestIntent.generation !== intentGeneration) {
        const reconciled = await config.reconcileIntent(record.id)
        const desired = latestIntent?.restore
          ?? config.recordsRef.current.find((item) => item.id === record.id)
        const cleaned = await ctx.cleanupMaterializedAttachments(
          coordination.attachmentsNotReferencedByRecord(importedAttachmentIds, desired),
        )
        return reconciled && cleaned ? 'superseded' : 'failed'
      }
      if (ctx.session.activeSessionIdRef.current === saved.sessionId) {
        config.savedRecordsRef.current = coordination.replaceRecord(config.savedRecordsRef.current, saved)
      }
      const current = config.recordsRef.current.find((item) => item.id === record.id)
      if (!current) {
        return 'failed'
      }
      if (!config.editableFieldsMatch(current, record)) {
        return await ctx.cleanupMaterializedAttachments(
          coordination.attachmentsNotReferencedByRecord(importedAttachmentIds, current),
        ) ? 'superseded' : 'failed'
      }
      if (!await coordination.settleImportedRecordAttachments({ kind: config.kind, id: record.id }, saved)) return 'failed'
      const settledIntent = intents.get(record.id)
      if (!settledIntent || settledIntent.generation !== intentGeneration) {
        const reconciled = await config.reconcileIntent(record.id)
        const desired = settledIntent?.restore
          ?? config.recordsRef.current.find((item) => item.id === record.id)
        const cleaned = await ctx.cleanupMaterializedAttachments(
          coordination.attachmentsNotReferencedByRecord(importedAttachmentIds, desired),
        )
        return reconciled && cleaned ? 'superseded' : 'failed'
      }
      const currentAfterSettlement = config.recordsRef.current.find((item) => item.id === record.id)
      if (!currentAfterSettlement || !config.editableFieldsMatch(currentAfterSettlement, record)) {
        return await ctx.cleanupMaterializedAttachments(
          coordination.attachmentsNotReferencedByRecord(importedAttachmentIds, currentAfterSettlement),
        ) ? 'superseded' : 'failed'
      }
      config.dirtyIdsRef.current.delete(record.id)
      if (ctx.session.activeSessionIdRef.current === saved.sessionId) {
        const next = config.recordsRef.current.map((item) => (item.id === saved.id ? saved : item))
        config.recordsRef.current = next
        config.setRecords(next)
      }
      coordination.clearStage(config.kind, record.id, 'saved', completedOrigin)
      return 'saved'
    } catch (cause) {
      if (intents.get(record.id)?.generation !== intentGeneration) {
        return await coordination.cleanupUnreferencedRecordAttachments(config.kind, record.id, importedAttachmentIds) ? 'superseded' : 'failed'
      }
      if (coordination.adoptConflict(cause, stageOrigin)) {
        await coordination.cleanupUnreferencedRecordAttachments(config.kind, record.id, importedAttachmentIds)
        return 'failed'
      }
      await coordination.cleanupUnreferencedRecordAttachments(config.kind, record.id, importedAttachmentIds)
      const latestIntent = intents.get(record.id)
      if (latestIntent?.generation !== intentGeneration) return 'superseded'
      const reconciled = !latestIntent.restore || await config.reconcileIntent(record.id)
      if (reconciled && intents.get(record.id)?.generation === intentGeneration) ctx.feedback.setError(formatError(cause))
      return 'failed'
    } finally { finishOperation() }
  }

  async function canonicalize(record: T, storedBase: T): Promise<RecordPersistResult> {
    if (intents.get(record.id)?.kind === 'delete') return 'superseded'
    const stageOrigin = coordination.proposalStages.get(`${config.kind}:${record.id}`)?.origin
    const finishOperation = coordination.beginRecordOperation()
    const intentGeneration = config.reserveIntent(record.id, 'canonicalize', record)
    try {
      config.savedRecordsRef.current = coordination.replaceRecord(config.savedRecordsRef.current, storedBase)
      const guard = await config.guardFor(record)
      const saved = await coordination.trackWrite(config.updateCanonicalRemote(record, guard))
      await config.confirmedWrite(saved, guard, intentGeneration, stageOrigin)
      const intent = intents.get(record.id)
      if (!intent || intent.generation !== intentGeneration) {
        return await config.reconcileIntent(record.id) ? 'superseded' : 'failed'
      }
      if (ctx.session.activeSessionIdRef.current === saved.sessionId) {
        config.savedRecordsRef.current = coordination.replaceRecord(config.savedRecordsRef.current, saved)
      }
      if (ctx.session.activeSessionIdRef.current === saved.sessionId && !config.dirtyIdsRef.current.has(saved.id)) {
        const next = coordination.replaceRecord(config.recordsRef.current, saved)
        config.recordsRef.current = next
        config.setRecords(next)
      }
      return 'saved'
    } catch (cause) {
      const intent = intents.get(record.id)
      if (intent?.generation !== intentGeneration) return 'superseded'
      if (coordination.adoptConflict(cause, stageOrigin)) return 'failed'
      config.markCompensationPending(record, cause)
      return 'failed'
    } finally { finishOperation() }
  }

  return { persist, canonicalize }
}
