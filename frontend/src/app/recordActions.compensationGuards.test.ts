import { act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RecordWriteGuard, RefinementProposal } from '../bindings'
import { editorValue, recordWriteGuard } from './recordWriteGuards'
import { cleanupControllerTest, deferred, getTauriMock, setupControllerTest } from './controllerMock.testHarness'
import { chatFixture } from './useSessionChat.testSupport'
import { kinds, current, discard, edit, open, saveCurrent, heldSave, heldCompensation } from './recordActions.compensationGuards.testSupport'
import type { WritePatch } from './recordActions.compensationGuards.testSupport'

const api = getTauriMock()

beforeEach(setupControllerTest)
afterEach(() => { cleanupControllerTest(); vi.restoreAllMocks() })

it.each(kinds)('%s saves C against confirmed restored A after B acknowledgement and compensation', async kind => {
  const { result, record, storage, acknowledge, pending, table } = await heldSave(kind)
  await act(async () => { acknowledge.resolve(); await pending })
  expect(storage.read()).toEqual(record)
  expect(current(result.current, kind).title).toBe('Retained C')
  expect(current(result.current, kind).body).toBe('<p>Body C</p>')
  let saved = false
  await act(async () => { saved = await saveCurrent(result.current, kind) })
  expect(storage.read().title).toBe('Retained C')
  expect(storage.read().body).toBe('<p>Body C</p>')
  expect(saved).toBe(true)
  expect(storage.requests.at(-1)?.guard).toEqual(await recordWriteGuard(record, table))
})

it.each(kinds.flatMap(kind => (['ack', 'hash'] as const).map(boundary => ({ kind, boundary }))))('$kind keeps edits made during compensation $boundary and saves against restored A', async ({ kind, boundary }) => {
  const { result, record, storage, pending, release, table } = await heldCompensation(kind, boundary)
  act(() => edit(result.current, kind, 'Later C', 'Later body C'))
  await act(async () => { release.resolve(); await pending })
  expect(storage.read()).toEqual(record)
  expect(current(result.current, kind).title).toBe('Later C')
  let saved = false
  await act(async () => { saved = await saveCurrent(result.current, kind) })
  expect(saved).toBe(true)
  expect(storage.read().title).toBe('Later C')
  expect(storage.read().body).toBe('<p>Later body C</p>')
  expect(storage.requests.at(-1)?.guard).toEqual(await recordWriteGuard(record, table))
})

it.each(kinds.flatMap(kind => [false, true].map(lostAck => ({ kind, lostAck }))))('$kind compensation retry converges after lost acknowledgement $lostAck', async ({ kind, lostAck }) => {
  const { result, record, storage, save, acknowledge, pending, table } = await heldSave(kind)
  save.mockImplementationOnce(async (id: string, patch: WritePatch, guard: RecordWriteGuard) => {
    if (lostAck) await storage.write(id, patch, guard)
    throw new Error('Synthetic compensation transport failure')
  })
  await act(async () => { acknowledge.resolve(); await pending })
  expect(storage.read().title).toBe(lostAck ? 'Saved A' : 'Committed B')
  expect(current(result.current, kind).title).toBe('Retained C')
  await act(async () => { expect(await result.current.retryAllPendingRecordCompensations()).toBe(true) })
  expect(storage.read()).toEqual(record)
  expect(storage.writes()).toBe(2)
  expect(storage.requests.at(-1)?.guard.origin.kind).toBe('compensation')
  let saved = false
  await act(async () => { saved = await saveCurrent(result.current, kind) })
  expect(saved).toBe(true)
  expect(storage.read().title).toBe('Retained C')
  expect(storage.read().body).toBe('<p>Body C</p>')
  expect(storage.requests.at(-1)?.guard).toEqual(await recordWriteGuard(record, table))
})

it.each(kinds)('%s compensation conflict retains its old base and never adopts a second client', async kind => {
  const { result, storage, save, acknowledge, pending, table } = await heldSave(kind)
  const committed = storage.read()
  const secondClient = { ...committed, title: 'Second client D', body: '<p>Body D</p>' }
  save.mockImplementationOnce(async (id: string, patch: WritePatch, guard: RecordWriteGuard) => {
    storage.external(secondClient)
    return storage.write(id, patch, guard)
  })
  await act(async () => { acknowledge.resolve(); await pending })
  expect(storage.read()).toEqual(secondClient)
  expect(current(result.current, kind).title).toBe('Retained C')
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await act(async () => { expect(await saveCurrent(result.current, kind)).toBe(false) })
    expect(storage.read().title).toBe('Second client D')
    expect(storage.read().body).toBe('<p>Body D</p>')
    expect(storage.requests.at(-1)?.guard).toEqual(await recordWriteGuard(committed, table))
  }
})

it.each(kinds.flatMap(kind => (['ack', 'hash'] as const).map(boundary => ({ kind, boundary }))))('$kind a newer confirmed generation wins over compensation $boundary', async ({ kind, boundary }) => {
  const { result, storage, pending, release, table } = await heldCompensation(kind, boundary)
  act(() => { discard(result.current, kind); edit(result.current, kind, 'Newer saved D', 'Body D') })
  await act(async () => { expect(await saveCurrent(result.current, kind)).toBe(true) })
  const newer = storage.read()
  expect(newer.title).toBe('Newer saved D')
  await act(async () => { release.resolve(); await pending })
  expect(storage.read()).toEqual(newer)
  expect(current(result.current, kind).title).toBe('Newer saved D')
  expect(result.current.error).toBeNull()
  expect(result.current.sessionChat.recordWritesPending).toBe(false)
  act(() => edit(result.current, kind, 'Next saved E', 'Body E'))
  await act(async () => { expect(await saveCurrent(result.current, kind)).toBe(true) })
  expect(storage.read().title).toBe('Next saved E')
  expect(storage.read().body).toBe('<p>Body E</p>')
  expect(storage.requests.at(-1)?.guard).toEqual(await recordWriteGuard(newer, table))
})

