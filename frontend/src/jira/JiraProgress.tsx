import { ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { commands, type JiraDepth, type JiraPhase, type JiraProgress, type JiraStory } from '../bindings'
import { ActionButton } from '../components/ActionButton'
import { Field } from '../components/Field'

export function ImportDepth({ value, onChange, disabled, label = 'Import depth' }: {
  value: JiraDepth; onChange: (value: JiraDepth) => void; disabled?: boolean; label?: string
}) {
  return <Field label={label}>
    <select value={value} disabled={disabled} onChange={event => onChange(event.target.value as JiraDepth)}>
      <option value="quick">Quick · Story only</option>
      <option value="standard">Standard · Story and direct context</option>
      <option value="thorough">Thorough · Extended context</option>
    </select>
  </Field>
}

const seconds = (ms: number) => ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s'

function Phase({ phase }: { phase: JiraPhase }) {
  const tokens = [
    [phase.inputTokens, 'input'], [phase.outputTokens, 'output'], [phase.cacheReadTokens, 'cache read'], [phase.cacheWriteTokens, 'cache write'],
  ] as const
  const reported = tokens.flatMap(([n, label]) => n == null ? [] : [n.toLocaleString() + ' ' + label])
  return <li>{phase.name} · {seconds(phase.elapsedMs)}
    <small>{reported.length ? reported.join(' · ') : 'Token usage unavailable'}</small>
  </li>
}

export function ImportUsage({ story }: { story: JiraStory }) {
  const report = story.report
  if (!report) return null
  return <details className="jira-usage">
    <summary><ChevronRight size={14} className="disclosure-chevron" />Import details · {report.depth} · {seconds(report.phases.reduce((n, p) => n + p.elapsedMs, 0))} in provider calls</summary>
    <ul>{report.phases.map((p, index) => <Phase key={index} phase={p} />)}
      {report.details.map((detail, index) => <li key={index}>{detail}</li>)}</ul>
    <small>Tokens as reported by the provider. Cached tokens may already be included in input.</small>
  </details>
}

export function ReadingStory({ progress }: { progress: JiraProgress | null }) {
  const [start] = useState(Date.now)
  const [elapsed, setElapsed] = useState(0)
  const [skipping, setSkipping] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [start])
  return <div className="jira-usage">
    <strong role="status">{progress?.stage ?? 'Preparing import'}…</strong> <span>{elapsed} s</span>
    {progress?.completed.length ? <ul>
      {progress.completed.map(p => <Phase key={p.name} phase={p} />)}
      {progress.details.map(d => <li key={d}>{d}</li>)}
    </ul> : null}
    {progress?.optional ? <ActionButton variant="quiet" disabled={skipping} onClick={() => {
      setSkipping(true)
      setError(false)
      void commands.skipJiraSources(progress.jobId).catch(() => { setSkipping(false); setError(true) })
    }}>{skipping ? 'Skipping…' : 'Skip optional sources'}</ActionButton> : null}
    {error && progress?.optional ? <p role="alert">Could not skip this lookup. You can still cancel the import.</p> : null}
  </div>
}
