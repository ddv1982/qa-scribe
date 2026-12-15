import type { MutableRefObject } from 'react'
import type { StoredRichBody } from '../editor/editorDocument'
import { formatError } from '../ui/format'
import type { RecordActionsContext } from './recordActions'
import type { RecordActionCoordination } from './recordActions.coordination'

type RecordPersistResult = 'saved' | 'superseded' | 'failed'

export type TypedRecordActionsConfig<T extends StoredRichBody & { id: string; sessionId: string }, Patch extends object> = {
  kind: 'draft' | 'finding'
  label: string
  busySavePrefix: 'draft' | 'finding'
  busyDeletePrefix: 'delete-draft' | 'delete-finding'
  intents: Map<string, { generation: number; kind: string; compensationPending?: boolean }>
  reserveIntent: (id: string, kind: 'save' | 'discard' | 'canonicalize' | 'delete', restore?: T | null) => number
  dirtyIdsRef: MutableRefObject<Set<string>>
  recordsRef: MutableRefObject<T[]>
  savedRecordsRef: MutableRefObject<T[]>
  setRecords: (next: T[]) => void
  decrementCount: (record: T) => void
  persist: (record: T) => Promise<RecordPersistResult>
  deleteRemote: (id: string) => Promise<unknown>
  invalidateLoads: () => void
  reloadForSession: (sessionId: string) => Promise<unknown>
  _patchBrand?: Patch
}

export function createTypedRecordActions<T extends StoredRichBody & { id: string; sessionId: string }, Patch extends object>(
  ctx: RecordActionsContext,
  coordination: RecordActionCoordination,
  config: TypedRecordActionsConfig<T, Patch>,
) {
  const { intents } = config

  async function handleSave(record: T): Promise<boolean> {
    try {
      ctx.feedback.setBusyAction(`${config.busySavePrefix}:${record.id}`)
      const result = await config.persist(record)
      if (result === 'saved') ctx.feedback.setNotice(`${config.label} saved`)
      return result === 'saved'
    } finally {
      ctx.feedback.setBusyAction(null)
    }
  }

  function updateLocal(id: string, patch: Patch) {
    if (intents.get(id)?.kind === 'delete') return
    ctx.registerRecordEditIntent()
    config.dirtyIdsRef.current.add(id)
    const next = config.recordsRef.current.map((record) => (record.id === id ? { ...record, ...patch } : record))
    config.recordsRef.current = next
    config.setRecords(next)
  }

  function discardLocal(original: T) {
    if (intents.get(original.id)?.kind === 'delete') return
    coordination.clearStage(config.kind, original.id, 'discard')
    const latestSaved = config.savedRecordsRef.current.find((record) => record.id === original.id) ?? original
    const compensationPending = intents.get(original.id)?.compensationPending
    config.reserveIntent(original.id, 'discard', latestSaved)
    if (compensationPending) {
      intents.get(original.id)!.compensationPending = true
      config.dirtyIdsRef.current.add(original.id)
    } else {
      config.dirtyIdsRef.current.delete(original.id)
    }
    const next = config.recordsRef.current.map((record) => (record.id === original.id ? latestSaved : record))
    config.recordsRef.current = next
    config.setRecords(next)
    void coordination.settleImportedRecordAttachments({ kind: config.kind, id: original.id }, latestSaved)
    if (compensationPending) {
      ctx.feedback.setError(`Save the restored ${config.label} again before leaving.`)
      return
    }
    ctx.feedback.setNotice(`${config.label} changes discarded`)
  }

  function removeDeletedFromWorkspace(record: T) {
    config.dirtyIdsRef.current.delete(record.id)
    config.savedRecordsRef.current = config.savedRecordsRef.current.filter((item) => item.id !== record.id)
    if (ctx.session.activeSessionIdRef.current !== record.sessionId) return
    const wasVisible = config.recordsRef.current.some((item) => item.id === record.id)
    const next = config.recordsRef.current.filter((item) => item.id !== record.id)
    config.recordsRef.current = next
    config.setRecords(next)
    if (wasVisible) config.decrementCount(record)
  }

  async function handleDelete(record: T) {
    const previousIntent = intents.get(record.id)
    const deletionGeneration = config.reserveIntent(record.id, 'delete')
    let deleted = false
    try {
      ctx.feedback.setBusyAction(`${config.busyDeletePrefix}:${record.id}`)
      ctx.feedback.setError(null)
      await config.deleteRemote(record.id)
      deleted = true
      config.invalidateLoads()
      removeDeletedFromWorkspace(record)
      const attachmentsSettled = await coordination.settleImportedRecordAttachments({ kind: config.kind, id: record.id }, null)
      ctx.feedback.setNotice(attachmentsSettled
        ? `${config.label} deleted`
        : `${config.label} deleted; image cleanup will retry before closing`)
      await config.reloadForSession(record.sessionId)
    } catch (cause) {
      if (!deleted && intents.get(record.id)?.generation === deletionGeneration) {
        if (previousIntent) intents.set(record.id, previousIntent)
        else intents.delete(record.id)
      }
      ctx.feedback.setError(formatError(cause))
    } finally {
      ctx.feedback.setBusyAction(null)
    }
  }

  return { handleSave, updateLocal, discardLocal, handleDelete }
}
