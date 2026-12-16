import { describe, expect, it } from 'vitest'
import type { JiraPoint, JiraStory } from '../bindings'
import { versionEditedCriteria, applyReview, jiraIntent, jiraReference, reviewRows } from './requirements'
import { normalizeCriteria } from '../testware/acceptanceCriteria'

function story(...points: Partial<JiraPoint>[]): JiraStory {
  return { key: 'SHOP-412', url: 'https://shop.atlassian.net/browse/SHOP-412', title: 'Reset', updated: null,
    retrievedAt: '2026-12-01T10:00:00Z', focus: '', goal: 'Reset securely', sources: [], warnings: [],
    points: points.map(point => ({ source: 'description', kind: 'acceptance', quote: 'Expire after 15 min', text: 'Expire after 15 min', ...point })) }
}

describe('Jira recognition', () => {
  it('counts AC project keys in the import dialog while keeping criteria in chat', () => {
    expect(jiraIntent('Story for review: AC-123', 'import')?.reference).toBe('AC-123')
    expect(jiraIntent('Compare SHOP-412 and AC-123', 'import')?.reference).toBe('')
    expect(jiraIntent('Test AC-123')).toBeNull()
  })

  it.each(['SHOP-412', 'https://shop.atlassian.net/browse/SHOP-412'])('recognizes a story request with %s', reference => {
    expect(jiraIntent('I want to test this user story: ' + reference + '. Focus on retries.'))
      .toEqual({ reference, focus: 'Focus on retries.' })
    expect(jiraIntent('Please generate test cases for ' + reference)).toEqual({ reference, focus: '' })
  })

  it('accepts a single key, browse URL or testing request and preserves the testing focus', () => {
    expect(jiraIntent('I want to test shop-412. Focus on retries.')).toEqual({ reference: 'SHOP-412', focus: 'Focus on retries.' })
    expect(jiraIntent('/jira APP-1')?.reference).toBe('APP-1')
    expect(jiraIntent('https://shop.atlassian.net/browse/SHOP-412?src=email')?.reference).toBe(story().url)
    expect(jiraIntent('test SHOP-1 and SHOP-2')?.reference).toBe('')
    expect(jiraIntent(story().url + '?src=mail and test SHOP-2')?.reference).toBe('')
    expect(jiraIntent('What was said about SHOP-412?')).toBeNull()
    expect(jiraReference('https://shop.atlassian.net.example.org/browse/SHOP-412')).toBeNull()
    expect(jiraReference('https://admin@shop.atlassian.net/browse/SHOP-412')).toBeNull()
  })
})

