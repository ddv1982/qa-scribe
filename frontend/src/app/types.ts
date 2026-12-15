import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { AiProvider, Draft, Entry, Finding, GenerationJobStatus, Session } from '../tauri'
import type { RichEditorDocument } from '../editor/editorDocument'
import type { BusyAction, MainView } from '../ui/types'
import type { DeleteConfirmation } from '../workflows/deleteConfirmation'

export type LatestNoteGenerationUndo =
  | { kind: 'undo'; entryId: string; before: RichEditorDocument }
  | {
    kind: 'recovery-choice'
    entryId: string
    before: RichEditorDocument
    generated: RichEditorDocument
    generatedCanonical: RichEditorDocument
    choice: 'unselected' | 'authored' | 'generated'
  }

export type RichRecordPatch = Partial<Pick<Draft, 'title' | 'body' | 'bodyJson' | 'bodyFormat'>>
export type FindingRecordPatch = RichRecordPatch & Partial<Pick<Finding, 'kind' | 'metadataJson'>>

export type CreatedRecordEditTarget = {
  editing?: boolean
  sessionId: string
  kind: 'testware' | 'finding'
  recordId: string
}

export type SessionWorkspace = {
  activeSession: Session | null
  noteEntry: Entry | null
  sessions: Session[]
  sessionTitle: string
  noteBody: RichEditorDocument
  noteBodyHtml: string
  serializedNoteBody: string
  savedTitleRef: MutableRefObject<string>
  savedBodyRef: MutableRefObject<string>
  sessionTitleRef: MutableRefObject<string>
  noteBodyRef: MutableRefObject<RichEditorDocument>
  sessionTitleWriteVersionRef: MutableRefObject<number>
  noteBodyWriteVersionRef: MutableRefObject<number>
  deletingSessionIdRef: MutableRefObject<string | null>
  activeSessionIdRef: MutableRefObject<string | null>
  noteEntryIdRef: MutableRefObject<string | null>
  suppressAmbientNoteSaveRef: MutableRefObject<boolean>
  forcedPendingSaveRef: MutableRefObject<Promise<boolean> | null>
  setSessions: Dispatch<SetStateAction<Session[]>>
  setActiveSession: Dispatch<SetStateAction<Session | null>>
  setNoteEntry: Dispatch<SetStateAction<Entry | null>>
  setSessionTitle: Dispatch<SetStateAction<string>>
  setNoteBody: Dispatch<SetStateAction<RichEditorDocument>>
}

export type RecordWorkspace = {
  drafts: Draft[]
  findings: Finding[]
  dirtyDraftIdsRef: MutableRefObject<Set<string>>
  dirtyFindingIdsRef: MutableRefObject<Set<string>>
  draftsRef: MutableRefObject<Draft[]>
  findingsRef: MutableRefObject<Finding[]>
  savedDraftsRef: MutableRefObject<Draft[]>
  savedFindingsRef: MutableRefObject<Finding[]>
  setDrafts: Dispatch<SetStateAction<Draft[]>>
  setFindings: Dispatch<SetStateAction<Finding[]>>
  setTestwareDraftCount: Dispatch<SetStateAction<number>>
  setFindingCount: Dispatch<SetStateAction<number>>
}

export type GenerationWorkspace = {
  latestNoteGenerationUndo: LatestNoteGenerationUndo | null
  setGenerationJobs: Dispatch<SetStateAction<Record<string, GenerationJobStatus>>>
  setLatestNoteGenerationUndo: Dispatch<SetStateAction<LatestNoteGenerationUndo | null>>
}

export type SummaryRecoveryCoordinator = {
  recoveredJobsRef: MutableRefObject<Map<string, GenerationJobStatus>>
  unresolvedSummaryJobsRef: MutableRefObject<Map<string, string>>
  completedSummaryEntriesRef: MutableRefObject<Map<string, Entry>>
  openingSessionIdRef: MutableRefObject<string | null>
  discoveryPendingRef: MutableRefObject<boolean>
  blockedSaveSessionIdsRef: MutableRefObject<Set<string>>
}

export type AiSelection = {
  modelWritePending?: () => boolean
  selectedProvider: AiProvider
  selectedModel: string
  selectedReasoningEffort: string | null
}

/** The status line's message; a warning shows in the warning tone. */
export type Notice = string | { warning: string } | null

export type WorkflowFeedback = {
  setBusyAction: Dispatch<SetStateAction<BusyAction | null>>
  setNotice: Dispatch<SetStateAction<string | null>>
  /** Shows a warning until the next notice replaces it. */
  setWarning: (message: string) => void
  setError: Dispatch<SetStateAction<string | null>>
}

export type WorkflowNavigation = {
  setActiveView: Dispatch<SetStateAction<MainView>>
}

export type DeletionWorkspace = {
  deleteConfirmation: DeleteConfirmation | null
  setDeleteConfirmation: Dispatch<SetStateAction<DeleteConfirmation | null>>
}
