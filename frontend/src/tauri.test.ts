import { beforeEach, describe, expect, it, vi } from 'vitest'

const coreMock = vi.hoisted(() => ({
  invoke: vi.fn(async (): Promise<unknown> => null),
  Channel: vi.fn(function Channel(onEvent: unknown) {
    return { onEvent }
  }),
}))

vi.mock('@tauri-apps/api/core', () => coreMock)

import * as tauri from './tauri'

describe('Tauri command bridge', () => {
  beforeEach(() => {
    coreMock.invoke.mockClear()
    coreMock.Channel.mockClear()
  })

  it('passes the reviewed revision and the event channel to the generation job', async () => {
    const request = { sessionId: 'session-1', provider: 'codex_cli', model: 'default', reasoningEffort: null,
      action: 'testware', noteEntryId: 'entry-1', expectedNoteRevision: 7 } as const
    await tauri.startAiActionJob(request, () => undefined)
    expect(coreMock.invoke).toHaveBeenCalledWith('start_ai_action_job', expect.objectContaining({ request, events: expect.anything() }), undefined)
  })

  it('preserves deletion and retry cleanup status over the bridge', async () => {
    coreMock.invoke.mockResolvedValueOnce({ pendingFiles: 2 })
    await expect(tauri.deleteSession('session-1')).resolves.toEqual({ pendingFiles: 2 })
    expect(coreMock.invoke).toHaveBeenLastCalledWith('delete_session', { id: 'session-1' }, undefined)
    coreMock.invoke.mockResolvedValueOnce({ pendingFiles: null })
    await expect(tauri.deleteSession('session-2')).resolves.toEqual({ pendingFiles: null })
    coreMock.invoke.mockResolvedValueOnce({ pendingFiles: 0 })
    await expect(tauri.retryAttachmentCleanup()).resolves.toEqual({ pendingFiles: 0 })
    expect(coreMock.invoke).toHaveBeenLastCalledWith('retry_attachment_cleanup', undefined, undefined)
  })
})
