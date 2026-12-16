import { useState } from 'react'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { commands, type JiraPoint, type JiraStory } from '../bindings'
import { sourceInfo, type Note } from './note'
import { ActionButton } from '../components/ActionButton'
import { sourceCoverage } from './coverage'
import { ImportUsage } from './JiraProgress'
import './jira.css'

export function SourceLink({ story, source, caption }: { story: JiraStory; source: string; caption?: string }) {
  const { label, url, wiki, hint } = sourceInfo(story, source)
  const [failed, setFailed] = useState(false)
  if (!url) return <span>{label}</span>
  return <span className="jira-link">
    <a href={url} target="_blank" rel="noopener noreferrer" title={wiki ? 'Open in Confluence' : 'Open in Jira'}
      onClick={event => {
        event.preventDefault()
        void commands.openJiraSource(url).catch(() => setFailed(true))
      }}>{caption ?? label} <ArrowUpRight size={13} aria-hidden="true" /></a>
    {hint ? <small>{hint}</small> : null}
    {failed ? <small role="alert">Could not open the browser. Copy this link: {url}</small> : null}
  </span>
}

function supporting(story: JiraStory, point: JiraPoint) {
  return [point.source, ...Object.entries(story.report?.duplicates ?? {}).filter(([, original]) => original === point.source).map(([name]) => name)]
}

export function Citation({ story, point }: { story: JiraStory; point: JiraPoint }) {
  const sources = supporting(story, point)
  return <details className="jira-citation">
    <summary><ChevronRight size={13} className="disclosure-chevron" />{sourceInfo(story, point.source).label}{sources.length > 1 ? ' +' + (sources.length - 1) : ''}</summary>
    <div>“{point.quote}”</div>
    {sources.map(name => <SourceLink key={name} story={story} source={name} />)}
  </details>
}

export function Sources({ story, points = story.points, retry, disabled }: {
  story: JiraStory; points?: JiraPoint[]; retry?: (source: string) => void; disabled?: boolean
}) {
  const rows = sourceCoverage(story, points)
  const cited = rows.filter(r => r.used && story.sources.includes(r.source)).length
  const partial = rows.filter(r => r.state === 'partial').length
  const missing = story.report?.unavailable.length ?? 0
  return <details className="jira-sources">
    <summary><ChevronRight size={14} className="disclosure-chevron" />Source coverage · {story.sources.length} included · {cited} cited
      {partial ? <span className="jira-caution"> · {partial} partial</span> : null}
      {missing ? <span className="jira-caution"> · {missing} missing</span> : null}
    </summary>
    {retry && rows.some(r => r.retry) ? <small>Retry verifies the story link and analyzes only the missing source. Your selections stay in place.</small> : null}
    {rows.map(row => <div key={row.source} className="jira-source-row">
      <div><SourceLink story={story} source={row.source} />
        <small className={row.state ? 'jira-caution' : undefined}>{row.status}{story.sources.includes(row.source) ? row.used ? ' · Cited' : ' · Not cited' : ''}</small>
      </div>
      {row.retry && retry ? <ActionButton variant="quiet" disabled={disabled}
        aria-label={'Retry ' + sourceInfo(story, row.source).label} onClick={() => retry(row.source)}>Retry</ActionButton> : null}
    </div>)}
    {!retry && rows.some(r => r.retry) ? <small>To retry a missing source, open Update from Jira → Saved review.</small> : null}
    {!retry && story.warnings.map((w, i) => <p className="jira-caution" key={i}>{w}</p>)}
  </details>
}

// The saved snapshot is the managed part of the Note. It is composed for
// display and export only, never duplicated in the free-text editor or AI input.
export function JiraNote({ note }: { note: Note }) {
  const { story, sections } = note
  return <section className="jira-note" aria-label="Imported Jira story">
    {note.showTitle ? <h3>{story.title}</h3> : null}
    <div className="jira-intro">
      <p>{story.goal}</p>
      <SourceLink story={story} source={story.key} caption="Open in Jira" />
    </div>
    {story.report?.description ? <details className="jira-description">
      <summary><ChevronRight size={14} className="disclosure-chevron" />Story description</summary>
      <p>{story.report.description}</p>
    </details> : null}
    {story.focus ? <p><strong>Testing focus</strong> · {story.focus}</p> : null}
    {sections.map(({ title, kind, lines }) => <section key={kind}>
      <h3 className={kind === 'question' ? 'jira-caution' : undefined}>{title}</h3>
      {lines.map(({ id, text, evidence, changed }, index) => <div className="jira-line" key={id ?? index}>
        {id ? <span>{id}</span> : null}
        <div>{text}
          {changed ? <small>Check against the original wording</small> : null}
          {evidence ? <Citation story={story} point={evidence} /> : <small>Local criterion</small>}
        </div>
      </div>)}
    </section>)}
    {story.warnings.length ? <small className="jira-caution">Check the warnings under Source coverage.</small> : null}
    <Sources story={story} points={sections.flatMap(section => section.lines.flatMap(line => line.evidence ?? []))} />
    <ImportUsage story={story} />
    <h3>My testing notes</h3>
  </section>
}
