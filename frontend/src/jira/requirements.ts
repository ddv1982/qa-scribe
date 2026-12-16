import type { JiraPoint, JiraSnapshot, JiraStory, Session } from '../bindings'
import { normalizeCriteria, parseCriteria } from '../testware/acceptanceCriteria'

export type JiraIntent = { reference: string; focus: string }

export function jiraReference(input: string): string | null {
  const value = input.trim()
  if (/\s/.test(value)) return null
  const key = /^[a-z][a-z0-9_]*-[1-9]\d*$/i
  if (key.test(value) && value.length <= 64) return value.toUpperCase()
  if (!/^https:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    const issue = /^\/browse\/([^/]+)\/?$/.exec(url.pathname)?.[1]
    if (url.protocol === 'https:' && url.hostname.endsWith('.atlassian.net') && !url.username && !url.password && !url.port && issue && issue.length <= 64 && key.test(issue)) {
      return `${url.origin}/browse/${issue.toUpperCase()}`
    }
  } catch { return null }
  return null
}

/** Chat needs an explicit request or direct reference. The import dialog already has that intent. */
export function jiraIntent(input: string, mode: 'chat' | 'import' = 'chat'): JiraIntent | null {
  const text = input.trim()
  const direct = jiraReference(text)
  if (mode === 'chat' && direct && /^AC-\d+$/i.test(direct)) return null
  if (direct) return { reference: direct, focus: '' }
  const slash = /^\/jira(?:\s|$)/i.test(text)
  if (mode === 'chat' && !slash && !/\b(test|testing|verify|validate|import|extract|prepare|testcases?|test cases?|requirements|acceptance criteria)\b/i.test(text)) return null
  const refs = new Map<string, string>()
  for (const token of text.split(/\s+/)) {
    const reference = jiraReference(token.replace(/^[<([]+|[>),.!?;:\]]+$/g, ''))
    if (reference && (mode === 'import' || slash || !/^AC-\d+$/i.test(reference))) refs.set(reference, token)
  }
  if (!refs.size && !slash) return null
  const reference = refs.size === 1 ? [...refs.keys()][0] : ''
  const phrase = text.replace(/^\/jira\s*/i, '')
  const token = refs.get(reference)
  if (!token) return { reference, focus: phrase }
  const focus = phrase.replace(token, '')
    .replace(/^(?:I (?:want|need) to |(?:can|could) you )?(?:please )?(?:generate test ?cases?|test|verify|validate|import|extract|prepare)\b\s*/i, '')
    .replace(/^(?:the |a |this )?(?:Jira )?(?:(?:user ?)?story|issue|ticket|test cases|requirements)\b\s*/i, '')
    .replace(/^(?:for\b)?\s*:?\s*/i, '')
    .trim()
  return { reference, focus }
}

export function ready(point: JiraPoint) {
  return point.kind === 'acceptance' || point.kind === 'requirement'
}

export type ReviewRow = {
  index: number
  status: 'new' | 'unchanged' | 'changed' | 'removed'
  text: string
  oldId?: string
  local?: string
  edited: boolean
  action: 'use' | 'keep' | 'remove' | 'skip'
}

function matchesExclusion(left: JiraPoint, right: JiraPoint, story: JiraStory) {
  if (left.text === right.text) return true
  const sharesQuote = (p: JiraPoint) => p.source === left.source && p.quote === left.quote
  // A single sentence can contain several independently selectable requirements.
  return sharesQuote(right) && story.points.filter(p => ready(p) && sharesQuote(p)).length === 1
}

const same = (left: string, right: string) => left.trim() === right.trim()

export function reviewRows(story: JiraStory, previous: JiraSnapshot | null, criteria: string): ReviewRow[] {
  const current = parseCriteria(normalizeCriteria(criteria, previous?.retired, previous?.bindings.map(b => b.id)))
  const prior = previous?.story.url === story.url ? previous : null
  const unused = new Map(prior?.bindings.map(b => [b.id, b]))
  const reservedMatches = new Set(prior?.bindings.filter(b => story.points.some(p =>
    ready(p) && same(p.text, prior.story.points[b.point].text))).map(b => b.id))
  const rows: ReviewRow[] = []
  for (const [index, point] of story.points.entries()) {
    if (!ready(point)) continue
    const candidates = [...unused.values()]
    const exact = candidates.find(b => same(prior?.story.points[b.point]?.text ?? '', point.text))
    const quote = candidates.filter(b => prior?.story.points[b.point]?.quote === point.quote && prior.story.points[b.point]?.source === point.source)
    const suggested = (point.previousId ? unused.get(point.previousId) : undefined) ?? (quote.length === 1 ? quote[0] : undefined)
    const binding = exact ?? (suggested && !reservedMatches.has(suggested.id) ? suggested : undefined)
    if (!binding) {
      rows.push({ index, text: point.text, status: 'new', edited: false,
        action: prior?.excluded?.some(p => matchesExclusion(p, point, story)) || current.some(line => same(line.text, point.text)) ? 'skip' : 'use' })
      continue
    }
    unused.delete(binding.id)
    const local = current.find(line => line.id.toUpperCase() === binding.id)?.text
    const edited = local !== binding.approved || binding.approved !== prior?.story.points[binding.point]?.text
    rows.push({ index, text: point.text, oldId: binding.id, local, edited,
      status: exact ? 'unchanged' : 'changed', action: local === undefined ? 'skip' : 'keep' })
  }
  for (const binding of unused.values()) {
    const local = current.find(line => line.id.toUpperCase() === binding.id)?.text
    rows.push({ index: -1, text: binding.approved, oldId: binding.id, local, edited: local !== binding.approved, status: 'removed', action: local === undefined ? 'skip' : 'keep' })
  }
  return rows
}

