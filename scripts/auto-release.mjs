#!/usr/bin/env node
// Automatic SemVer resolution and checkout metadata staging for release.yml.
//
// Why this exists:
//   `main` is protected with required status checks and `enforce_admins: true`,
//   so GitHub Actions cannot push version-bump commits back to `main`. When a
//   merge to `main` did not manually bump `package.json`, `resolve` computes
//   the next stable SemVer version from the latest `vX.Y.Z` tag and commits
//   since that tag, and `apply` stages all 7 release metadata files in the
//   workflow checkout via the single write-path in `scripts/bump-version.mjs`.
//
// Subcommands:
//   node scripts/auto-release.mjs resolve [--github-output <path>]
//   node scripts/auto-release.mjs apply --version <X.Y.Z> --date <YYYY-MM-DD> [--since-tag <vX.Y.Z>]

import { appendFile, readFile } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compareVersions } from './check-apt-monotonic.mjs'
import {
  applyPlanTransaction,
  buildPlan,
  preflightConsistencyCheck,
  recoverInterruptedVersionTransaction,
} from './bump-version.mjs'
import { readOption, readReleaseConstants, validateStableSemver } from './command-utils.mjs'

const PACKAGE_JSON_PATH = 'package.json'
const FRONTEND_PACKAGE_JSON_PATH = 'frontend/package.json'
const CARGO_TOML_PATH = 'Cargo.toml'
const CARGO_LOCK_PATH = 'Cargo.lock'
const TAURI_CONF_PATH = 'src-tauri/tauri.conf.json'
const CHANGELOG_PATH = 'CHANGELOG.md'

const SKIP_RELEASE_PATTERN = /\[skip release\]/i
const NON_RELEASING_SUBJECT_PATTERN = /^chore\((?:ci|deps-dev)\):/i
const BREAKING_SUBJECT_PATTERN = /^[a-z]+(?:\([^)]*\))?!:/i
const BREAKING_BODY_PATTERN = /^BREAKING[ -]CHANGE:/m
const FEAT_SUBJECT_PATTERN = /^feat(?:\([^)]*\))?:/i

export function parseStableTagVersion(tag) {
  if (typeof tag !== 'string' || !tag.startsWith('v')) return null
  const version = tag.slice(1)
  return validateStableSemver(version) ? version : null
}

export function sortStableTagsDescending(tags) {
  return tags
    .map(tag => ({ tag, version: parseStableTagVersion(tag) }))
    .filter(entry => entry.version !== null)
    .sort((left, right) => compareVersions(right.version, left.version))
}

export function determineBumpLevel(commits, baseVersion) {
  const [major] = baseVersion.split('.').map(Number)
  let hasBreaking = false
  let hasFeat = false
  for (const commit of commits) {
    const subject = (commit.subject ?? '').trim()
    const body = commit.body ?? ''
    if (BREAKING_SUBJECT_PATTERN.test(subject) || BREAKING_BODY_PATTERN.test(body)) {
      hasBreaking = true
    } else if (FEAT_SUBJECT_PATTERN.test(subject)) {
      hasFeat = true
    }
  }
  if (hasBreaking) return major >= 1 ? 'major' : 'minor'
  if (hasFeat) return 'minor'
  return 'patch'
}

export function bumpSemver(version, level) {
  if (!validateStableSemver(version)) {
    throw new Error(`Expected stable SemVer version (X.Y.Z), got ${version}`)
  }
  const [major, minor, patch] = version.split('.').map(Number)
  if (level === 'major') return `${major + 1}.0.0`
  if (level === 'minor') return `${major}.${minor + 1}.0`
  if (level === 'patch') return `${major}.${minor}.${patch + 1}`
  throw new Error(`Unsupported bump level: ${level}`)
}

export function formatAutoReleaseNotes(subjects, fallbackTag) {
  const cleaned = subjects
    .map(subject => subject.trim())
    .filter(Boolean)
    .map(subject => `- ${subject}`)
  if (cleaned.length > 0) return cleaned.join('\n')
  return `- Automated release ${fallbackTag}.`
}

export function replaceChangelogPlaceholder(changelog, tag, date, notes) {
  const heading = `## ${tag} - ${date}`
  const placeholder = `${heading}\n\n- TODO: describe this release.`
  if (!changelog.includes(placeholder)) {
    throw new Error(`Expected changelog scaffold "${heading}" to replace with generated notes.`)
  }
  return changelog.replace(placeholder, `${heading}\n\n${notes}`)
}

