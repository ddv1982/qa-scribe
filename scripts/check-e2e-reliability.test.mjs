import assert from 'node:assert/strict'
import test from 'node:test'

import { assessReliability, listArtifacts, requestedPlatform } from './check-e2e-reliability.mjs'

function artifact(index, status = 'passed', attempt = 1, platform = 'linux') {
  const prefix = platform === 'linux' ? 'qa-scribe-e2e' : `qa-scribe-e2e-${platform}`
  return {
    name: `${prefix}-${status}-${1_000 + index}-${attempt}`,
    created_at: new Date(Date.UTC(2026, 6, index + 1)).toISOString(),
    expired: false,
  }
}

test('requires twenty consecutive first-attempt passes', () => {
  const result = assessReliability(Array.from({ length: 20 }, (_, index) => artifact(index)))
  assert.equal(result.ready, true)
  assert.equal(result.executions.length, 20)
})

test('rejects a failure or rerun in the most recent evidence window', () => {
  const artifacts = Array.from({ length: 20 }, (_, index) => artifact(index))
  artifacts.push(artifact(19, 'failed', 2))
  const result = assessReliability(artifacts)
  assert.equal(result.ready, false)
  assert.ok(result.failures.some((failure) => failure.includes('failed')))
  assert.ok(result.failures.some((failure) => failure.includes('attempt 2')))
})

test('does not count expired or missing evidence', () => {
  const artifacts = Array.from({ length: 19 }, (_, index) => artifact(index))
  artifacts.push({ ...artifact(19), expired: true })
  const result = assessReliability(artifacts)
  assert.equal(result.ready, false)
  assert.match(result.failures[0], /only 19 of 20/)
})

test('tracks Linux and macOS evidence independently', () => {
  const linux = Array.from({ length: 20 }, (_, index) => artifact(index))
  const macos = Array.from({ length: 19 }, (_, index) => artifact(index, 'passed', 1, 'macos'))
  assert.equal(assessReliability([...linux, ...macos]).ready, true)
  assert.equal(assessReliability([...linux, ...macos], 20, 'macos').ready, false)
})

test('accepts explicit platform arguments and rejects unsupported platforms', () => {
  assert.equal(requestedPlatform([]), 'linux')
  assert.equal(requestedPlatform(['--platform', 'macos']), 'macos')
  assert.equal(requestedPlatform(['--platform=macos']), 'macos')
  assert.throws(() => requestedPlatform(['--platform', 'windows']), /Unsupported E2E platform/)
  assert.throws(() => requestedPlatform(['--unknown']), /Unknown argument/)
})

test('artifact discovery pages past unrelated repository artifacts', async () => {
  const pages = [
    Array.from({ length: 100 }, (_, index) => ({ name: `package-${index}`, created_at: '2026-07-13T00:00:00Z', expired: false })),
    Array.from({ length: 20 }, (_, index) => artifact(index)),
  ]
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(url)
    return {
      ok: true,
      json: async () => ({ artifacts: pages[requested.length - 1] }),
    }
  }

  const artifacts = await listArtifacts('owner/repository', 'token', fetchImpl)
  assert.equal(artifacts.length, 120)
  assert.equal(requested.length, 2)
})

test('artifact discovery pages until the requested platform has enough evidence', async () => {
  const pages = [
    [
      ...Array.from({ length: 20 }, (_, index) => artifact(index)),
      ...Array.from({ length: 80 }, (_, index) => ({ name: `package-${index}`, created_at: '2026-07-13T00:00:00Z', expired: false })),
    ],
    Array.from({ length: 20 }, (_, index) => artifact(index, 'passed', 1, 'macos')),
  ]
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(url)
    return {
      ok: true,
      json: async () => ({ artifacts: pages[requested.length - 1] }),
    }
  }

  const artifacts = await listArtifacts('owner/repository', 'token', fetchImpl, 20, 'macos')
  assert.equal(artifacts.length, 120)
  assert.equal(requested.length, 2)
})

test('aggregates sharded Linux markers per run and rejects failed or missing shards', () => {
  const sharded = Array.from({ length: 20 }, (_, index) => [1, 2].map((shard) => ({
    name: `qa-scribe-e2e-shard-${shard}-passed-${2_000 + index}-1`,
    created_at: new Date(Date.UTC(2026, 7, index + 1)).toISOString(),
    expired: false,
  }))).flat()
  assert.equal(assessReliability(sharded).ready, true)

  const missingShard = sharded.filter((item) => item.name !== 'qa-scribe-e2e-shard-2-passed-2019-1')
  const missingAssessment = assessReliability(missingShard)
  assert.equal(missingAssessment.ready, false)
  assert.ok(missingAssessment.failures.some((failure) => failure.includes('2019 missing shard(s) 2')))

  const failingShard = [
    ...missingShard,
    { name: 'qa-scribe-e2e-shard-2-failed-2019-1', created_at: new Date(Date.UTC(2026, 7, 20)).toISOString(), expired: false },
  ]
  const assessment = assessReliability(failingShard)
  assert.equal(assessment.ready, false)
  assert.ok(assessment.failures.some((failure) => failure.includes('2019 failed')))
})

test('artifact discovery continues paging when a sharded run in the window still needs its sibling shard', async () => {
  const completeRuns = Array.from({ length: 19 }, (_, index) => [1, 2].map((shard) => ({
    name: `qa-scribe-e2e-shard-${shard}-passed-${3_000 + index + 1}-1`,
    created_at: new Date(Date.UTC(2026, 7, index + 2)).toISOString(),
    expired: false,
  }))).flat()
  const boundaryShard1 = {
    name: 'qa-scribe-e2e-shard-1-passed-3000-1',
    created_at: new Date(Date.UTC(2026, 7, 1, 0, 1)).toISOString(),
    expired: false,
  }
  const boundaryShard2 = {
    name: 'qa-scribe-e2e-shard-2-passed-3000-1',
    created_at: new Date(Date.UTC(2026, 7, 1, 0, 0)).toISOString(),
    expired: false,
  }
  const padding = Array.from({ length: 100 - completeRuns.length - 1 }, (_, index) => ({
    name: `package-${index}`,
    created_at: new Date(Date.UTC(2026, 7, 1, 0, 2)).toISOString(),
    expired: false,
  }))
  const pages = [[...completeRuns, ...padding, boundaryShard1], [boundaryShard2]]
  const requested = []
  const fetchImpl = async (url) => {
    requested.push(url)
    return {
      ok: true,
      json: async () => ({ artifacts: pages[requested.length - 1] }),
    }
  }

  const artifacts = await listArtifacts('owner/repository', 'token', fetchImpl, 20, 'linux')
  assert.equal(requested.length, 2)
  assert.equal(assessReliability(artifacts, 20, 'linux').ready, true)
})

test('three-way Linux runs require every shard and preserve earlier two-way evidence', () => {
  const marker = i => ({ ...artifact(1), name: `qa-scribe-e2e-shard-${i}-of-3-passed-42-1` })
  for (const missing of [1, 2, 3]) {
    const partial = [1, 2, 3].filter(i => i !== missing).map(marker)
    assert.deepEqual(assessReliability(partial, 1).executions[0].missingShards, [String(missing)])
  }
  assert.equal(assessReliability([1, 2, 3].map(marker), 1).ready, true)
})
