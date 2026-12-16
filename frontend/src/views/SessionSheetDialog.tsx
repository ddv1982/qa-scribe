import { useId, useRef, useState } from 'react'
import { ActionButton } from '../components/ActionButton'
import { Badge } from '../components/Badge'
import { Dialog } from '../components/Dialog'
import { Field } from '../components/Field'
import type { Session, AppSettings, JiraSnapshot } from '../tauri'
import { JiraReview } from '../jira/JiraReview'
import { versionEditedCriteria, jiraTitle, jiraReference, type JiraIntent } from '../jira/requirements'
import { ACCEPTANCE_CRITERIA_MAX_LENGTH, normalizeCriteria, parseCriteria } from '../testware/acceptanceCriteria'
import { formatError } from '../ui/format'

/** The Session fields the sheet edits. The charter is stored as Objective Notes. */
export type SessionSheetPatch = Pick<Session,
  'objectiveNotes' | 'relatedReference' | 'acceptanceCriteria' | 'timeboxMinutes' | 'debriefNotes' | 'testingPercent' | 'bugPercent' | 'setupPercent'> & { title?: string; jiraSnapshot?: JiraSnapshot | null; expectedSheetVersion?: string }

type SheetValues = {
  charter: string
  reference: string
  criteria: string
  timebox: string
  debrief: string
  testing: string
  bug: string
  setup: string
}

const text = (value: string | null | undefined) => value ?? ''
const number = (value: number | null | undefined) => typeof value === 'number' ? String(value) : ''
const cleared = (value: string) => value.trim() || null
const wholeNumber = (value: string) => /^\d+$/.test(value.trim()) ? Number(value.trim()) : null

function hasDebrief(session: Session): boolean {
  return Boolean(session.debriefNotes) || typeof session.testingPercent === 'number'
}

function hasSessionSheet(session: Session): boolean {
  return Boolean(session.objectiveNotes || session.relatedReference || session.acceptanceCriteria)
    || typeof session.timeboxMinutes === 'number' || hasDebrief(session)
}

type SheetErrorField = 'criteria' | 'timebox' | 'split'

/** Turns the form into a patch, or explains the first problem. Blank fields clear. */
function sheetPatch(values: SheetValues, snapshot?: JiraSnapshot | null): { patch: SessionSheetPatch } | { error: string; field: SheetErrorField } {
  const acceptanceCriteria = normalizeCriteria(values.criteria, snapshot?.retired, snapshot?.bindings.map(b => b.id))
  if ([...acceptanceCriteria].length > ACCEPTANCE_CRITERIA_MAX_LENGTH) {
    return { error: `Acceptance criteria must be at most ${ACCEPTANCE_CRITERIA_MAX_LENGTH} characters.`, field: 'criteria' }
  }
  let timeboxMinutes: number | null = null
  if (values.timebox.trim()) {
    timeboxMinutes = wholeNumber(values.timebox)
    if (timeboxMinutes === null || timeboxMinutes < 1 || timeboxMinutes > 1440) {
      return { error: 'Timebox must be a whole number of minutes from 1 to 1440.', field: 'timebox' }
    }
  }
  const split = [values.testing, values.bug, values.setup]
  const filled = split.filter((value) => value.trim()).length
  let percents: (number | null)[] = [null, null, null]
  if (filled > 0) {
    if (filled < 3) return { error: 'Fill in all three percentages, or leave all three empty.', field: 'split' }
    percents = split.map(wholeNumber)
    if (percents.some((percent) => percent === null || percent > 100)) {
      return { error: 'Each percentage must be a whole number from 0 to 100.', field: 'split' }
    }
    if (percents.reduce<number>((sum, percent) => sum + (percent ?? 0), 0) !== 100) {
      return { error: 'The three percentages must add up to 100.', field: 'split' }
    }
  }
  const [testingPercent, bugPercent, setupPercent] = percents
  return {
    patch: {
      objectiveNotes: cleared(values.charter),
      relatedReference: cleared(values.reference),
      acceptanceCriteria: acceptanceCriteria || null,
      timeboxMinutes,
      debriefNotes: cleared(values.debrief),
      testingPercent,
      bugPercent,
      setupPercent,
    },
  }
}

