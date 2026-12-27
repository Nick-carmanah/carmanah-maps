/**
 * Which build this is, set when the app is built: the commit it was built
 * from and that commit's date, so support can tell which version a phone has.
 * Shown under More → Profile and settings (src/lib/build-info.ts). Both builds
 * and the dev server; no package needed, only git.
 *
 * The commit is this repo's, from git in the checkout, even when another
 * project's build runs ours (the crew app's own workflow would otherwise give
 * its own commit). CARMANAH_MAPS_COMMIT overrides it, for a copy without git;
 * GITHUB_SHA is the last resort. The date is the commit's, not the day of the
 * build, so the same commit always builds the same files (the crew app's
 * file list changes only when the code does). Without git it comes from
 * SOURCE_DATE_EPOCH, or is left out.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export interface BuildInfo {
  /** package.json's version. */
  version: string
  /** The commit's date, YYYY-MM-DD (UTC), or '' when unknown. */
  date: string
  /** The commit it was built from, 7 characters, or '' when unknown. */
  commit: string
}

function git(root: string, args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return ''
  }
}

const SHORT = /^[0-9a-f]{7,40}$/i

export function buildInfo(root: string, env: NodeJS.ProcessEnv = process.env): BuildInfo {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version?: string }
  const override = (env.CARMANAH_MAPS_COMMIT ?? '').trim()
  const fromGit = git(root, ['rev-parse', 'HEAD'])
  const commit = [override, fromGit, (env.GITHUB_SHA ?? '').trim()].find((c) => SHORT.test(c)) ?? ''
  // The commit's own date, when git knows the commit.
  const committed = commit ? git(root, ['show', '-s', '--format=%cI', commit]) : ''
  const epoch = Number(env.SOURCE_DATE_EPOCH)
  const when = committed ? new Date(committed) : Number.isFinite(epoch) && epoch > 0 ? new Date(epoch * 1000) : null
  return {
    version: pkg.version ?? '',
    date: when && !Number.isNaN(when.getTime()) ? when.toISOString().slice(0, 10) : '',
    commit: commit.slice(0, 7).toLowerCase(),
  }
}

/** Puts __BUILD_INFO__ into the app. */
export function buildInfoPlugin(): Plugin {
  return {
    name: 'carmanah-build-info',
    config(userConfig) {
      const root = resolve(userConfig.root ?? process.cwd())
      return { define: { __BUILD_INFO__: JSON.stringify(buildInfo(root)) } }
    },
  }
}
