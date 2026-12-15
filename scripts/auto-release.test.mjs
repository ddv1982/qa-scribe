import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bumpSemver,
  determineBumpLevel,
  formatAutoReleaseNotes,
  replaceChangelogPlaceholder,
  resolveReleasePlan,
} from './auto-release.mjs'

test('determineBumpLevel follows conventional commits and 0.x minor breaking semantics', () => {
  assert.equal(determineBumpLevel([{ subject: 'fix(ui): align button', body: '' }], '0.21.4'), 'patch')
  assert.equal(determineBumpLevel([{ subject: 'chore(ci): update workflow', body: '' }], '0.21.4'), 'patch')
  assert.equal(determineBumpLevel([{ subject: 'feat: improve UX (#195)', body: '' }], '0.21.4'), 'minor')
  assert.equal(determineBumpLevel([{ subject: 'feat(ask-ai)!: new layout', body: '' }], '0.21.4'), 'minor')
  assert.equal(determineBumpLevel([{ subject: 'feat!: drop legacy format', body: '' }], '1.2.3'), 'major')
  assert.equal(determineBumpLevel([{ subject: 'refactor: cleanup', body: 'BREAKING CHANGE: removed flag' }], '1.2.3'), 'major')
})

test('bumpSemver increments major, minor, and patch cleanly', () => {
  assert.equal(bumpSemver('0.21.4', 'patch'), '0.21.5')
  assert.equal(bumpSemver('0.21.4', 'minor'), '0.22.0')
  assert.equal(bumpSemver('1.4.9', 'major'), '2.0.0')
})

test('resolveReleasePlan preserves explicit manual bumps and skips [skip release]', () => {
  const manual = resolveReleasePlan({
    refType: 'branch',
    refName: 'main',
    sha: 'aaaaaaa',
    packageVersion: '0.22.0',
    stableTags: ['v0.21.4'],
    tagSha: tag => (tag === 'v0.21.4' ? 'bbbbbbb' : null),
    commitsSince: () => [],
    headMessage: 'chore(release): v0.22.0',
    commitDate: '2026-12-15',
  })
  assert.deepEqual(manual, {
    shouldRelease: true,
    version: '0.22.0',
    tag: 'v0.22.0',
    sinceTag: '',
    autoBump: false,
    releaseDate: '2026-12-15',
    reason: 'Using explicit package version v0.22.0.',
  })

  const skipped = resolveReleasePlan({
    refType: 'branch',
    refName: 'main',
    sha: 'ccccccc',
    packageVersion: '0.21.4',
    stableTags: ['v0.21.4'],
    tagSha: tag => (tag === 'v0.21.4' ? 'bbbbbbb' : null),
    commitsSince: () => [{ subject: 'docs: typo [skip release]', body: '' }],
    headMessage: 'docs: typo [skip release]',
    commitDate: '2026-12-15',
  })
  assert.equal(skipped.shouldRelease, false)

  for (const subject of [
    'chore(ci): bump the github-actions group with 2 updates (#200)',
    'chore(deps-dev): bump the frontend-development group with 3 updates (#201)',
  ]) {
    const skippedAutomation = resolveReleasePlan({
      refType: 'branch',
      refName: 'main',
      sha: 'ccccccc',
      packageVersion: '0.21.4',
      stableTags: ['v0.21.4'],
      tagSha: tag => (tag === 'v0.21.4' ? 'bbbbbbb' : null),
      commitsSince: () => [{ subject, body: '' }],
      headMessage: subject,
      commitDate: '2026-12-15',
    })
    assert.equal(skippedAutomation.shouldRelease, false, subject)
  }

  const runtimeDeps = resolveReleasePlan({
    refType: 'branch',
    refName: 'main',
    sha: 'ccccccc',
    packageVersion: '0.21.4',
    stableTags: ['v0.21.4'],
    tagSha: tag => (tag === 'v0.21.4' ? 'bbbbbbb' : null),
    commitsSince: () => [{ subject: 'chore(deps): bump the rust-dependencies group with 2 updates (#202)', body: '' }],
    headMessage: 'chore(deps): bump the rust-dependencies group with 2 updates (#202)',
    commitDate: '2026-12-15',
  })
  assert.equal(runtimeDeps.shouldRelease, true)
  assert.equal(runtimeDeps.version, '0.21.5')
  assert.equal(runtimeDeps.autoBump, true)
})

