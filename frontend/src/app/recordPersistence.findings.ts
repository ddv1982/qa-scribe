import { updateFinding, type Finding } from '../tauri'
import type { RecordPersistenceContext } from './recordPersistence'
import type { RecordActionCoordination } from './recordActions.coordination'
import { createTypedRecordPersistence } from './recordPersistence.shared'

export function createFindingPersistence(ctx: RecordPersistenceContext, coordination: RecordActionCoordination) {
  const persistence = createTypedRecordPersistence<Finding>(ctx, coordination, {
    kind: 'finding',
    intents: coordination.findingIntents,
    reserveIntent: coordination.reserveFindingIntent,
    reconcileIntent: coordination.reconcileFindingIntent,
    markCompensationPending: coordination.markFindingCompensationPending,
    dirtyIdsRef: ctx.records.dirtyFindingIdsRef,
    recordsRef: ctx.records.findingsRef,
    savedRecordsRef: ctx.records.savedFindingsRef,
    setRecords: ctx.records.setFindings,
    guardFor: (finding) => coordination.guardFor(finding, 'finding'),
    confirmedWrite: (record, guard, generation, stageOrigin) =>
      coordination.confirmedWrite({ record, kind: 'finding', guard, generation, stageOrigin }),
    updateRemote: (finding, storedBody, guard) =>
      updateFinding(finding.id, {
        title: finding.title,
        ...storedBody,
        kind: finding.kind,
        metadataJson: finding.metadataJson,
      }, guard),
    updateCanonicalRemote: (finding, guard) =>
      updateFinding(finding.id, coordination.findingPersistencePatch(finding), guard),
    editableFieldsMatch: findingEditableFieldsMatch,
  })

  return {
    persistFinding: persistence.persist,
    canonicalizeGeneratedFinding: persistence.canonicalize,
  }
}

function findingEditableFieldsMatch(left: Finding, right: Finding): boolean {
  return (
    left.title === right.title &&
    left.body === right.body &&
    left.bodyJson === right.bodyJson &&
    left.bodyFormat === right.bodyFormat &&
    left.kind === right.kind &&
    left.metadataJson === right.metadataJson
  )
}
