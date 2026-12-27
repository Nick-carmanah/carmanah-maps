import { EMBEDDED } from './embedded'

/**
 * Which build this is (build/build-info.ts sets it when the app is built), for
 * More → Profile and settings and the safety screen, so support can tell
 * which version a phone has.
 */
export interface BuildInfo {
  version: string
  /** The commit's date, YYYY-MM-DD */
  date: string
  commit: string
}

export const BUILD: BuildInfo =
  typeof __BUILD_INFO__ === 'undefined' ? { version: '', date: '', commit: '' } : __BUILD_INFO__

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Version 0.1.0 · 9ff44e0 of 26 Dec 2026 · crew app": the commit, and the day it was made. */
export function versionLine(info: BuildInfo = BUILD, embedded = EMBEDDED): string {
  const parts: string[] = []
  parts.push(info.version ? `Version ${info.version}` : 'Version unknown')
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(info.date)
  const day = m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : ''
  if (info.commit) parts.push(day ? `${info.commit} of ${day}` : info.commit)
  else if (day) parts.push(day)
  parts.push(embedded ? 'crew app' : 'website')
  return parts.join(' · ')
}
