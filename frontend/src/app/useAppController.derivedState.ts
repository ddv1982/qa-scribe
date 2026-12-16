import { useMemo } from 'react'
import type { Draft, Entry, Finding, GenerationJobStatus, Session } from '../tauri'
import {
  serializeRichEditorDocument, managedAttachmentImagesInDocument, richEditorDocumentFromStoredBody,
  type RichEditorDocument,
} from '../editor/editorDocument'
import type { JSONContent } from '@tiptap/core'
import { countWords } from '../ui/format'
import type { BusyAction, PendingAiActions } from '../ui/types'
import { generationIsActive } from './generationActions'
import type { LatestNoteGenerationUndo } from './types'

function documentText(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'hardBreak') return ' '
  return node.content?.map(documentText).join(node.type === 'paragraph' || node.type === 'heading' ? '' : ' ') ?? ''
}

const counts = new WeakMap<Draft | Finding, number>()
function screenshotCounts(records: (Draft | Finding)[]) {
  return Object.fromEntries(records.map(record => {
    let count = counts.get(record)
    if (count === undefined) {
      count = /<img\b/i.test(record.body) || record.bodyJson?.includes('"image"')
        ? managedAttachmentImagesInDocument(richEditorDocumentFromStoredBody(record)).length : 0
      counts.set(record, count)
    }
    return [record.id, count]
  }))
}

type PresentationStateOptions = {
  drafts: Draft[]
  findings: Finding[]
  noteBody: RichEditorDocument
  searchQuery: string
  sessions: Session[]
}

export function useAppControllerPresentationState({
  drafts,
  findings,
  noteBody,
  searchQuery,
  sessions,
}: PresentationStateOptions) {
  const testwareDrafts = useMemo(() => drafts.filter((draft) => draft.kind === 'testware'), [drafts])
  const noteScreenshotCount = useMemo(() => managedAttachmentImagesInDocument(noteBody).length, [noteBody])
  const draftScreenshotCounts = useMemo(() => screenshotCounts(testwareDrafts), [testwareDrafts])
  const findingScreenshotCounts = useMemo(() => screenshotCounts(findings), [findings])
  const filteredSessions = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase()
    if (!query) return sessions
    return sessions.filter((session) => session.title.toLocaleLowerCase().includes(query))
  }, [sessions, searchQuery])
  const noteWordCount = useMemo(() => countWords(documentText(noteBody.doc)), [noteBody])

  return {
    draftScreenshotCounts,
    filteredSessions,
    findingScreenshotCounts,
    noteScreenshotCount,
    noteWordCount,
    testwareDrafts,
  }
}

type GenerationStateOptions = {
  activeSession: Session | null
  generationJobs: Record<string, GenerationJobStatus>
}

export function useAppControllerGenerationState({ activeSession, generationJobs }: GenerationStateOptions) {
  const activeSessionJobs = useMemo(
    () => Object.values(generationJobs).filter((job) => activeSession && job.sessionId === activeSession.id && generationIsActive(job)),
    [generationJobs, activeSession],
  )
  const pendingAiActions = useMemo<PendingAiActions>(() => {
    const pending: PendingAiActions = {}
    for (const { action } of activeSessionJobs) {
      if (action === 'testware' || action === 'summary' || action === 'finding') pending[action] = true
    }
    return pending
  }, [activeSessionJobs])

  return {
    activeFindingJob: activeSessionJobs.find((job) => job.action === 'finding') ?? null,
    activeTestwareJob: activeSessionJobs.find((job) => job.action === 'testware') ?? null,
    pendingAiActions,
  }
}

type SessionSaveStateInput = {
  activeSession: Session | null
  noteEntry: Entry | null
  sessionTitle: string
  noteBody: RichEditorDocument
  serializedNoteBody?: string
  latestNoteGenerationUndo: LatestNoteGenerationUndo | null
  busyAction: BusyAction | null
  savedTitle: string
  savedBody: string
}

export function deriveSessionSaveState({
  activeSession,
  noteEntry,
  sessionTitle,
  noteBody,
  serializedNoteBody,
  latestNoteGenerationUndo,
  busyAction,
  savedTitle,
  savedBody,
}: SessionSaveStateInput) {
  const noteIsReady = Boolean(activeSession && noteEntry)
  const sessionTitleValidationError = activeSession && !sessionTitle.trim()
    ? 'Session title is required.'
    : null
  const pendingRecoveredSummaryDecision = Boolean(
    latestNoteGenerationUndo?.kind === 'recovery-choice'
    && latestNoteGenerationUndo.entryId === noteEntry?.id,
  )
  const sessionHasPendingChanges = Boolean(
    pendingRecoveredSummaryDecision
    || (activeSession && sessionTitle !== savedTitle)
    || (noteEntry && (serializedNoteBody ?? serializeRichEditorDocument(noteBody)) !== savedBody),
  )
  const sessionSaveState = sessionTitleValidationError
    ? 'invalid' as const
    : busyAction === 'save-title' || busyAction === 'save-body'
      ? 'saving' as const
      : sessionHasPendingChanges
        ? 'unsaved' as const
        : 'saved' as const
  return {
    noteIsReady,
    sessionTitleValidationError,
    pendingRecoveredSummaryDecision,
    sessionHasPendingChanges,
    sessionSaveState,
  }
}
