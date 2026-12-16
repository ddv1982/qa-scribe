import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AlertTriangle, ArrowLeft, ChevronRight, Copy, Loader2, Sparkles, Trash2 } from 'lucide-react'
import { COPIED_FEEDBACK_MS } from '../app/copyActions'
import { ActionButton } from '../components/ActionButton'
import { CopyButton } from '../components/CopyButton'
import { Badge } from '../components/Badge'
import { StatePanel } from '../components/Common'
import { Dialog } from '../components/Dialog'
import { Segmented, type SegmentedOption } from '../components/Segmented'
import { writePlainClipboard } from '../editor/clipboardExport'
import { RichDocumentPreview } from '../editor/RichDocumentPreview'
import { testRunCaseDocument, testRunSummaryText } from '../testware/testRuns'
import { testRunReport } from '../testware/testRunReport'
import type { OpenTestRun } from '../testware/useTestRuns'
import type { CasePatch, EditableTestCase } from '../testware/caseSaveQueue'
import type { LogEvidenceSummary, TestCaseResult, TestRun, TestRunCase, TestRunSummary } from '../tauri'
import { formatDateTime, formatError } from '../ui/format'
import { TestRunLogEvidence } from './TestRunLogEvidence'
import { TestRunNotes } from './TestRunNotes'

type RecordedResult = Exclude<TestCaseResult, 'not_run'>

const resultOptions: ReadonlyArray<SegmentedOption<RecordedResult>> = [
  { value: 'passed', label: 'Passed', tone: 'success' },
  { value: 'failed', label: 'Failed', tone: 'danger' },
  { value: 'blocked', label: 'Blocked', tone: 'warning' },
]

const resultKeys: Record<string, RecordedResult> = { p: 'passed', f: 'failed', b: 'blocked' }

/**
 * A test run shows copied test cases with autosaved results and notes.
 */