test('resolveReleasePlan auto-bumps merges to main and advances beyond prior auto-release tags', () => {
  const firstAuto = resolveReleasePlan({
    refType: 'branch',
    refName: 'main',
    sha: 'ddddddd',
    packageVersion: '0.21.4',
    stableTags: ['v0.21.4'],
    tagSha: tag => (tag === 'v0.21.4' ? 'bbbbbbb' : null),
    commitsSince: () => [
      { subject: 'ci(release): auto release on merge', body: '' },
      { subject: 'feat: improve UX (#195)', body: '' },
    ],
    headMessage: 'ci(release): auto release on merge',
    commitDate: '2026-12-15',
  })
  assert.equal(firstAuto.shouldRelease, true)
  assert.equal(firstAuto.version, '0.22.0')
  assert.equal(firstAuto.tag, 'v0.22.0')
  assert.equal(firstAuto.sinceTag, 'v0.21.4')
  assert.equal(firstAuto.autoBump, true)

  const secondAuto = resolveReleasePlan({
    refType: 'branch',
    refName: 'main',
    sha: 'eeeeeee',
    packageVersion: '0.21.4',
    stableTags: ['v0.21.4', 'v0.22.0'],
    tagSha: tag => (tag === 'v0.21.4' ? 'bbbbbbb' : tag === 'v0.22.0' ? 'ddddddd' : null),
    commitsSince: () => [{ subject: 'fix(editor): keep cursor position', body: '' }],
    headMessage: 'fix(editor): keep cursor position',
    commitDate: '2026-12-16',
  })
  assert.equal(secondAuto.version, '0.22.1')
  assert.equal(secondAuto.tag, 'v0.22.1')
  assert.equal(secondAuto.sinceTag, 'v0.22.0')
  assert.equal(secondAuto.autoBump, true)

  // Re-running on the same merge commit reuses the existing tag cleanly.
  const rerun = resolveReleasePlan({
    refType: 'branch',
    refName: 'main',
    sha: 'eeeeeee',
    packageVersion: '0.21.4',
    stableTags: ['v0.21.4', 'v0.22.0', 'v0.22.1'],
    tagSha: tag => (tag === 'v0.21.4' ? 'bbbbbbb' : tag === 'v0.22.0' ? 'ddddddd' : 'eeeeeee'),
    commitsSince: () => [],
    headMessage: 'fix(editor): keep cursor position',
    commitDate: '2026-12-16',
  })
  assert.equal(rerun.version, '0.22.1')
  assert.equal(rerun.tag, 'v0.22.1')
  assert.equal(rerun.sinceTag, 'v0.22.0')
  assert.equal(rerun.autoBump, true)
})

test('resolveReleasePlan handles tag pushes for both manual and auto-release tags', () => {
  const autoTag = resolveReleasePlan({
    refType: 'tag',
    refName: 'v0.22.0',
    sha: 'ddddddd',
    packageVersion: '0.21.4',
    stableTags: ['v0.21.4', 'v0.22.0'],
    tagSha: () => 'ddddddd',
    commitsSince: () => [],
    headMessage: 'feat: improve UX',
    commitDate: '2026-12-15',
  })
  assert.equal(autoTag.autoBump, true)
  assert.equal(autoTag.version, '0.22.0')
  assert.equal(autoTag.sinceTag, 'v0.21.4')

  assert.throws(
    () =>
      resolveReleasePlan({
        refType: 'tag',
        refName: 'v0.20.0',
        sha: 'ddddddd',
        packageVersion: '0.21.4',
        stableTags: ['v0.21.4'],
        tagSha: () => 'ddddddd',
        commitsSince: () => [],
        headMessage: '',
        commitDate: '2026-12-15',
      }),
    /does not match package version/,
  )
})

test('formatAutoReleaseNotes and replaceChangelogPlaceholder produce valid release notes', () => {
  const notes = formatAutoReleaseNotes(['feat: improve UX (#195)', '  ', 'fix: modal backdrop'], 'v0.22.0')
  assert.equal(notes, '- feat: improve UX (#195)\n- fix: modal backdrop')
  const updated = replaceChangelogPlaceholder(
    '# Changelog\n\n## v0.22.0 - 2026-12-15\n\n- TODO: describe this release.\n\n## v0.21.4 - 2026-11-25\n',
    'v0.22.0',
    '2026-12-15',
    notes,
  )
  assert.match(updated, /## v0\.22\.0 - 2026-12-15\n\n- feat: improve UX \(#195\)\n- fix: modal backdrop/)
  assert.ok(!updated.includes('TODO: describe this release.'))
})
