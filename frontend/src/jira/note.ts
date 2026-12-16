import type { JiraPoint, JiraPointKind, JiraStory, Session } from '../bindings'
import { sourceCoverage } from './coverage'
import { parseCriteria } from '../testware/acceptanceCriteria'
import { escapeHtml } from '../editor/htmlUtils'
import { jiraReference, ready } from './requirements'

const headings: Record<JiraPointKind, string> = {
  context: 'Story context', acceptance: 'Acceptance criteria', requirement: 'Business rules',
  precondition: 'Preconditions', testData: 'Test data', dependency: 'Dependencies',
  exclusion: 'Out of scope', question: 'Open questions', idea: 'Exploratory ideas',
}

export function sourceInfo(story: JiraStory, source: string) {
  const root = jiraReference(story.url)
  const origin = root?.startsWith('https://') ? new URL(root).origin : null
  const [key, field, id] = source.split('/')
  const issue = jiraReference(key)
  const wiki = key === 'Confluence' && /^\d+$/.test(field)
  const comment = field === 'comment' && /^\d+$/.test(id)
  const label = wiki ? story.report?.labels[source] || 'Confluence page ' + field
    : key === 'Local copy' ? 'Local copy · ' + field
    : comment ? key + ' · Comment ' + id : source.replace('/', ' · ')
  const url = !origin ? null : wiki ? origin + '/wiki/pages/viewpage.action?pageId=' + field
    : issue && !issue.includes('/') ? origin + '/browse/' + issue + (comment ? '?focusedCommentId=' + id : '')
    : key === 'Local copy' ? root : null
  return { label, url, wiki, hint: story.report?.labels[key] }
}

type Line = { id?: string; text: string; evidence?: JiraPoint; changed?: boolean }
export function jiraNote(session: Session) {
  const snapshot = session.jiraSnapshot
  if (!snapshot) return null
  const { story } = snapshot
  const groups = new Map<JiraPointKind, Line[]>()
  function add(kind: JiraPointKind, line: Line) {
    if (!groups.has(kind)) groups.set(kind, [])
    groups.get(kind)?.push(line)
  }
  for (const criterion of parseCriteria(session.acceptanceCriteria)) {
    const binding = snapshot.bindings.find(b => b.id === criterion.id.toUpperCase())
    const evidence = binding && story.points[binding.point]
    add(evidence?.kind ?? 'acceptance', { ...criterion, evidence, changed: !!binding && (binding.approved !== criterion.text || snapshot.needsReview?.includes(binding.id)) })
  }
  for (const point of story.points) {
    if (!ready(point)) add(point.kind, { text: point.text, evidence: point })
  }
  const sections = (Object.keys(headings) as JiraPointKind[]).flatMap(kind => {
    const lines = groups.get(kind)
    return lines ? [{ title: headings[kind], lines, kind }] : []
  })
  return { story, sections, showTitle: session.title !== story.key + ' · ' + story.title }
}

export type Note = NonNullable<ReturnType<typeof jiraNote>>

export function jiraNoteHtml({ story, sections }: Note) {
  const link = (source: string) => {
    const { url, label } = sourceInfo(story, source)
    return url ? '<a href="' + escapeHtml(url) + '">' + escapeHtml(label) + '</a>' : escapeHtml(label)
  }
  const blocks = ['<p>' + link(story.key) + ' · ' + escapeHtml(story.title) + '</p>', '<p>' + escapeHtml(story.goal) + '</p>']
  if (story.report?.description) blocks.push('<h3>Story description</h3><p>' + escapeHtml(story.report.description) + '</p>')
  if (story.focus) blocks.push('<p>Testing focus · ' + escapeHtml(story.focus) + '</p>')
  for (const section of sections) {
    blocks.push('<h3>' + section.title + '</h3>')
    for (const line of section.lines) {
      const source = line.evidence ? ' · “' + escapeHtml(line.evidence.quote) + '” · ' + link(line.evidence.source) : ''
      blocks.push('<p>' + escapeHtml([line.id, line.text].filter(Boolean).join(' ')) + source + '</p>')
    }
  }
  const cited = sections.flatMap(section => section.lines.flatMap(line => line.evidence ?? []))
  blocks.push('<h3>Sources</h3>', ...sourceCoverage(story, cited).map(row =>
    '<p>' + link(row.source) + ' · ' + row.status + (row.used ? ' · Cited' : '') + '</p>'))
  blocks.push(...story.warnings.map(w => '<p>' + escapeHtml(w) + '</p>'), '<h3>My testing notes</h3>')
  return blocks.join('')
}
