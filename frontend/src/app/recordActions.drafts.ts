import { deleteDraft, type Draft } from '../tauri'
import type { RichRecordPatch } from './types'
import type { RecordActionsContext } from './recordActions'
import type { RecordPersistence } from './recordPersistence'
import type { RecordActionCoordination } from './recordActions.coordination'
import { createTypedRecordActions } from './recordActions.shared'

export function createDraftRecordActions(
  ctx: RecordActionsContext,
  coordination: RecordActionCoordination,
  persistence: RecordPersistence['drafts'],
) {
  const { persistDraft, canonicalizeGeneratedDraft } = persistence
  const actions = createTypedRecordActions<Draft, RichRecordPatch>(ctx, coordination, {
    kind: 'draft',
    label: 'Testware',
    busySavePrefix: 'draft',
    busyDeletePrefix: 'delete-draft',
    intents: coordination.draftIntents,
    reserveIntent: coordination.reserveDraftIntent,
    dirtyIdsRef: ctx.records.dirtyDraftIdsRef,
    recordsRef: ctx.records.draftsRef,
    savedRecordsRef: ctx.records.savedDraftsRef,
    setRecords: ctx.records.setDrafts,
    decrementCount: (draft) => {
      if (draft.kind === 'testware') ctx.records.setTestwareDraftCount((count) => Math.max(0, count - 1))
    },
    persist: persistDraft,
    deleteRemote: deleteDraft,
    invalidateLoads: ctx.invalidateDraftLoads,
    reloadForSession: (sessionId) => ctx.loaders.loadDraftsForSession(sessionId, { force: true, replace: true }),
  })

  function requestDeleteDraft(draft: Draft, testRunCount = 0) {
    ctx.deletion.setDeleteConfirmation({ kind: 'draft', draft, testRunCount })
  }

  return {
    canonicalizeGeneratedDraft,
    discardLocalDraft: actions.discardLocal,
    handleDeleteDraft: actions.handleDelete,
    handleSaveDraft: actions.handleSave,
    persistDraft,
    requestDeleteDraft,
    updateLocalDraft: actions.updateLocal,
  }
}
