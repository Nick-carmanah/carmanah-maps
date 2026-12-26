/**
 * Which build this is, set when the app is built: the date and the short
 * commit, so support can tell which version a phone has. Shown under
 * More → Profile and settings (src/lib/build-info.ts). Both builds and the dev
 * server; no package needed, only git.
 *
 * The commit comes from git in the checkout. Where the app is built from a
 * copy without git (a CI job, the crew app's own build), CARMANAH_MAPS_COMMIT
 * or GitHub's GITHUB_SHA give it instead.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export interface BuildInfo {
  /** package.json's version. */
  version: string
  /** The day it was built, YYYY-MM-DD (UTC). */
  date: string
  /** The commit it was built from, 7 characters, or '' when unknown. */
  commit: string
}

function gitCommit(root: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return ''
  }
}

export function buildInfo(root: string, env: NodeJS.ProcessEnv = process.env, now = new Date()): BuildInfo {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version?: string }
  const fromEnv = (env.CARMANAH_MAPS_COMMIT || env.GITHUB_SHA || '').trim()
  const commit = (fromEnv || gitCommit(root)).slice(0, 7)
  return { version: pkg.version ?? '', date: now.toISOString().slice(0, 10), commit: /^[0-9a-f]{7}$/i.test(commit) ? commit : '' }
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
