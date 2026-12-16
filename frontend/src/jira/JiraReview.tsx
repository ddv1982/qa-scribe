import { useEffect, useRef, useState } from 'react'
import { Channel } from '@tauri-apps/api/core'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { commands, JIRA_DEFAULTS, type AppSettings, type JiraDepth, type JiraProgress, type JiraAttachment, type JiraPointKind, type JiraSnapshot, type JiraStory, type Session } from '../bindings'
import { ActionButton } from '../components/ActionButton'
import { Dialog } from '../components/Dialog'
import { Field } from '../components/Field'
import { formatError } from '../ui/format'
import { applyReview, jiraIntent, jiraReference, ready, reviewRows, type JiraIntent, type ReviewRow } from './requirements'
import { addSource } from './coverage'
import { Citation, Sources } from './JiraNote'
import { ImportDepth, ImportUsage, ReadingStory } from './JiraProgress'
import './jira.css'

const kinds: Record<JiraPointKind, string> = {
  acceptance: 'Acceptance criterion', requirement: 'Business rule', question: 'Open question',
  precondition: 'Precondition', testData: 'Test data', dependency: 'Dependency',
  context: 'Context', exclusion: 'Out of scope', idea: 'Exploratory idea',
}

type Props = {
  session: Session
  initial: JiraIntent
  criteria: string
  settings: AppSettings | null
  onBack: () => void
  onApply: (snapshot: JiraSnapshot, criteria: string, generate: boolean) => Promise<void>
}

