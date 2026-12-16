import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import TauriService, { launcher as TauriLauncher } from '../frontend/node_modules/@wdio/tauri-service/dist/esm/index.js'
import { traceEmbeddedLaunch } from './embedded-launch-trace.mjs'

function record(directory, value) {
  const row = { at: new Date().toISOString(), pid: process.pid, ...value }
  console.log(`native-lifecycle ${JSON.stringify(row)}`)
  try {
    appendFileSync(join(directory, `native-lifecycle-${process.pid}.jsonl`), `${JSON.stringify(row)}\n`)
  } catch (error) {
    console.warn(`native-lifecycle artifact unavailable: ${String(error)}`)
  }
}

export async function measureLifecycle(directory, phase, operation) {
  const start = performance.now()
  let error
  try {
    return await operation()
  } catch (failure) {
    error = String(failure)
    throw failure
  } finally {
    record(directory, { phase, elapsedMs: performance.now() - start, ...(error ? { error } : {}) })
  }
}

class NativeLifecycleLauncher extends TauriLauncher {
  constructor(options, ...args) {
    const start = performance.now()
    super(options, ...args)
    this.lifecycleDirectory = options.logDir
    record(this.lifecycleDirectory, { phase: 'launcher.construct', elapsedMs: performance.now() - start })
  }
  onPrepare(...args) {
    return measureLifecycle(this.lifecycleDirectory, 'launcher.prepare', () => traceEmbeddedLaunch(
      this.options, () => super.onPrepare(...args), row => record(this.lifecycleDirectory, row),
    ))
  }
  onWorkerStart(...args) { return measureLifecycle(this.lifecycleDirectory, 'launcher.worker-start', () => super.onWorkerStart(...args)) }
  onComplete(...args) { return measureLifecycle(this.lifecycleDirectory, 'launcher.complete', () => super.onComplete(...args)) }
}
export { NativeLifecycleLauncher as launcher }

let capturingFailureScreenshot = false

export async function saveFailureScreenshot(browser, filePath) {
  capturingFailureScreenshot = true
  try {
    return await browser.saveScreenshot(filePath)
  } finally {
    capturingFailureScreenshot = false
  }
}

async function refetchElementForScroll(element, browser) {
  if (element.index !== undefined && element.parent && typeof element.parent.$$ === 'function' && element.selector) {
    const matches = await element.parent.$$(element.selector)
    return matches[element.index] ?? element
  }
  if (element.parent && typeof element.parent.$ === 'function' && element.selector) {
    return await element.parent.$(element.selector)
  }
  if (typeof browser.$ === 'function' && element.selector) {
    return await browser.$(element.selector)
  }
  return element
}

async function resolveElementForScroll(element, browser) {
  if (element.elementId) return element
  if (typeof element.waitForExist === 'function') {
    await element.waitForExist()
  }
  return refetchElementForScroll(element, browser)
}

export default class NativeLifecycle extends TauriService {
  constructor(options, ...args) {
    super(options, ...args)
    this.lifecycleDirectory = options.logDir
    this.singleWindow = options.singleWindow === true
    this.captureScreenshots = options.captureScreenshots
      ?? (process.env.QA_SCRIBE_E2E_SCREENSHOTS === '1' || process.env.QA_SCRIBE_E2E_SPEC === 'readme-screenshots.mjs')
    this.commandTimings = new Map()
  }
  async before(capabilities, specs, browser) {
    return measureLifecycle(this.lifecycleDirectory, 'worker.before', async () => {
      const result = await super.before(capabilities, specs, browser)
      if (browser && typeof browser.overwriteCommand === 'function') {
        if (!this.captureScreenshots) {
          browser.overwriteCommand('saveScreenshot', async (originalSaveScreenshot, filePath) => {
            if (capturingFailureScreenshot) return originalSaveScreenshot(filePath)
            return Buffer.alloc(0)
          })
        }
        // WebdriverIO v9's default scrollIntoView tries WebDriver Actions + execute/async
        // first, which can stall for 60s on embedded WebDriver before falling back to DOM
        // Element.scrollIntoView anyway. Preserve implicit-wait and stale-element refetch
        // because overwriteCommand bypasses WDIO's built-in implicitWait wrapper.
        browser.overwriteCommand('scrollIntoView', async function (_originalScrollIntoView, options = { block: 'center', inline: 'nearest' }) {
          const scrollOptions = options === true
            ? { block: 'start', inline: 'nearest' }
            : options === false
              ? { block: 'end', inline: 'nearest' }
              : options
          const runScroll = (target) => browser.execute((element, opts) => {
            element.scrollIntoView(opts)
          }, target, scrollOptions)
          const target = await resolveElementForScroll(this, browser)
          try {
            await runScroll(target)
          } catch (error) {
            if (!/stale element/i.test(String(error)) || !this.selector) throw error
            const refreshed = await refetchElementForScroll(this, browser)
            await runScroll(refreshed?.elementId ? refreshed : await resolveElementForScroll(refreshed, browser))
          }
        }, true)
      }
      return result
    })
  }
  async beforeCommand(name, ...args) {
    const start = performance.now()
    try {
      // QA Scribe is a single-window application; skipping @wdio/tauri-service's
      // per-command ensureActiveWindowFocus avoids two extra WebDriver IPC round-trips
      // on every $/findElement/elementClick and eliminates 20-30s focus-recovery stalls.
      if (this.singleWindow) return
      return await super.beforeCommand(name, ...args)
    } finally {
      const elapsedMs = performance.now() - start
      const total = this.commandTimings.get(name) ?? { calls: 0, elapsedMs: 0, maxMs: 0 }
      total.calls += 1
      total.elapsedMs += elapsedMs
      total.maxMs = Math.max(total.maxMs, elapsedMs)
      this.commandTimings.set(name, total)
      if (elapsedMs >= 1000) record(this.lifecycleDirectory, { phase: 'worker.slow-before-command', command: name, elapsedMs })
    }
  }
  async afterSession(...args) {
    try {
      return await measureLifecycle(this.lifecycleDirectory, 'worker.after-session', () => super.afterSession(...args))
    } finally {
      record(this.lifecycleDirectory, { phase: 'worker.command-summary', commands: Object.fromEntries(this.commandTimings) })
    }
  }
}
