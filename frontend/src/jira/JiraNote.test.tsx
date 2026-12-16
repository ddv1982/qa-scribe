import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { commands, type JiraStory } from '../bindings'
import { formatRecordForClipboard } from '../editor/clipboardExport'
import { sessionFixture } from '../test/fixtures'
import { jiraTitle } from './requirements'
import { jiraNote, jiraNoteHtml, sourceInfo } from './note'
import { JiraNote } from './JiraNote'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const story: JiraStory = {
  key: 'SHOP-412', title: 'Reset a password', url: 'https://shop.atlassian.net/browse/SHOP-412',
  goal: 'Recover access.', focus: '', warnings: [], updated: null, retrievedAt: '2026-12-01',
  sources: ['SHOP-412/description', 'SHOP-412/comment/23', 'SHOP-419/description', 'Confluence/42'],
  points: [
    { kind: 'acceptance', source: 'SHOP-412/description', text: 'Reject old links.', quote: 'reject old links' },
    { kind: 'requirement', source: 'SHOP-419/description', text: 'Not approved', quote: 'pending' },
    { kind: 'question', source: 'SHOP-412/comment/23', text: 'Notify the user?', quote: 'Notification?' },
  ],
  report: { depth: 'standard', details: [], labels: {}, duplicates: { 'SHOP-419/description': 'SHOP-412/description' },
    description: 'Password recovery', unavailable: [], fingerprint: '', phases: [] },
}
const session = sessionFixture({
  title: 'My exploratory session', acceptanceCriteria: 'AC-1 Keep my wording <script>\nAC-9 Local rule',
  jiraSnapshot: { story, bindings: [{ id: 'AC-1', point: 0, approved: 'Reject old links.' }], retired: [] },
})

it('uses current criteria, omits unapproved claims and keeps the original evidence and its duplicate links', () => {
  const open = vi.spyOn(commands, 'openJiraSource').mockResolvedValue(null)
  const note = jiraNote(session)!
  render(<JiraNote note={note} />)
  expect(screen.getByText('Keep my wording <script>')).toBeVisible()
  expect(screen.getByText('Local rule')).toBeVisible()
  expect(screen.queryByText('Not approved')).toBeNull()
  fireEvent.click(screen.getByText(/description \+1/))
  expect(screen.getByText(/“reject old links”/)).toBeVisible()
  fireEvent.click(screen.getAllByText('SHOP-419 · description')[0])
  expect(open).toHaveBeenCalledWith('https://shop.atlassian.net/browse/SHOP-419')
  expect(sourceInfo(story, 'Confluence/42').url).toBe('https://shop.atlassian.net/wiki/pages/viewpage.action?pageId=42')
  const clipboard = formatRecordForClipboard({ title: session.title, bodyHtml: jiraNoteHtml(note) })
  expect(clipboard.html).toContain('Keep my wording &lt;script&gt;')
  for (const body of [clipboard.html, clipboard.plain]) {
    expect(body).toContain('“reject old links”')
    expect(body).toContain('“Notification?”')
    expect(body).toContain('?focusedCommentId=23')
    expect(body).not.toContain('Not approved')
  }
})

it('renames untouched titles and preserves custom titles on import and refresh', () => {
  expect(jiraTitle(sessionFixture({title:'Untitled session 5'}), story)).toBe('SHOP-412 · Reset a password')
  expect(jiraTitle(session, story)).toBeUndefined()
  expect(jiraTitle({ ...session, title: 'SHOP-412 · Reset a password' }, { ...story, title: 'Reset access' })).toBe('SHOP-412 · Reset access')
})