describe('Review and refresh', () => {
  const initial = story({}, { kind: 'question', text: 'Change expiry?' }, { kind: 'idea', text: 'Try a day later' })
  const manual = 'AC-1 Existing rule'
  const first = applyReview(initial, null, manual, reviewRows(initial, null, manual))
  it('keeps questions and ideas out of generation and accepts edited wording', () => {
    expect(first.criteria).toBe('AC-1 Existing rule\nAC-2 Expire after 15 min')
    const rows = reviewRows(initial, null, manual)
    rows[0].text = 'Expire link after 15 minutes'
    expect(applyReview(initial, null, manual, rows).criteria).toContain('AC-2 Expire link after 15 minutes')
    rows[0].action = 'skip'
    expect(applyReview(initial, null, manual, rows).criteria).toBe(manual)
  })
  it('preserves local edits and assigns fresh IDs only to accepted replacements', () => {
    const next = story({ previousId: 'AC-2', text: 'Expire after 30 min', quote: '30 min' }, { text: 'One use only' })
    const edited = 'AC-1 Existing rule\nAC-2 My local wording'
    const rows = reviewRows(next, first.snapshot, edited)
    expect(rows[0]).toMatchObject({ status: 'changed', local: 'My local wording', edited: true, action: 'keep' })
    expect(applyReview(next, first.snapshot, edited, rows).criteria).toBe(edited + '\nAC-3 One use only')
    rows[0].action = 'use'
    const saved = applyReview(next, first.snapshot, edited, rows)
    expect(saved.criteria).toBe('AC-1 Existing rule\nAC-3 Expire after 30 min\nAC-4 One use only')
    expect(saved.snapshot.retired).toEqual(['AC-2'])
    expect(normalizeCriteria(saved.criteria + '\nNew', saved.snapshot.retired)).toContain('AC-5 New')
  })
  it('leaves disappeared criteria intact until explicitly removed, including partial reads', () => {
    const missing = story()
    const rows = reviewRows(missing, first.snapshot, first.criteria)
    expect(rows[0]).toMatchObject({ status: 'removed', action: 'keep' })
    expect(applyReview(missing, first.snapshot, first.criteria, rows).criteria).toBe(first.criteria)
    rows[0].action = 'remove'
    expect(applyReview(missing, first.snapshot, first.criteria, rows).criteria).toBe(manual)
  })
  it('keeps stable IDs across repeated refreshes without reintroducing local deletions', () => {
    const rows = reviewRows(initial, first.snapshot, first.criteria)
    expect(rows[0]).toMatchObject({ status: 'unchanged', oldId: 'AC-2' })
    expect(applyReview(initial, first.snapshot, first.criteria, rows)).toEqual(first)
    const deleted = reviewRows(initial, first.snapshot, manual)
    expect(deleted[0].action).toBe('skip')
    expect(normalizeCriteria(manual + '\nUnrelated new rule', [], ['AC-2'])).toContain('AC-3 Unrelated new rule')
    const keptRemoved = applyReview(initial, first.snapshot, manual, deleted)
    const refreshed = reviewRows(initial, keptRemoved.snapshot, keptRemoved.criteria)
    expect(refreshed[0].action).toBe('skip')
    expect(applyReview(initial, keptRemoved.snapshot, manual, refreshed).criteria).toBe(manual)
  })

  it('remembers explicit removal across missing reads and permits deliberate re-import', () => {
    const rows = reviewRows(initial, first.snapshot, first.criteria)
    rows[0].action = 'remove'
    const removed = applyReview(initial, first.snapshot, first.criteria, rows)
    const partial = applyReview(story(), removed.snapshot, manual, [])
    const refreshed = reviewRows(initial, partial.snapshot, manual)
    expect(refreshed[0].action).toBe('skip')
    refreshed[0].action = 'use'
    const restored = applyReview(initial, partial.snapshot, manual, refreshed)
    expect(restored.criteria).toBe('AC-1 Existing rule\nAC-3 Expire after 15 min')
    expect(reviewRows(initial, restored.snapshot, restored.criteria)[0].action).toBe('keep')
  })
})

it('keeps independent decisions for two behaviours quoted from one sentence', () => {
  const combined = story({ quote: 'Check A and B', text: 'Check A' }, { quote: 'Check A and B', text: 'Check B' })
  const rows = reviewRows(combined, null, '')
  rows[0].action = 'skip'
  const first = applyReview(combined, null, '', rows)
  const again = reviewRows(combined, first.snapshot, first.criteria)
  expect(again.map(r => r.action)).toEqual(['skip', 'keep'])
})

it('retires locally changed Jira IDs so old cases cannot cover new wording', () => {
  const source = story({text: 'Expire after 15 min'})
  const saved = applyReview(source, null, '', reviewRows(source, null, ''))
  const edited = versionEditedCriteria(saved.snapshot, 'AC-1 Expire after 30 min\nAC-2 Local')
  expect(edited.acceptanceCriteria).toBe('AC-3 Expire after 30 min\nAC-2 Local')
  expect(edited.jiraSnapshot.retired).toEqual(['AC-1'])
  const rows = reviewRows(source, edited.jiraSnapshot, edited.acceptanceCriteria!)
  expect(rows[0]).toMatchObject({ oldId: 'AC-3', local: 'Expire after 30 min', action: 'keep' })
})
