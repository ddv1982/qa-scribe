import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { JIRA_DEFAULTS, commands } from '../bindings'
import { settingsFixture, sessionFixture } from '../test/fixtures'
import { JiraReview } from './JiraReview'
import { JiraSettings } from './JiraSettings'

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  Channel: class { onmessage?: (value: string) => void },
}))
afterEach(() => { cleanup(); vi.restoreAllMocks() })

function setup(settings = settingsFixture({ generationReadSources: ['jira'] })) {
  const onApply = vi.fn()
  const onBack = vi.fn()
  render(<JiraReview initial={{ reference: 'SHOP-412', focus: 'timeouts' }} session={sessionFixture()}
    settings={settings} criteria="" onApply={onApply} onBack={onBack} />)
  return { onApply, onBack, read: screen.getByRole('button', { name: 'Extract requirements' }) }
}

it('does not send an issue to a disabled or unsupported provider', () => {
  const request = vi.spyOn(commands, 'readJiraStory')
  expect(setup(settingsFixture()).read).toBeDisabled()
  cleanup()
  expect(setup(settingsFixture({ selectedAiProvider: 'copilot_cli', generationReadSources: ['jira'] })).read).toBeDisabled()
  expect(request).not.toHaveBeenCalled()
})

it.each(['SHOP-412', 'https://shop.atlassian.net/browse/SHOP-412'])('sends only the single reference from text containing %s to Claude Code', async reference => {
  const request = vi.spyOn(commands, 'readJiraStory').mockRejectedValue('Stopped')
  const ui = setup(settingsFixture({ selectedAiProvider: 'claude_code', generationReadSources: ['jira'] }))
  const input = screen.getByRole('textbox', { name: 'Jira issue key or link' })
  fireEvent.change(input, { target: { value: 'Compare SHOP-412 and SHOP-413' } })
  expect(ui.read).toBeDisabled()
  fireEvent.change(input, { target: { value: 'Story for review: ' + reference } })
  fireEvent.click(ui.read)
  await waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({ reference, focus: 'timeouts' }), expect.anything()))
})

it('preserves the sheet on connector failure', async () => {
  vi.spyOn(commands, 'readJiraStory').mockRejectedValue({ kind: 'validation', message: 'Sign in again.' })
  const ui = setup()
  fireEvent.click(ui.read)
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again.')
  expect(ui.onApply).not.toHaveBeenCalled()
  expect(ui.read).toBeEnabled()
})

it('cancels the owned job even if its ID arrives after closing', async () => {
  const request = vi.spyOn(commands, 'readJiraStory').mockImplementation(() => new Promise(() => {}))
  const cancel = vi.spyOn(commands, 'cancelAiActionJob').mockRejectedValue('finished')
  const ui = setup()
  fireEvent.click(ui.read)
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel import' }))
  request.mock.calls[0][1].onmessage({ jobId: 'owned-job', stage: 'Reading', optional: false, completed: [], details: [] })
  expect(cancel).toHaveBeenCalledWith('owned-job')
  expect(ui.onBack).toHaveBeenCalled()
  expect(ui.onApply).not.toHaveBeenCalled()
})

it('makes the extraction prompt visible, editable and resettable', () => {
  const update = vi.fn()
  render(<JiraSettings settings={settingsFixture()} update={update} />)
  fireEvent.click(screen.getByText('Jira story requirements'))
  const prompt = screen.getByRole('textbox', { name: 'Jira extraction instructions' })
  expect(prompt).toHaveValue(JIRA_DEFAULTS.prompt)
  fireEvent.change(prompt, { target: { value: 'Include edge cases' } })
  expect(update).toHaveBeenCalledWith({ jiraImport: { ...JIRA_DEFAULTS, prompt: 'Include edge cases' } })
  fireEvent.click(screen.getByRole('button', { name: 'Restore Jira defaults' }))
  expect(update).toHaveBeenLastCalledWith({ jiraImport: JIRA_DEFAULTS })
})

it('shows measured progress and lets the tester skip only optional work', async () => {
  const request = vi.spyOn(commands, 'readJiraStory').mockImplementation(() => new Promise(() => {}))
  const skip = vi.spyOn(commands, 'skipJiraSources').mockResolvedValue(null)
  const cancel = vi.spyOn(commands, 'cancelAiActionJob').mockRejectedValue('finished')
  const ui = setup()
  fireEvent.change(screen.getByLabelText('Import depth'), { target: { value: 'thorough' } })
  fireEvent.click(ui.read)
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  expect(request.mock.calls[0][0].depth).toBe('thorough')
  const channel = request.mock.calls[0][1]
  act(() => channel.onmessage({jobId:'owned',optional:true,details:[],stage:'Reading comments',completed:[
    { name:'Jira story', elapsedMs:1500,inputTokens:210,outputTokens:20,cacheReadTokens:null,cacheWriteTokens:null },
  ]}))
  expect(screen.getByText(/210 input/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'Skip optional sources'}))
  expect(skip).toHaveBeenCalledWith('owned')
  expect(cancel).not.toHaveBeenCalled()
  act(() => channel.onmessage({jobId:'owned',optional:false,details:[],stage:'Extracting requirements',completed:[]}))
  expect(screen.queryByRole('button',{name:'Skip optional sources'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Cancel import'}))
  expect(cancel).toHaveBeenCalledTimes(1)
})