export function resolveReleasePlan({
  refType,
  refName,
  sha,
  packageVersion,
  stableTags,
  tagSha,
  commitsSince,
  headMessage,
  commitDate,
}) {
  if (!validateStableSemver(packageVersion)) {
    throw new Error(`package.json version must be a stable semver release (X.Y.Z), got ${packageVersion}`)
  }
  const sortedTags = sortStableTagsDescending(stableTags)

  if (refType === 'tag') {
    const tagVersion = parseStableTagVersion(refName)
    if (!tagVersion) {
      throw new Error(`Pushed tag ${refName} is not a stable release tag (vX.Y.Z).`)
    }
    if (tagVersion === packageVersion) {
      return {
        shouldRelease: true,
        version: packageVersion,
        tag: refName,
        sinceTag: '',
        autoBump: false,
        releaseDate: commitDate,
        reason: `Tag ${refName} matches package.json version.`,
      }
    }
    if (compareVersions(tagVersion, packageVersion) > 0) {
      const previous = sortedTags.find(entry => compareVersions(entry.version, tagVersion) < 0)
      return {
        shouldRelease: true,
        version: tagVersion,
        tag: refName,
        sinceTag: previous?.tag ?? '',
        autoBump: true,
        releaseDate: commitDate,
        reason: `Auto-release tag ${refName} will stage version metadata from ${previous?.tag ?? 'initial commit'}.`,
      }
    }
    throw new Error(`Pushed tag ${refName} does not match package version v${packageVersion}.`)
  }

  const pkgTag = `v${packageVersion}`
  const pkgTagSha = tagSha(pkgTag)
  const latestStable = sortedTags[0] ?? null

  // Case 1: Manual version bump in the commit (package.json is untagged and ahead of prior tags,
  // or already tagged on this exact commit).
  const isManualBump = (!pkgTagSha && (!latestStable || compareVersions(packageVersion, latestStable.version) > 0))
    || pkgTagSha === sha
  if (isManualBump) {
    return {
      shouldRelease: true,
      version: packageVersion,
      tag: pkgTag,
      sinceTag: '',
      autoBump: false,
      releaseDate: commitDate,
      reason: `Using explicit package version ${pkgTag}.`,
    }
  }

  // Case 2: Merge to main without a manual bump. Allow explicit opt-out and skip
  // non-shipping CI or dev-dependency automation commits (e.g. Dependabot).
  const headSubject = (headMessage ?? '').split(/\r?\n/, 1)[0].trim()
  if (SKIP_RELEASE_PATTERN.test(headMessage ?? '')) {
    return {
      shouldRelease: false,
      version: packageVersion,
      tag: pkgTag,
      sinceTag: '',
      autoBump: false,
      releaseDate: commitDate,
      reason: 'Head commit includes [skip release]; skipping automatic release.',
    }
  }
  if (NON_RELEASING_SUBJECT_PATTERN.test(headSubject)) {
    return {
      shouldRelease: false,
      version: packageVersion,
      tag: pkgTag,
      sinceTag: '',
      autoBump: false,
      releaseDate: commitDate,
      reason: 'Head commit is a non-shipping CI or dev-dependency update; skipping automatic release.',
    }
  }

  // Case 3: Idempotent re-run on a merge commit that already received an auto-release tag.
  const existingHeadTag = sortedTags.find(entry => tagSha(entry.tag) === sha)
  if (existingHeadTag) {
    const previous = sortedTags.find(entry => compareVersions(entry.version, existingHeadTag.version) < 0)
    return {
      shouldRelease: true,
      version: existingHeadTag.version,
      tag: existingHeadTag.tag,
      sinceTag: previous?.tag ?? '',
      autoBump: existingHeadTag.version !== packageVersion,
      releaseDate: commitDate,
      reason: `Reusing existing tag ${existingHeadTag.tag} on ${sha.slice(0, 7)}.`,
    }
  }

  // Case 4: Compute the next SemVer version from the latest stable tag and commits since it.
  const baseVersion = latestStable && compareVersions(latestStable.version, packageVersion) > 0
    ? latestStable.version
    : packageVersion
  const sinceTag = latestStable?.tag ?? pkgTag
  const commits = commitsSince(sinceTag, sha)
  const level = determineBumpLevel(commits, baseVersion)
  const nextVersion = bumpSemver(baseVersion, level)
  const nextTag = `v${nextVersion}`

  return {
    shouldRelease: true,
    version: nextVersion,
    tag: nextTag,
    sinceTag,
    autoBump: true,
    releaseDate: commitDate,
    reason: `Auto-bumping ${baseVersion} -> ${nextVersion} (${level}) from ${commits.length} commit(s) since ${sinceTag}.`,
  }
}

function git(args, cwd = process.cwd()) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function listStableTags(cwd = process.cwd()) {
  const output = git(['tag', '--list', 'v*'], cwd)
  return output ? output.split(/\r?\n/).filter(Boolean) : []
}

function resolveTagCommit(tag, cwd = process.cwd()) {
  const result = spawnSync('git', ['rev-list', '-n', '1', `refs/tags/${tag}`], { cwd, encoding: 'utf8' })
  if (result.status !== 0) return null
  return result.stdout.trim() || null
}