export function TestRunView({ open, draftRuns, error, askAi, editsBlocked = false, onSelectRun, onBack, onDelete, onChangeCase, onReadSavedRun, onChangeEvidence, onCreateFinding, onOpenFinding }: {
  open: OpenTestRun
  /** The draft's test runs, newest first. */
  draftRuns: TestRunSummary[]
  error: string | null
  editsBlocked?: boolean
  onSelectRun: (runId: string) => void
  onBack: () => void
  onDelete: (runId: string) => Promise<boolean>
  /** Changes one field of a case; the other keeps its value, so a remark and a result never overwrite each other. */
  onChangeCase: (caseId: string, patch: CasePatch, completingImageRead?: boolean) => void
  onReadSavedRun?: (runId: string) => Promise<TestRun>
  onChangeEvidence?: (runId: string, change: (captures: LogEvidenceSummary[]) => LogEvidenceSummary[]) => void
  /** Starts a Finding from a failed case; without it no Create Finding is offered. */
  onCreateFinding?: (testCase: TestRunCase) => void
  /** Opens the Finding a case is linked to. */
  onOpenFinding?: (findingId: string) => void
  /** Ask AI on this test run; `expanded` while its panel is open. */
  askAi?: { expanded: boolean; onOpen: (runId: string, caseId?: string) => void | Promise<void> }
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const toggleRefs = useRef<Array<HTMLButtonElement | null>>([])
  const { run } = open
  const visibleEvidence = run?.logEvidence ?? []
  const cases = run?.cases ?? []
  const recorded = cases.filter((testCase) => testCase.result !== 'not_run').length

  function onCaseKeyDown(event: KeyboardEvent<HTMLElement>, index: number) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing
      || (event.target instanceof Element && event.target.closest('.test-run-notes'))) return
    const testCase = cases[index]
    const result = resultKeys[event.key.toLowerCase()]
    if (result && !editsBlocked) {
      event.preventDefault()
      onChangeCase(testCase.id, { result: testCase.result === result ? 'not_run' : result })
      return
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    const target = step ? toggleRefs.current[index + step] : null
    if (!target) return
    event.preventDefault()
    target.focus()
  }

  async function confirmDelete() {
    setDeleting(true)
    await onDelete(open.runId)
    setDeleting(false)
    // Closed either way: a failure shows in the error line above the cases, which the dialog would cover.
    setConfirmingDelete(false)
  }

  return (
    <article className="test-run">
      <header className="test-run-header">
        <div className="test-run-heading">
          <h2 className="record-title">{run?.draftTitle ?? draftRuns.find((summary) => summary.id === open.runId)?.draftTitle ?? 'Test run'}</h2>
          {run ? <p>Test run of {formatDateTime(run.createdAt)}</p> : null}
        </div>
        <div className="test-run-actions">
          {run ? <Badge>{recorded} of {cases.length} run</Badge> : null}
          {draftRuns.length > 1 ? (
            <label className="test-run-switch">
              <span>Test run</span>
              <select value={open.runId} onChange={(event) => onSelectRun(event.target.value)}>
                {draftRuns.map((summary) => <option key={summary.id} value={summary.id}>{testRunSummaryText(summary)}</option>)}
              </select>
            </label>
          ) : null}
          {run && askAi ? <ActionButton variant="secondary" className="ask-ai-trigger" icon={Sparkles} aria-expanded={askAi.expanded}
            onClick={() => void askAi.onOpen(run.id)}>Ask AI</ActionButton> : null}
          {run ? <CopyReportButton run={run} readSavedRun={onReadSavedRun} /> : null}
          {/* Kept together, so a narrow header never leaves the delete icon alone on a line. */}
          <span className="test-run-leave">
            <ActionButton variant="quiet" icon={ArrowLeft} onClick={onBack}>Back to test cases</ActionButton>
            <ActionButton variant="destructive-quiet" disabled={editsBlocked} iconOnly icon={Trash2} aria-label="Delete test run" tooltip="Delete test run" tooltipAlign="end"
              onClick={() => setConfirmingDelete(true)} />
          </span>
        </div>
      </header>
      {error ? <p className="field-error" role="alert">{error}</p> : null}
      {open.error ? (
        <StatePanel icon={AlertTriangle} title="Could not open the test run" description={open.error}
          action={{ label: 'Try again', onClick: () => onSelectRun(open.runId) }} />
      ) : !run ? (
        <StatePanel icon={Loader2} title="Opening test run" description="Reading its test cases and results." />
      ) : (
        <div className="test-run-cases">
          <p className="test-run-shortcuts">Shortcuts: <kbd>P</kbd> Pass · <kbd>F</kbd> Fail · <kbd>B</kbd> Block · <kbd>↑</kbd><kbd>↓</kbd> Navigate cases</p>
          {cases.map((testCase, index) => (
            <TestRunCaseRow key={testCase.id} testCase={testCase} editsBlocked={editsBlocked}
              finding={<CaseFinding testCase={testCase} onCreateFinding={onCreateFinding} onOpenFinding={onOpenFinding} />}
              group={testCase.groupTitle && testCase.groupTitle !== cases[index - 1]?.groupTitle ? testCase.groupTitle : null}
              toggleRef={(element) => { toggleRefs.current[index] = element }}
              onKeyDown={(event) => onCaseKeyDown(event, index)}
              onAskAi={askAi ? () => void askAi.onOpen(run.id, testCase.id) : undefined}
              logEvidence={<TestRunLogEvidence caseId={testCase.id} disabled={editsBlocked}
                captures={visibleEvidence.filter((capture) => capture.caseId === testCase.id)}
                onCapture={(capture) => onChangeEvidence?.(open.runId, previous => [...previous, capture])}
                onDetach={(captureId) => onChangeEvidence?.(open.runId, previous => previous.filter(capture => capture.id !== captureId))} />}
              onChangeCase={onChangeCase} />
          ))}
        </div>
      )}
      {confirmingDelete ? (
        <Dialog
          title="Delete this test run?"
          className="test-run-delete-dialog"
          description={<><p>Its results and result notes will be permanently removed.</p><p className="test-run-delete-retained">Your test cases will stay.</p></>}
          initialFocus={cancelRef}
          onCancel={() => { if (!deleting) setConfirmingDelete(false) }}
          actions={<>
            <ActionButton ref={cancelRef} disabled={deleting} onClick={() => setConfirmingDelete(false)}>Cancel</ActionButton>
            <ActionButton variant="destructive-confirmation" icon={Trash2} loading={deleting} onClick={() => void confirmDelete()}>Delete test run</ActionButton>
          </>}
        />
      ) : null}
    </article>
  )
}

