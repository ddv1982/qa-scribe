import { deleteFinding, type Finding } from '../tauri'
import type { FindingRecordPatch } from './types'
import type { RecordActionsContext } from './recordActions'
import type { RecordPersistence } from './recordPersistence'
import type { RecordActionCoordination } from './recordActions.coordination'
import { createTypedRecordActions } from './recordActions.shared'

export function createFindingRecordActions(
  ctx: RecordActionsContext,
  coordination: RecordActionCoordination,
  persistence: RecordPersistence['findings'],
) {
  const { persistFinding, canonicalizeGeneratedFinding } = persistence
  const actions = createTypedRecordActions<Finding, FindingRecordPatch>(ctx, coordination, {
    kind: 'finding',
    label: 'Finding',
    busySavePrefix: 'finding',
    busyDeletePrefix: 'delete-finding',
    intents: coordination.findingIntents,
    reserveIntent: coordination.reserveFindingIntent,
    dirtyIdsRef: ctx.records.dirtyFindingIdsRef,
    recordsRef: ctx.records.findingsRef,
    savedRecordsRef: ctx.records.savedFindingsRef,
    setRecords: ctx.records.setFindings,
    decrementCount: () => {
      ctx.records.setFindingCount((count) => Math.max(0, count - 1))
    },
    persist: persistFinding,
    deleteRemote: deleteFinding,
    invalidateLoads: ctx.invalidateFindingLoads,
    reloadForSession: (sessionId) => ctx.loaders.loadFindingsForSession(sessionId, { force: true, replace: true }),
  })

  function requestDeleteFinding(finding: Finding) {
    ctx.deletion.setDeleteConfirmation({ kind: 'finding', finding })
  }

  return {
    canonicalizeGeneratedFinding,
    discardLocalFinding: actions.discardLocal,
    handleDeleteFinding: actions.handleDelete,
    handleSaveFinding: actions.handleSave,
    persistFinding,
    requestDeleteFinding,
    updateLocalFinding: actions.updateLocal,
  }
}
