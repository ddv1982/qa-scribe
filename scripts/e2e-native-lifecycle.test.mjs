import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import NativeLifecycle, { measureLifecycle, saveFailureScreenshot } from '../e2e/native-lifecycle.mjs'
import TauriService from '../frontend/node_modules/@wdio/tauri-service/dist/esm/index.js'

test('lifecycle timing retains the original result and records the real operation', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pr82-lifecycle-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const original = { actual: true }
  let called = 0
  assert.equal(await measureLifecycle(directory, 'controlled.success', async () => { called += 1; return original }), original)
  assert.equal(called, 1)
  const row = JSON.parse(readFileSync(join(directory, readdirSync(directory)[0]), 'utf8'))
  assert.equal(row.phase, 'controlled.success')
  assert.ok(row.elapsedMs >= 0)
  assert.equal(row.error, undefined)
})

test('lifecycle timing rethrows the identical original error and records it', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pr82-lifecycle-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const failure = new Error('controlled original operation failure')
  await assert.rejects(measureLifecycle(directory, 'controlled.failure', async () => { throw failure }), error => error === failure)
  const row = JSON.parse(readFileSync(join(directory, readdirSync(directory)[0]), 'utf8'))
  assert.equal(row.phase, 'controlled.failure')
  assert.match(row.error, /original operation failure/)
})

test('unavailable timing artifact cannot change an operation result or mask its error', async t => {
  const warning = t.mock.method(console, 'warn', () => {})
  const directory = mkdtempSync(join(tmpdir(), 'pr82-lifecycle-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const missing = join(directory, 'missing')
  assert.equal(await measureLifecycle(missing, 'controlled.artifact-success', () => 7), 7)
  const failure = new Error('original failure survives artifact write failure')
  await assert.rejects(measureLifecycle(missing, 'controlled.artifact-failure', () => { throw failure }), error => error === failure)
  assert.equal(warning.mock.callCount(), 2)
})

test('command timing always delegates to the original service and preserves its failure', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pr82-lifecycle-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const failure = new Error('original command hook failure')
  const original = t.mock.method(TauriService.prototype, 'beforeCommand', async () => { throw failure })
  const service = new NativeLifecycle({ driverProvider: 'embedded', logDir: directory }, {}, {})
  await assert.rejects(service.beforeCommand('getTitle', ['owned argument']), error => error === failure)
  assert.equal(original.mock.callCount(), 1)
  assert.deepEqual(original.mock.calls[0].arguments, ['getTitle', ['owned argument']])
  assert.equal(service.commandTimings.get('getTitle').calls, 1)
  assert.ok(service.commandTimings.get('getTitle').elapsedMs >= 0)
})

test('singleWindow skips per-command focus delegation while still recording command timings', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pr82-lifecycle-single-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const original = t.mock.method(TauriService.prototype, 'beforeCommand', async () => {
    throw new Error('should not delegate in singleWindow mode')
  })
  const service = new NativeLifecycle({ driverProvider: 'embedded', singleWindow: true, logDir: directory }, {}, {})
  await service.beforeCommand('$', ['button'])
  assert.equal(original.mock.callCount(), 0)
  assert.equal(service.commandTimings.get('$').calls, 1)
})

test('opt-in screenshots skip routine saveScreenshot while preserving failure capture helper', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pr82-lifecycle-shots-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  t.mock.method(TauriService.prototype, 'before', async () => {})
  const calls = []
  const makeBrowser = () => {
    let impl = async (filePath) => { calls.push(filePath); return Buffer.from('png') }
    const overwritten = new Map()
    return {
      overwritten,
      saveScreenshot(filePath) { return impl(filePath) },
      overwriteCommand(name, wrapper, isElement) {
        overwritten.set(name, { wrapper, isElement: Boolean(isElement) })
        if (name === 'saveScreenshot') {
          const prev = impl
          impl = (filePath) => wrapper(prev, filePath)
        }
      },
    }
  }
  const browser = makeBrowser()
  const skipped = new NativeLifecycle({ driverProvider: 'embedded', captureScreenshots: false, logDir: directory }, {}, {})
  await skipped.before({}, [], browser)
  await browser.saveScreenshot('/tmp/routine.png')
  assert.deepEqual(calls, [])
  await saveFailureScreenshot(browser, '/tmp/failure.png')
  assert.deepEqual(calls, ['/tmp/failure.png'])
  assert.equal(browser.overwritten.get('scrollIntoView')?.isElement, true)

  const enabledBrowser = makeBrowser()
  const enabled = new NativeLifecycle({ driverProvider: 'embedded', captureScreenshots: true, logDir: directory }, {}, {})
  await enabled.before({}, [], enabledBrowser)
  await enabledBrowser.saveScreenshot('/tmp/enabled.png')
  assert.deepEqual(calls, ['/tmp/failure.png', '/tmp/enabled.png'])
  assert.equal(enabledBrowser.overwritten.has('saveScreenshot'), false)
  assert.equal(enabledBrowser.overwritten.get('scrollIntoView')?.isElement, true)
})
