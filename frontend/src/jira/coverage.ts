import type { JiraPoint, JiraSourceState, JiraStory } from '../bindings'

const messages: Record<JiraSourceState, string> = {
  partial: 'Excerpt only · open the original for omitted sections',
  empty: 'Retrieved without text · check the original for images or attachments.',
  unsupported: 'Retrieved in an unsupported format · check the original or retry.',
  denied: 'Access denied · check the connector account and permissions.',
  notRead: 'No verified response · check the link and retry.',
  limit: 'Skipped at the source limit · adjust depth or disable other sources.',
}

export function sourceCoverage(story: JiraStory, points: JiraPoint[]) {
  const cited = new Set(points.map(point => point.source))
  const included = new Set(story.sources)
  const report = story.report
  return [...new Set([...(report?.unavailable ?? []), ...included])].map(source => {
    const original = report?.duplicates[source]
    const state = report?.coverage?.[source] ?? (included.has(source) ? undefined : 'notRead')
    const used = cited.has(original ?? source)
    const status = state ? messages[state] : original ? 'Included once with matching text' : 'Included'
    const retry = !included.has(source) && state !== 'limit' &&
      (/^Confluence\/\d+$/.test(source) || /^[A-Z][A-Z0-9_]*-\d+$/.test(source) || source === story.key + '/comments')
    return { source, used, state, retry, status }
  })
}

// A retry contributes only new verified points. Keep existing point indexes,
// including references from saved criteria, stable across multiple retries.
export function addSource(base: JiraStory, source: string, extra: JiraStory): JiraStory {
  const report = base.report
  const delta = extra.report
  if (base.url !== extra.url || !report?.unavailable.includes(source) || !delta || !extra.sources.length) {
    throw new Error('The retry did not match this review. Refresh the story.')
  }
  if (base.updated && base.updated !== extra.updated) {
    throw new Error('The story changed. Refresh the story before combining sources.')
  }
  const matches = (name: string) => source === base.key + '/comments' ? name.startsWith(base.key + '/comment/')
    : source.startsWith('Confluence/') ? name === source : name.startsWith(source + '/')
  if (!extra.sources.every(matches)) throw new Error('The retry returned a different source. Refresh the story.')
  const coverage = { ...report.coverage }
  delete coverage[source]
  const points = [...base.points]
  for (const point of extra.points) {
    if (!points.some(p => p.source === point.source && p.text === point.text && p.kind === point.kind)) points.push(point)
  }
  const warnings = base.warnings.filter(w => w !== source + ' was not read.' &&
    w !== 'No usable text from Confluence page ' + source.split('/')[1] + '.' &&
    w !== 'Confluence page ' + source.split('/')[1] + ' was not read.')
  return {
    ...base, points, sources: [...new Set([...base.sources, ...extra.sources])],
    warnings: [...warnings, ...extra.warnings],
    report: {
      ...report, fingerprint: '', coverage: { ...coverage, ...delta.coverage },
      unavailable: report.unavailable.filter(name => name !== source),
      labels: { ...report.labels, ...delta.labels }, duplicates: { ...report.duplicates, ...delta.duplicates },
      phases: [...report.phases, ...delta.phases],
      details: [...report.details, 'Retry · ' + source + ' · ' + extra.retrievedAt, ...delta.details],
    },
  }
}
