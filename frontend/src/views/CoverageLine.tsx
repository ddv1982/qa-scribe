import { Fragment, useMemo } from 'react'
import { criteriaCoverage, parseCriteria, type AcceptanceCriterion } from '../testware/acceptanceCriteria'
import { failedTestCaseTexts } from '../testware/testRuns'
import type { JiraSnapshot, TestRun } from '../tauri'

/** How many ids a list names before it summarises the rest. */
const MAX_LISTED_IDS = 8

type CoverageRecord = { id?: string; title: string; body: string; aiRunId?: string | null }

/**
 * The plain text of a saved record: its title and its body. Blocks and line breaks are kept apart
 * by a line break, or `AC-1</p><p>Expected` would read as `AC-1Expected`. Inline formatting is not, so
 * `AC-<strong>1</strong>` still reads as `AC-1`.
 */
function recordText(record: CoverageRecord): string {
  const body = new DOMParser().parseFromString(record.body, 'text/html').body
  for (const block of body.querySelectorAll('p, h2, h3, li, br')) block.after('\n')
  const content = body.textContent ?? ''
  return record.aiRunId ? explicitCoverage(content) : `${record.title} ${content}`
}

function explicitCoverage(text: string) {
  return text.split(/\r?\n/).flatMap(line => {
    const ids = /^\s*Covers:\s*(.+?)\s*$/i.exec(line)?.[1]
    return ids && /^[a-z][a-z0-9]*-\d+(?:\.\d+)*(?:(?:,\s*|\s+)[a-z][a-z0-9]*-\d+(?:\.\d+)*)*$/i.test(ids) ? [ids] : []
  }).join(' ')
}

type Run = Pick<TestRun, 'cases'> & Partial<Pick<TestRun, 'draftId'>>
const noRuns: Run[] = []

const criteriaNoun = (count: number) => count === 1 ? 'criterion' : 'criteria'

/**
 * One quiet line above the Session's Test cases: how many acceptance criteria the saved test
 * cases cite by id, which ones failed in the latest test run of a draft, and which ones no test
 * case cites yet. Renders nothing without criteria. Failing is counted, not coloured.
 */
export function CoverageLine({ acceptanceCriteria, records, latestRuns = noRuns, jiraSnapshot }: {
  acceptanceCriteria: string | null
  /** The saved Test cases drafts; unsaved edits do not count. */
  records: CoverageRecord[]
  /** The newest test run of each Test cases draft of the Session. */
  latestRuns?: Run[]
  jiraSnapshot?: Pick<JiraSnapshot, 'retired' | 'needsReview'> | null
}) {
  const criteria = useMemo(() => parseCriteria(acceptanceCriteria), [acceptanceCriteria])
  const documents = useMemo(() => records.map(recordText), [records])
  const failedCases = useMemo(() => latestRuns.flatMap(run => {
    const failed = failedTestCaseTexts([run])
    return records.find(record => record.id === run.draftId)?.aiRunId ? failed.map(explicitCoverage) : failed
  }), [records, latestRuns])
  const coverage = useMemo(() => {
    const stale = new Set(jiraSnapshot?.needsReview?.map(id => id.toUpperCase()))
    const current = criteria.filter(c => !stale.has(c.id.toUpperCase()))
    return { ...criteriaCoverage(current, documents, failedCases), outdated: criteria.filter(c => stale.has(c.id.toUpperCase())) }
  }, [criteria, documents, failedCases, jiraSnapshot])
  const affected = useMemo(() => {
    const retiredIds = [...jiraSnapshot?.retired ?? [], ...jiraSnapshot?.needsReview ?? []]
    if (!retiredIds.length) return []
    const retired = retiredIds.map(id => ({ id, text: '' }))
    return documents.flatMap((doc, index) => {
      const ids = criteriaCoverage(retired, [doc]).covered
      return ids.length ? [`${records[index].title} (${ids.join(', ')})`] : []
    })
  }, [records, documents, jiraSnapshot])
  if (criteria.length === 0 && !affected.length) return null

  const total = criteria.length
  const { uncovered, failing } = coverage
  const covered = coverage.covered.length === total
    ? total === 1 ? '1 criterion covered' : `All ${total} criteria covered`
    : `${coverage.covered.length} of ${total} ${criteriaNoun(total)} covered`
  const lists = [['Failing', failing], ['Outdated', coverage.outdated], ['Not covered', uncovered]] as const
  return (
    <p className="coverage-line" role="status">
      {total > 0 ? <strong>{covered}{failing.length ? `, ${failing.length} failing` : ''}.</strong> : null}
      {affected.length ? <span> Review test cases after Jira changes · {affected.join(', ')}.</span> : null}
      {lists.filter(([, listed]) => listed.length > 0).map(([label, listed], index) => (
        <Fragment key={label}>{index > 0 ? '.' : null} {label}: <CriterionIds criteria={listed} /></Fragment>
      ))}
    </p>
  )
}

/** Criterion ids with their text on hover: at most eight, then how many more. */
function CriterionIds({ criteria }: { criteria: readonly AcceptanceCriterion[] }) {
  const listed = criteria.slice(0, MAX_LISTED_IDS)
  const more = criteria.length - listed.length
  return <>
    {listed.map((criterion, index) => (
      <Fragment key={`${index}:${criterion.id}`}>
        {index > 0 ? ', ' : null}
        <span title={criterion.text || criterion.id}>{criterion.id}</span>
      </Fragment>
    ))}
    {more > 0 ? ` and ${more} more` : null}
  </>
}
