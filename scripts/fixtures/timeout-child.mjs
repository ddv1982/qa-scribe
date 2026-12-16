import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

// A busy runner may kill the child before Node has even evaluated the script.
// The parent already knows which process it started, even in that case.
export function timeoutChild(options) {
  const result = spawnSync(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ...options, timeout: 250 })
  assert.ok(result.pid > 0)
  assert.throws(() => process.kill(result.pid, 0), { code: 'ESRCH' })
  return result
}