it.each(kinds.flatMap(kind => (['ack', 'hash'] as const).map(boundary => ({ kind, boundary }))))('$kind a failed Save during compensation $boundary does not leave a persistent stale pin', async ({ kind, boundary }) => {
  const { result, record, storage, pending, release, table } = await heldCompensation(kind, boundary)
  await act(async () => { await saveCurrent(result.current, kind) })
  expect(storage.read()).toEqual(record)
  expect(current(result.current, kind).title).toBe('Retained C')
  await act(async () => { release.resolve(); await pending })
  let saved = false
  await act(async () => { saved = await saveCurrent(result.current, kind) })
  expect(saved).toBe(true)
  expect(storage.read().title).toBe('Retained C')
  expect(storage.read().body).toBe('<p>Body C</p>')
  expect(storage.requests.at(-1)?.guard).toEqual(await recordWriteGuard(record, table))
})

it.each(kinds)('%s retires a retry superseded during its initial guard computation', async kind => {
  const { result, storage, save } = await open(kind)
  save.mockRejectedValueOnce(new Error('Synthetic canonicalization failure'))
  await act(async () => {
    if (kind === 'finding') await result.current.canonicalizeGeneratedFinding(result.current.findings[0], result.current.findings[0])
    else await result.current.canonicalizeGeneratedDraft(result.current.testwareDrafts[0], result.current.testwareDrafts[0])
  })
  const reached = deferred<void>(); const release = deferred<void>()
  const digest = crypto.subtle.digest.bind(crypto.subtle)
  let armed = true
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
    const hold = armed; if (hold) armed = false
    const value = await digest(algorithm, data)
    if (hold) { reached.resolve(); await release.promise }
    return value
  })
  let retry!: Promise<boolean>
  act(() => { retry = result.current.retryAllPendingRecordCompensations() })
  await act(async () => { await reached.promise })
  act(() => { discard(result.current, kind); edit(result.current, kind, 'New generation D', 'Body D') })
  await act(async () => { expect(await saveCurrent(result.current, kind)).toBe(true) })
  await act(async () => { release.resolve(); expect(await retry).toBe(true) })
  expect(storage.read().title).toBe('New generation D')
  expect(storage.read().body).toBe('<p>Body D</p>')
  expect(current(result.current, kind).title).toBe('New generation D')
  expect(storage.requests).toHaveLength(1)
  expect(result.current.error).toBeNull()
  act(() => edit(result.current, kind, 'Saved E', 'Body E'))
  await act(async () => { expect(await saveCurrent(result.current, kind)).toBe(true) })
  expect(storage.read().title).toBe('Saved E')
})

it.each(kinds.flatMap(kind => (['ack', 'hash'] as const).map(boundary => ({ kind, boundary }))))('$kind Keep current edits during held $boundary restoration preserves a usable Editor lease', async ({ kind, boundary }) => {
  const { result, record, storage, pending, release, table } = await heldCompensation(kind, boundary)
  const value = editorValue(record)
  const base = await recordWriteGuard(record, table)
  const stage = { id: 'prepared-stage', before: value, after: value, storedBaseToken: base.expectedStoredBase }
  const proposal: RefinementProposal = {
    version: 1, id: 'prepared-proposal', userMessageId: 'user', assistantMessageId: 'assistant',
    target: { kind, snapshot: { sessionId: record.sessionId, recordId: record.id, title: record.title,
      documentJson: value.documentJson, metadataJson: record.metadataJson, recordKind: record.kind,
      origin: 'saved', localFingerprint: 'captured', storedBaseToken: base.expectedStoredBase } },
    patch: kind === 'finding' ? { kind, title: null, bodyMarkdown: 'A', metadata: null } : { kind, title: null, bodyMarkdown: 'A' },
    before: value, after: value, state: { kind: 'staged', stage },
  }
  api.getChat.mockResolvedValue(chatFixture({ draftId: 'chat-session-1', proposals: [proposal] }))
  api.resolveRefinement.mockResolvedValue(chatFixture({ draftId: 'chat-session-1', proposals: [{ ...proposal, state: { kind: 'abandoned', stage } }] }))
  await act(async () => { await result.current.sessionChat.onRefresh?.() })
  expect(result.current.sessionChat.proposalControls?.preparedOnly?.has(proposal.id)).toBe(true)
  await act(async () => { expect(await saveCurrent(result.current, kind)).toBe(false) })
  await act(async () => { await result.current.sessionChat.proposalControls?.onAction(proposal.id, 'abandon') })
  const error = result.current.error
  await act(async () => { release.resolve(); await pending })
  expect(storage.read().title).toBe('Saved A')
  expect(current(result.current, kind).title).toBe('Retained C')
  expect(result.current.error).toBe(error)
  await act(async () => { expect(await saveCurrent(result.current, kind)).toBe(true) })
  expect(storage.read().title).toBe('Retained C')
  expect(storage.read().body).toBe('<p>Body C</p>')
})