/** The Session sheet: an optional charter, reference, timebox and debrief, saved explicitly. */
export function SessionSheetDialog({ session, onSave, onCancel, jira, settings = null }: {
  jira?: JiraIntent | null
  settings?: AppSettings | null
  session: Session
  /** Persists the patch. Rejects to keep the dialog open with the error. */
  onSave: (patch: SessionSheetPatch, generate?: boolean) => Promise<void>
  onCancel: () => void
}) {
  const [request, setRequest] = useState(jira)
  const [original] = useState(session)
  const [values, setValues] = useState<SheetValues>(() => ({
    charter: text(session.objectiveNotes),
    reference: text(session.relatedReference) || jira?.reference || '',
    criteria: text(session.acceptanceCriteria),
    timebox: number(session.timeboxMinutes),
    debrief: text(session.debriefNotes),
    testing: number(session.testingPercent),
    bug: number(session.bugPercent),
    setup: number(session.setupPercent),
  }))
  const [error, setError] = useState<{ message: string; field?: SheetErrorField } | null>(null)
  const [saving, setSaving] = useState(false)
  const charterRef = useRef<HTMLTextAreaElement>(null)
  const formId = useId()
  const splitHintId = useId()
  const bind = (key: keyof SheetValues) => ({
    value: values[key],
    // The patch is captured when Save starts, so later typing would be lost.
    disabled: saving,
    onChange: (event: { target: { value: string } }) => setValues((current) => ({ ...current, [key]: event.target.value })),
  })
  const percentInput = (key: 'testing' | 'bug' | 'setup') => (
    <input type="number" inputMode="numeric" min={0} max={100} aria-describedby={splitHintId} aria-invalid={error?.field === 'split' ? true : undefined} {...bind(key)} />
  )

  async function save() {
    const result = sheetPatch(values, original.jiraSnapshot)
    if ('error' in result) {
      setError({ message: result.error, field: result.field })
      return
    }
    setError(null)
    setSaving(true)
    try {
      if (original.jiraSnapshot && result.patch.relatedReference !== original.relatedReference) {
        throw new Error('This reference belongs to the saved Jira review. Start a new Session for another story.')
      }
      await onSave(original.jiraSnapshot ? { ...result.patch, ...versionEditedCriteria(original.jiraSnapshot, result.patch.acceptanceCriteria ?? ''), expectedSheetVersion: original.updatedAt } : result.patch)
    } catch (cause) {
      setError({ message: formatError(cause) })
      setSaving(false)
    }
  }

  if (request) return <JiraReview session={original} criteria={values.criteria} initial={request} settings={settings}
    onBack={() => setRequest(null)}
    onApply={async (snapshot, criteria, generate) => {
      const result = sheetPatch({ ...values, reference: snapshot.story.url, criteria }, snapshot)
      if ('error' in result) throw new Error(result.error)
      const title = jiraTitle(original, snapshot.story)
      await onSave({ ...result.patch, ...(title ? { title } : {}),  ...versionEditedCriteria(snapshot, result.patch.acceptanceCriteria ?? ''), expectedSheetVersion: original.updatedAt }, generate)
    }} />

  return (
    <Dialog
      className="session-sheet-dialog"
      title="Session sheet"
      description={<p>Optional. State what this Session explores, and wrap it up when you finish.</p>}
      initialFocus={charterRef}
      onCancel={onCancel}
      actions={<>
        <ActionButton variant="secondary" disabled={saving} onClick={onCancel}>Cancel</ActionButton>
        <ActionButton variant="primary" type="submit" form={formId} disabled={saving}>{saving ? 'Saving' : 'Save'}</ActionButton>
      </>}
    >
      <form id={formId} className="session-sheet-body" noValidate onSubmit={(event) => { event.preventDefault(); void save() }}>
        {/* Field's label wraps its hint too, so the charter names its control explicitly. */}
        <Field label="Charter" hint="What this Session sets out to explore.">
          <textarea ref={charterRef} aria-label="Charter" rows={2} placeholder="Explore … to find …" {...bind('charter')} />
        </Field>
        <Field label="Ticket or reference">
          <input type="text" readOnly={Boolean(original.jiraSnapshot)} placeholder="Issue ID or URL" {...bind('reference')} />
        </Field>
        <ActionButton variant="quiet" disabled={saving} onClick={() => setRequest({
          reference: original.jiraSnapshot?.story.url ?? jiraReference(values.reference) ?? values.reference,
          focus: original.jiraSnapshot?.story.focus ?? '',
        })}>{original.jiraSnapshot ? 'Update from Jira' : 'Import Jira story'}</ActionButton>
        <Field label="Acceptance criteria" hint={original.jiraSnapshot ? "One per line. Changing imported wording assigns a new ID so older tests are flagged." : "One per line. Lines without an id are numbered AC-1, AC-2, … when you save."}>
          <textarea aria-label="Acceptance criteria" aria-invalid={error?.field === 'criteria' ? true : undefined} rows={3} placeholder="AC-1 Empty street shows an error" {...bind('criteria')} />
        </Field>
        <Field label="Timebox (minutes)">
          <input type="number" inputMode="numeric" min={1} max={1440} aria-invalid={error?.field === 'timebox' ? true : undefined} placeholder="45" {...bind('timebox')} />
        </Field>
        <fieldset className="session-sheet-debrief">
          <legend>Debrief</legend>
          <div className="session-sheet-body">
            <Field label="Debrief notes">
              <textarea rows={2} placeholder="What you covered, what is left, and what got in the way." {...bind('debrief')} />
            </Field>
            <div className="session-sheet-split">
              <Field label="Testing %">{percentInput('testing')}</Field>
              <Field label="Bug investigation %">{percentInput('bug')}</Field>
              <Field label="Setup %">{percentInput('setup')}</Field>
            </div>
            <p className="field-description" id={splitHintId}>The three add up to 100. Leave all empty to skip.</p>
          </div>
        </fieldset>
      </form>
      {error ? <p className="field-error" role="alert">{error.message}</p> : null}
    </Dialog>
  )
}

/** One quiet row under the Session title. It renders nothing while the sheet is empty. */
export function SessionSheetRow({ session, onOpen }: { session: Session; onOpen: () => void }) {
  if (!hasSessionSheet(session)) return null
  const criteriaCount = parseCriteria(session.acceptanceCriteria).length
  return (
    <button type="button" className="session-sheet-row" aria-label="Edit Session sheet" onClick={onOpen}>
      {session.objectiveNotes ? <span className="session-sheet-charter">{session.objectiveNotes}</span> : null}
      {typeof session.timeboxMinutes === 'number' ? <Badge>{session.timeboxMinutes} min</Badge> : null}
      {session.relatedReference ? <Badge><span className="session-sheet-reference" title={session.relatedReference}>{session.jiraSnapshot?.story.key ?? session.relatedReference}</span></Badge> : null}
      {criteriaCount > 0 ? <Badge>{criteriaCount} {criteriaCount === 1 ? 'criterion' : 'criteria'}</Badge> : null}
      {hasDebrief(session) ? <Badge>Debriefed</Badge> : null}
    </button>
  )
}