/** Copies the test run as plain text, and says Copied for a moment like the other Copy buttons. */
function CopyReportButton({ run, readSavedRun }: { run: TestRun; readSavedRun?: (runId: string) => Promise<TestRun> }) {
  const [copied, setCopied] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const timer = useRef<number | null>(null)
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current) }, [])

  async function copy() {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    setFailure(null)
    try {
      const saved = readSavedRun ? await readSavedRun(run.id) : run
      await writePlainClipboard(testRunReport(saved))
      setCopied(true)
      timer.current = window.setTimeout(() => {
        timer.current = null
        setCopied(false)
      }, COPIED_FEEDBACK_MS)
    } catch (cause) {
      setCopied(false)
      setFailure(formatError(cause))
    }
  }

  return <>
    <CopyButton icon={Copy} label="Copy report" copiedLabel="Report copied" tooltip="Copy report" copied={copied} onCopy={() => void copy()} />
    <span className="sr-only" role="status">{copied ? 'Report copied' : ''}</span>
    {failure ? <span className="copy-error" role="alert">Copy failed: {failure}</span> : null}
  </>
}

function TestRunCaseRow({ onAskAi, editsBlocked, testCase, group, finding, logEvidence, toggleRef, onKeyDown, onChangeCase }: {
  testCase: EditableTestCase
  onAskAi?: () => void
  editsBlocked: boolean
  group: string | null
  /** What follows the remark: the linked Finding, or Create Finding for a failed case. */
  finding: ReactNode
  logEvidence: ReactNode
  toggleRef: (element: HTMLButtonElement | null) => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  onChangeCase: (caseId: string, patch: CasePatch, completingImageRead?: boolean) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const document = useMemo(() => expanded ? testRunCaseDocument(testCase) : null, [expanded, testCase])
  const { id, title, result } = testCase
  return <>
    {group ? <h3 className="test-run-group">{group}</h3> : null}
    <section className="test-run-case" aria-label={title} onKeyDown={onKeyDown}>
      <button ref={toggleRef} type="button" className="test-run-case-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <ChevronRight size={16} className="disclosure-chevron" aria-hidden="true" />
        <span>{title}</span>
      </button>
      <Segmented disabled={editsBlocked} label={`Result for ${title}`} allowDeselect options={resultOptions}
        value={result === 'not_run' ? null : result}
        onChange={(next) => onChangeCase(id, { result: next ?? 'not_run' })} />
      <div className="test-run-outcome">
        {testCase.resultSaveFailed ? <>
          <p className="field-error" role="alert">Could not save the Result for {title}.</p>
          <ActionButton variant="quiet" disabled={editsBlocked} aria-label={`Keep saved result for ${title}`}
            onClick={() => onChangeCase(id, { result })}>Keep saved result</ActionButton>
        </> : null}
        <TestRunNotes testCase={testCase} readOnly={editsBlocked} onChange={(patch, imageRead) => onChangeCase(id, patch, imageRead)} />
        {finding}
        {logEvidence}
        {onAskAi ? <ActionButton variant="quiet" className="ask-ai-trigger" icon={Sparkles} aria-label={`Ask AI about this case: ${title}`} onClick={onAskAi}>Ask AI about this case</ActionButton> : null}
      </div>
      {document ? (
        <div className="test-run-case-body">
          <RichDocumentPreview value={document} ariaLabel={`${title} test case`} />
        </div>
      ) : null}
    </section>
  </>
}

/**
 * For a failed case: the Finding it is linked to, as a quiet line that opens it, or Create Finding
 * when it has none.
 */
function CaseFinding({ testCase, onCreateFinding, onOpenFinding }: {
  testCase: EditableTestCase
  onCreateFinding?: (testCase: TestRunCase) => void
  onOpenFinding?: (findingId: string) => void
}) {
  if (testCase.result !== 'failed') return null
  const { findingId, findingTitle } = testCase
  if (findingId) return <button type="button" className="test-run-finding" onClick={() => onOpenFinding?.(findingId)}>Finding: {findingTitle}</button>
  return onCreateFinding ? <ActionButton variant="secondary" disabled={Boolean(testCase.notesSave)} onClick={() => onCreateFinding(testCase)}>Create Finding</ActionButton> : null
}