function readCommitsSince(sinceTag, sha, cwd = process.cwd()) {
  const range = sinceTag ? `${sinceTag}..${sha}` : sha
  const output = git(['log', '--no-merges', '--format=%s%x1f%b%x1e', range], cwd)
  if (!output) return []
  return output
    .split('\x1e')
    .map(record => record.trim())
    .filter(Boolean)
    .map(record => {
      const [subject = '', body = ''] = record.split('\x1f')
      return { subject: subject.trim(), body: body.trim() }
    })
}

async function runResolve(args) {
  const githubOutputPath = readOption(args, '--github-output') ?? process.env.GITHUB_OUTPUT ?? null
  const refType = process.env.GITHUB_REF_TYPE || 'branch'
  const refName = process.env.GITHUB_REF_NAME || 'main'
  const sha = process.env.GITHUB_SHA || git(['rev-parse', 'HEAD'])
  const packageVersion = JSON.parse(await readFile(PACKAGE_JSON_PATH, 'utf8')).version
  const headMessage = git(['show', '-s', '--format=%B', sha])
  const commitDate = git(['show', '-s', '--format=%cs', sha])

  const plan = resolveReleasePlan({
    refType,
    refName,
    sha,
    packageVersion,
    stableTags: listStableTags(),
    tagSha: tag => resolveTagCommit(tag),
    commitsSince: (sinceTag, targetSha) => readCommitsSince(sinceTag, targetSha),
    headMessage,
    commitDate,
  })

  console.log(plan.reason)

  const lines = [
    `version=${plan.version}`,
    `tag=${plan.tag}`,
    `since-tag=${plan.sinceTag}`,
    `auto-bump=${plan.autoBump ? 'true' : 'false'}`,
    `release-date=${plan.releaseDate}`,
    `should-release=${plan.shouldRelease ? 'true' : 'false'}`,
  ]
  if (githubOutputPath) {
    await appendFile(githubOutputPath, `${lines.join('\n')}\n`, 'utf8')
  } else {
    console.log(lines.join('\n'))
  }
}

async function runApply(args) {
  const version = readOption(args, '--version')
  const releaseDate = readOption(args, '--date')
  const sinceTag = readOption(args, '--since-tag') ?? ''

  if (!version || !validateStableSemver(version)) {
    throw new Error(`--version must be a stable semver release (X.Y.Z), got ${version ?? '<missing>'}`)
  }
  if (!releaseDate || !/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) {
    throw new Error(`--date must be YYYY-MM-DD, got ${releaseDate ?? '<missing>'}`)
  }

  await recoverInterruptedVersionTransaction()

  const releaseConstants = readReleaseConstants()
  const metainfoPath = `build/linux/${releaseConstants.bundleId}.metainfo.xml`
  const [packageJsonRaw, frontendPackageJsonRaw, cargoToml, cargoLock, tauriConfRaw, changelog, metainfo] = await Promise.all([
    readFile(PACKAGE_JSON_PATH, 'utf8'),
    readFile(FRONTEND_PACKAGE_JSON_PATH, 'utf8'),
    readFile(CARGO_TOML_PATH, 'utf8'),
    readFile(CARGO_LOCK_PATH, 'utf8'),
    readFile(TAURI_CONF_PATH, 'utf8'),
    readFile(CHANGELOG_PATH, 'utf8'),
    readFile(metainfoPath, 'utf8'),
  ])

  const files = {
    packageJsonRaw,
    packageJson: JSON.parse(packageJsonRaw),
    frontendPackageJsonRaw,
    frontendPackageJson: JSON.parse(frontendPackageJsonRaw),
    cargoToml,
    cargoLock,
    tauriConfRaw,
    tauriConf: JSON.parse(tauriConfRaw),
    changelog,
    metainfo,
    metainfoPath,
  }

  const currentVersion = preflightConsistencyCheck(files)
  const tag = `v${version}`
  const commits = readCommitsSince(sinceTag, 'HEAD')
  const notes = formatAutoReleaseNotes(commits.map(commit => commit.subject), tag)

  const plan = buildPlan(files, { newVersion: version, today: releaseDate, metainfoPath }).map(step => {
    if (step.path !== CHANGELOG_PATH) return step
    return {
      ...step,
      nextContent: replaceChangelogPlaceholder(step.nextContent, tag, releaseDate, notes),
    }
  })

  await applyPlanTransaction(plan)
  console.log(`Staged automatic release metadata ${currentVersion} -> ${version} (${releaseDate}).`)

  const check = spawnSync(process.execPath, ['scripts/check-release-metadata.mjs', '--expected-tag', tag], {
    stdio: 'inherit',
  })
  if (check.status !== 0) {
    throw new Error(`scripts/check-release-metadata.mjs failed after staging ${tag}`)
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'resolve') {
    await runResolve(rest)
  } else if (command === 'apply') {
    await runApply(rest)
  } else {
    throw new Error('Usage: node scripts/auto-release.mjs <resolve|apply> [options]')
  }
}

const isMainModule = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMainModule) {
  main().catch(error => {
    console.error(`error: ${error.message}`)
    process.exitCode = 1
  })
}
