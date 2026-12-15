import { updateDraft, type Draft } from '../tauri'
import type { RecordPersistenceContext } from './recordPersistence'
import type { RecordActionCoordination } from './recordActions.coordination'
import { createTypedRecordPersistence } from './recordPersistence.shared'

export function createDraftPersistence(ctx: RecordPersistenceContext, coordination: RecordActionCoordination) {
  const persistence = createTypedRecordPersistence<Draft>(ctx, coordination, {
    kind: 'draft',
    intents: coordination.draftIntents,
    reserveIntent: coordination.reserveDraftIntent,
    reconcileIntent: coordination.reconcileDraftIntent,
    markCompensationPending: coordination.markDraftCompensationPending,
    dirtyIdsRef: ctx.records.dirtyDraftIdsRef,
    recordsRef: ctx.records.draftsRef,
    savedRecordsRef: ctx.records.savedDraftsRef,
    setRecords: ctx.records.setDrafts,
    guardFor: (draft) => coordination.guardFor(draft, 'draft'),
    confirmedWrite: (record, guard, generation, stageOrigin) =>
      coordination.confirmedWrite({ record, kind: 'draft', guard, generation, stageOrigin }),
    updateRemote: (draft, storedBody, guard) =>
      updateDraft(draft.id, { title: draft.title, ...storedBody }, guard),
    updateCanonicalRemote: (draft, guard) =>
      updateDraft(draft.id, coordination.draftPersistencePatch(draft), guard),
    editableFieldsMatch: draftEditableFieldsMatch,
  })

  return {
    persistDraft: persistence.persist,
    canonicalizeGeneratedDraft: persistence.canonicalize,
  }
}

function draftEditableFieldsMatch(left: Draft, right: Draft): boolean {
  return (
    left.title === right.title &&
    left.body === right.body &&
    left.bodyJson === right.bodyJson &&
    left.bodyFormat === right.bodyFormat
  )
}