export function applyReview(story: JiraStory, previous: JiraSnapshot | null, criteria: string, rows: ReviewRow[], supplement = false) {
  const retired = new Set(previous?.retired)
  const lines = parseCriteria(normalizeCriteria(criteria, [...retired], previous?.bindings.map(b => b.id)))
  const taken = new Set([...lines.map(line => line.id.toUpperCase()), ...retired, ...(previous?.bindings.map(b => b.id) ?? [])])
  const needsReview: string[] = supplement ? [...(previous?.needsReview ?? [])] : []
  let excluded = previous?.excluded ?? []
  const skipped: JiraPoint[] = []
  const bindings: JiraSnapshot['bindings'] = supplement ? [...(previous?.bindings ?? [])] : []
  let next = 1
  const points = [...story.points]
  for (const row of rows) {
    const old = lines.find(line => line.id.toUpperCase() === row.oldId)
    if (row.action === 'keep' && old && row.oldId) {
      const prior = previous?.bindings.find(b => b.id === row.oldId)
      if (!prior || !previous) throw new Error('Review the story again before applying.')
      // Keep the original evidence for a local override or a removed requirement.
      if (row.status !== 'unchanged' || old.text !== prior.approved) needsReview.push(row.oldId)
      const point = row.status === 'unchanged' ? row.index : points.push(previous.story.points[prior.point]) - 1
      bindings.push({ id: row.oldId, point, approved: prior.approved })
      continue
    }
    if (row.oldId) {
      if (old) lines.splice(lines.indexOf(old), 1)
      retired.add(row.oldId)
    }
    const priorBinding = previous?.bindings.find(b => b.id === row.oldId)
    const source = story.points[row.index] ?? (priorBinding && previous?.story.points[priorBinding.point])
    if (source) {
      excluded = excluded.filter(p => !matchesExclusion(p, source, story))
      if (row.action !== 'use') skipped.push(source)
    }
    if (row.action !== 'use') continue
    const text = row.text.trim()
    if (!text || /[\r\n]/.test(text)) throw new Error('Each selected requirement needs one line of text.')
    if (lines.some(line => same(line.text, text))) throw new Error('A selected requirement duplicates an existing criterion. Edit or exclude it.')
    while (taken.has(`AC-${next}`)) next++
    const id = `AC-${next++}`
    bindings.push({ id, point: row.index, approved: text })
    lines.push({ id, text })
  }
  const snapshot: JiraSnapshot = { story: { ...story, points }, bindings, needsReview, excluded: [...excluded, ...skipped], retired: [...retired] }
  return { snapshot, criteria: lines.map(line => `${line.id} ${line.text}`).join('\n') }
}

export function jiraTitle(session: Session, story: JiraStory) {
  const format = (item: JiraStory) => Array.from(item.key + ' · ' + item.title.replace(/\s+/g, ' ').trim()).slice(0, 160).join('').trim()
  const previous = session.jiraSnapshot?.story
  if (previous ? session.title !== format(previous) : !/^Untitled session(?: \d+)?$/i.test(session.title)) return undefined
  return format(story)
}

// A saved Jira criterion is a revision. Older cases must not inherit changed wording.
export function versionEditedCriteria(snapshot: JiraSnapshot, criteria: string) {
  const lines = parseCriteria(criteria)
  const retired = new Set(snapshot.retired)
  const review = new Set(snapshot.needsReview)
  const used = new Set([...lines.map(c => c.id.toUpperCase()), ...snapshot.bindings.map(b => b.id), ...retired])
  let next = 1
  const excluded = [...(snapshot.excluded ?? [])]
  const bindings = snapshot.bindings.flatMap(binding => {
    const current = lines.find(line => line.id.toUpperCase() === binding.id)
    if (current && current.text === binding.approved) return [binding]
    retired.add(binding.id)
    review.delete(binding.id)
    if (!current) {
      const point = snapshot.story.points[binding.point]
      if (point) excluded.push(point)
      return []
    }
    while (used.has(`AC-${next}`)) next++
    current.id = `AC-${next++}`
    return [{ ...binding, id: current.id, approved: current.text }]
  })
  return {
    jiraSnapshot: { ...snapshot, bindings, excluded, retired: [...retired], needsReview: [...review] },
    acceptanceCriteria: lines.map(line => [line.id, line.text].filter(Boolean).join(' ')).join('\n') || null,
  }
}