export function JiraReview({ session, initial, criteria, settings, onBack, onApply }: Props) {
  const prior = session.jiraSnapshot ?? null
  const [reference, setReference] = useState(initial.reference || prior?.story.url || '')
  const [focus, setFocus] = useState(initial.focus || prior?.story.focus || '')
  const [files, setFiles] = useState<File[]>([])
  const [story, setStory] = useState<JiraStory | null>(null)
  const [supplement, setSupplement] = useState(false)
  const [rows, setRows] = useState<ReviewRow[]>([])
  const [busy, setBusy] = useState<'reading' | 'saving' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const current = useRef<AbortController | null>(null)
  const preferences = settings?.jiraImport ?? JIRA_DEFAULTS
  const [depth, setDepth] = useState<JiraDepth>(prior?.story.report?.depth ?? preferences.depth ?? 'standard')
  const [progress, setProgress] = useState<JiraProgress | null>(null)
  const provider = settings?.selectedAiProvider
  const unavailable = !settings?.generationReadSources?.includes('jira') ? 'Enable Jira issues under Settings → Generate may read, then save Settings.'
    : provider === 'copilot_cli' ? 'Choose Claude Code or Codex in Settings to read Jira. Copilot can generate from approved requirements.' : null
  const normalized = jiraIntent(reference, 'import')?.reference || null
  const differentStory = !!prior && !!normalized && normalized !== prior.story.url && normalized !== prior.story.key
  const target = differentStory ? null : prior?.story.url ?? normalized
  const selected = rows.filter(row => row.action === 'keep' || row.action === 'use').length

  useEffect(() => () => current.current?.abort(), [])
  function leave() {
    if (busy === 'saving') return
    current.current?.abort()
    if (busy === 'reading' && story) {
      current.current = null
      setBusy(null)
      return
    }
    onBack()
  }

  function changeOptions() {
    setStory(null)
    setRows([])
    setSupplement(false)
    setError(null)
  }

  const retry = (source: string) => { void read(source) }

  async function read(retrySource?: string) {
    if (!target || unavailable || busy) return
    if (current.current) return
    const request = new AbortController()
    current.current = request
    setProgress(null)
    bodyRef.current?.scrollTo?.(0, 0)
    setBusy('reading')
    setError(null)
    try {
      const base = retrySource ? story ?? prior?.story : null
      const selectedFiles = base ? [] : files
      if (selectedFiles.length > 4 || selectedFiles.some(file => file.size > 16000 || !/\.(txt|csv|md|json)$/i.test(file.name))) throw new Error('Choose up to four text, Markdown, JSON or CSV files of 16 KB each.')
      const attachments: JiraAttachment[] = await Promise.all(selectedFiles.map(async file => ({ name: file.name, text: await file.text() })))
      if (request.signal.aborted) return
      const started = new Channel<JiraProgress>()
      let registered = false
      started.onmessage = status => {
        if (!request.signal.aborted && current.current === request) setProgress(status)
        if (registered) return
        registered = true
        const { jobId } = status
        const cancel = () => { void commands.cancelAiActionJob(jobId).catch(() => undefined) }
        if (request.signal.aborted) cancel()
        else request.signal.addEventListener('abort', cancel, { once: true })
      }
      const result = await commands.readJiraStory({
        sessionId: session.id, reference: base?.url ?? target, focus: base?.focus ?? focus, attachments, depth, retrySource,
      }, started)
      if (request.signal.aborted) return
      if (prior && result.url !== prior.story.url) throw new Error('This Session already has another Jira story. Import this one in a new Session.')
      if (base && retrySource) {
        const merged = addSource(base, retrySource, result)
        // When adding to a saved review, existing bindings and retirement history
        // stay untouched. Only offer the new evidence for approval.
        const append = !story || supplement
        const fresh = reviewRows(merged, append && prior ? { ...prior, bindings: [] } : prior, criteria)
        const next = append ? fresh.filter(row => row.index >= (prior?.story.points.length ?? 0)) : fresh
        setRows(next.map(row => rows.find(old => old.index === row.index && old.oldId === row.oldId) ?? row))
        setSupplement(append)
        setStory(merged)
      } else {
        setRows(reviewRows(result, prior, criteria))
        setSupplement(false)
        setStory(result)
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(formatError(cause))
    } finally {
      if (current.current === request) current.current = null
      if (!request.signal.aborted) setBusy(null)
    }
  }

  async function save(generate: boolean) {
    if (!story || busy) return
    setBusy('saving')
    setError(null)
    try {
      const result = applyReview(story, prior, criteria, rows, supplement)
      await onApply(result.snapshot, result.criteria, generate)
    } catch (cause) {
      setError(formatError(cause))
      setBusy(null)
    }
  }

  const sources = ['Description and acceptance fields', depth !== 'quick' && preferences.comments && (depth === 'standard' ? 'up to 20 comments' : 'up to 100 comments'),
    depth !== 'quick' && preferences.subtasks && 'subtasks', depth === 'thorough' && preferences.linkedIssues && 'parent and linked issues',
    depth !== 'quick' && preferences.confluence && settings?.generationReadSources?.includes('confluence') && 'direct Confluence links'].filter(Boolean).join(', ')
  return <Dialog title={story ? `${story.key} · ${story.title}` : prior ? 'Update from Jira' : 'Import Jira story'}
    className="jira-review" initialFocus="title" onCancel={leave}
    actions={<>
      <ActionButton variant="quiet" disabled={busy === 'saving'} onClick={leave}>{busy === 'reading' ? story ? 'Cancel retry' : 'Cancel import' : 'Back to sheet'}</ActionButton>
      {story ? <>
        <ActionButton disabled={busy !== null} onClick={() => void save(false)}>Apply to Note</ActionButton>
        <ActionButton variant="primary" disabled={busy !== null || !selected} onClick={() => void save(true)}>Apply &amp; prepare tests</ActionButton>
      </> : <ActionButton variant="primary" icon={RefreshCw} loading={busy === 'reading'} disabled={Boolean(unavailable) || !target}
        onClick={() => void read()}>{busy === 'reading' ? 'Reading story…' : 'Extract requirements'}</ActionButton>}
    </>}>
    <div ref={bodyRef} className="jira-body" key={story?.retrievedAt ?? 'start'}>
      {busy === 'reading' ? <ReadingStory progress={progress} /> : null}
      {error ? <p role="alert" className="field-error">{error}</p> : null}
      {story ? <>
        <p className="jira-summary">{story.goal}<small>{story.url} · Read {new Date(story.retrievedAt).toLocaleString()}</small></p>
        <Sources story={story} retry={retry} disabled={!!busy} />
        <ImportUsage story={story} />
        <p className="field-description">Applying updates the Jira section and Session sheet. Your own notes, screenshots and custom title stay intact.</p>
        {story.updated ? <p className="field-description">Last updated in Jira · {story.updated}</p> : null}
        {story.warnings.map((warning, index) => <p className="inline-message advisory" key={index}>{warning}</p>)}
        <h3>{supplement ? 'Additional requirements' : 'Requirements'} · {selected} selected</h3>
        {supplement ? <p>Existing criteria stay unchanged. Review the additional evidence before applying.</p> : null}
        {prior && !supplement ? <p className="field-description">{rows.filter(r => r.status === 'new').length} new · {rows.filter(r => r.status === 'changed').length} changed · {rows.filter(r => r.status === 'removed').length} missing</p> : null}
        {prior && !supplement ? <p className="field-description">Keep local edits or replace them. Replacements get new IDs and flag older test cases for review.</p> : null}
        {session.relatedReference && !prior && jiraReference(session.relatedReference) !== story.key && jiraReference(session.relatedReference) !== story.url ?
          <p className="inline-message advisory">Applying will replace the current reference “{session.relatedReference}”.</p> : null}
        {!rows.length ? <p role="status">No testable requirements were found. You can still add the story and its sources to your Note.</p> : null}
        {rows.map((row, i) => <Requirement key={i} story={story} row={row} disabled={busy !== null}
          update={patch => setRows(before => before.map((r, n) => n === i ? { ...r, ...patch } : r))} />)}
        <StoryContext story={story} />
        <ActionButton variant="quiet" disabled={!!busy} onClick={changeOptions}>Change import options</ActionButton>
      </> : <>
        <Field label="Jira issue key or link"><input value={reference} disabled={!!busy || !!prior} onChange={event => { setReference(event.target.value); setError(null) }} placeholder="SHOP-412 or https://…atlassian.net/browse/SHOP-412" /></Field>
        {normalized && !jiraReference(reference) ? <p className="field-description">Using {normalized}</p> : null}
        {reference && !normalized ? <p className="field-error" role="alert">Use one issue key or an HTTPS Jira Cloud browse link.</p> : null}
        {differentStory ? <p className="field-error" role="alert">This Session is linked to {prior?.story.key}. Start a new Session for another story.</p> : null}
        <Field label="Testing focus (optional)"><textarea value={focus} maxLength={1000} disabled={!!busy} rows={2} placeholder="Focus on negative cases and boundary values" onChange={event => setFocus(event.target.value)} /></Field>
        <ImportDepth value={depth} onChange={setDepth} disabled={!!busy} />
        <p className="field-description">{sources}. Change sources in Settings → Jira story requirements.</p>
        <details><summary><ChevronRight size={14} className="disclosure-chevron" />Include local copies of Jira attachments</summary>
          <p>Only select matching text files you want to send to the provider. Up to four files, 16 KB each. QA Scribe checks the filenames against Jira, not the contents.</p>
          <input key={files.length} type="file" aria-label="Local Jira text attachments" multiple disabled={!!busy} accept=".txt,.md,.csv,.json" onChange={event => setFiles(Array.from(event.target.files ?? []))} />
        </details>
        {files.length ? <p>{files.map(file => file.name).join(', ')} <ActionButton variant="quiet" disabled={!!busy} onClick={() => setFiles([])}>Clear files</ActionButton></p> : null}
        <p className="field-description">Uses the saved provider ({provider === 'claude_code' ? 'Claude Code' : provider === 'copilot_cli' ? 'Copilot' : 'Codex'}). Jira is read-only. Applying also saves the Session sheet.</p>
        {unavailable ? <p role="alert" className="inline-message advisory">{unavailable}</p> : null}
        {prior ? <details><summary><ChevronRight className="disclosure-chevron" size={14} />Saved review · {new Date(prior.story.retrievedAt).toLocaleString()}</summary>
          <p>{prior.story.goal}</p>
          {prior.story.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
          {prior.bindings.map(b => <p key={b.id}>{b.id} · {b.approved}<br /><small>{prior.story.points[b.point].source} · “{prior.story.points[b.point].quote}”</small></p>)}
          <StoryContext story={prior.story} />
          <Sources story={prior.story} retry={retry} disabled={!!busy || !!unavailable || !target || depth === 'quick'} />
          <ImportUsage story={prior.story} />
        </details> : null}
      </>}
    </div>
  </Dialog>
}

function Requirement({ story, row, disabled, update }: { story: JiraStory; row: ReviewRow; disabled: boolean; update: (patch: Partial<ReviewRow>) => void }) {
  const point = story.points[row.index]
  const label = row.oldId ?? `Requirement ${row.index + 1}`
  return <div className="jira-requirement">
    {row.oldId ? <>
      <strong>{label} · {row.status === 'removed' ? 'Missing from this read' : row.status}{row.edited ? ' · edited locally' : ''}</strong>
      <p>{row.local ?? 'Removed locally'}</p>
      {row.status === 'changed' ? <p>Jira now says {point.text}</p> : null}
      <Field label={`Decision for ${label}`}><select value={row.action} disabled={disabled} onChange={e => update({ action: e.target.value as ReviewRow['action'] })}>
        {row.local !== undefined ? <option value="keep">Keep current wording and ID</option> : <option value="skip">Keep removed</option>}
        {point ? <option value="use">Use Jira wording or edit replacement</option> : null}
        {row.local !== undefined ? <option value="remove">Remove from criteria</option> : null}
      </select></Field>
    </> : <label className="read-source-option"><input type="checkbox" checked={row.action === 'use'} disabled={disabled}
      onChange={e => update({ action: e.target.checked ? 'use' : 'skip' })} />{kinds[point.kind]}{row.action === 'skip' ? ` · ${point.text}` : ''}</label>}
    {row.action === 'use' ? <Field label={<span className="sr-only">{`Wording for ${label}`}</span>}><textarea rows={2} value={row.text} disabled={disabled} maxLength={1000} onChange={e => update({ text: e.target.value })} /></Field> : null}
    {point ? <Citation story={story} point={point} /> : null}
  </div>
}

function StoryContext({ story }: { story: JiraStory }) {
  return <>{story.points.map((point, index) => ready(point) ? null : <div className="jira-context" data-kind={point.kind} key={index}>
    <strong>{kinds[point.kind]}</strong>
    <p>{point.text}</p>
    <Citation story={story} point={point} />
  </div>)}</>
}
