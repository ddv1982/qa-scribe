import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../editor/RichTextEditor', () => import('../test/askAiRichEditorMock'))
import { entryFixture, generationStatusFixture, providerStatusFixture, sessionFixture, settingsFixture } from '../test/fixtures'
import { cleanupControllerTest, getTauriMock, renderWithControllerStartup, sessionNoteStateFixture, setupControllerTest, useAppController } from './useAppController.testHarness'

const { AppShell } = await import('./AppShell')

const api = getTauriMock()
function Subject() { return <AppShell {...useAppController()} /> }

beforeEach(() => {
  setupControllerTest()
  HTMLElement.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanupControllerTest()
  vi.restoreAllMocks()
})

describe('Ctrl+K Session search', () => {
  it('searches every Session while the sidebar keeps only the recent ones loaded at startup', async () => {
    const recent = Array.from({ length: 50 }, (_, index) => sessionFixture({ id: `session-${index + 1}`, title: `Recent ${index + 1}` }))
    const archived = sessionFixture({ id: 'session-archived', title: 'Archived release checks' })
    api.listRecentSessions.mockResolvedValue(recent)
    api.listSessions.mockResolvedValue([...recent, archived])
    api.listDraftLibrary.mockResolvedValue([])
    api.listFindingLibrary.mockResolvedValue([])
    render(<Subject />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load All Sessions' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Open command palette' }))
    await waitFor(() => expect(api.listSessions).toHaveBeenCalled())
    fireEvent.change(within(screen.getByRole('dialog', { name: 'Command palette' })).getByRole('searchbox'), { target: { value: 'archived release' } })

    expect(await within(screen.getByRole('dialog', { name: 'Command palette' })).findByRole('group', { name: 'Sessions' })).toHaveTextContent('Archived release checks')
    expect(within(screen.getByRole('listbox', { name: 'Sessions' })).queryByText('Archived release checks')).not.toBeInTheDocument()

    api.openSessionNoteState.mockResolvedValueOnce(sessionNoteStateFixture({ session: archived, noteEntry: entryFixture({ id: 'entry-archived', sessionId: 'session-archived' }) }))
    fireEvent.click(within(screen.getByRole('group', { name: 'Sessions' })).getByRole('option', { name: /archived release checks/i }))
    expect(await within(screen.getByRole('listbox', { name: 'Sessions' })).findByRole('option', { name: /archived release checks/i, selected: true })).toBeInTheDocument()
  })
})

describe('Settings Save feedback and shortcut', () => {
  it.each(['success', 'failure'])('retains the Save failure under Try again after provider refresh %s', async (outcome) => {
    const { result } = await renderWithControllerStartup(() => renderHook(() => useAppController()))
    act(() => result.current.openSettingsSection('instructions-settings'))
    await waitFor(() => expect(result.current.providerDiscoveryState).toBe('ready'))
    act(() => result.current.updateSettingsDraft({ generationSystemPrompt: 'Keep this authored instruction' }))
    api.updateSettings.mockRejectedValueOnce(new Error('Settings disk is read-only'))
    await act(async () => { await result.current.handleSaveSettings() })
    const view = render(<AppShell {...result.current} />)
    const feedback = within(screen.getByRole('button', { name: 'Try again' }).closest('.settings-save-feedback')!)
    expect(feedback.getByRole('alert')).toHaveTextContent('Settings disk is read-only')

    if (outcome === 'failure') api.refreshProviderStatus.mockRejectedValueOnce(new Error('Provider bridge disconnected'))
    await act(async () => { await result.current.handleRefreshProviderStatus() })
    view.rerender(<AppShell {...result.current} />)

    expect(result.current.error).toBe(outcome === 'failure' ? 'Something went wrong: Provider bridge disconnected' : null)
    expect(result.current.settingsDraft?.generationSystemPrompt).toBe('Keep this authored instruction')
    expect(result.current.settingsDirty).toBe(true)
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(feedback.getByRole('alert')).toHaveTextContent('Settings disk is read-only')
  })

  it('keeps the Settings Save shortcut available when the creation Save command is inactive', async () => {
    const { result } = await renderWithControllerStartup(() => renderHook(() => useAppController()))
    act(() => result.current.openSettingsSection('instructions-settings'))
    await waitFor(() => expect(result.current.activeView).toBe('settings'))
    act(() => result.current.updateSettingsDraft({ generationSystemPrompt: 'Settings shortcut remains owned by Settings' }))
    render(<AppShell {...result.current} />)
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith(expect.objectContaining({ generationSystemPrompt: 'Settings shortcut remains owned by Settings' })))
    expect(api.commitCreationSave).not.toHaveBeenCalled()
  })
})

describe('Summary provider selection', () => {
  it('lets Summary switch away from an unavailable default and discards canceled choices', async () => {
    const status = providerStatusFixture()
    status.providers.push({ ...status.providers[0], id: 'claude_code', label: 'Claude Code', available: false, status: 'authRequired' })
    api.getProviderStatus.mockResolvedValue(status)
    api.refreshProviderStatus.mockResolvedValue(status)
    api.getSettings.mockResolvedValue(settingsFixture({ selectedAiProvider: 'claude_code' }))
    api.startAiActionJob.mockResolvedValue({ jobId: 'job-1', status: generationStatusFixture() })
    await renderWithControllerStartup(() => render(<Subject />))
    const summarize = screen.getByRole('button', { name: 'Summarize' })
    const open = async () => {
      fireEvent.click(summarize)
      return within(await screen.findByRole('dialog', { name: 'Summarize note?' }))
    }
    let dialog = await open()
    const provider = () => dialog.getByRole('combobox', { name: 'Provider' })
    const confirm = () => dialog.getByRole('button', { name: 'Summarize note' })
    expect(provider()).toHaveValue('claude_code')
    expect(confirm()).toBeDisabled()
    fireEvent.change(provider(), { target: { value: 'codex_cli' } })
    expect(confirm()).toBeEnabled()
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    dialog = await open()
    expect(provider()).toHaveValue('claude_code')
    fireEvent.change(provider(), { target: { value: 'codex_cli' } })
    fireEvent.click(confirm())
    await waitFor(() => expect(api.startAiActionJob).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'summary', provider: 'codex_cli', model: 'default', reasoningEffort: null }), expect.any(Function),
    ))
    expect(api.updateSettings).not.toHaveBeenCalled()
  })
})
