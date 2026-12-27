// @vitest-environment jsdom
/**
 * The safety screen around the app (components/SafetyScreen.tsx): when
 * drawing fails, a plain message with Reload instead of a blank page, and in
 * the crew app the way back to Home. And the version line (build/build-info.ts,
 * src/lib/build-info.ts) that tells support which build a phone has.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SafetyScreen from '../src/components/SafetyScreen'
import { versionLine } from '../src/lib/build-info'
import { buildInfo, buildInfoPlugin } from '../build/build-info'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = resolve(import.meta.dirname, '..')

function Boom(): never {
  throw new Error("Cannot read properties of undefined (reading 'layers')")
}

describe('the safety screen', () => {
  let root: Root
  let host: HTMLElement
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  it('shows the app as it is when nothing goes wrong', () => {
    act(() => root.render(createElement(SafetyScreen, { children: createElement('p', null, 'the map') })))
    expect(host.textContent).toBe('the map')
  })

  it('a drawing error: a plain message with Reload, never a blank page', () => {
    const reload = vi.fn()
    act(() => root.render(createElement(SafetyScreen, { reload, embedded: false, children: createElement(Boom) })))
    const screen = host.querySelector('.safety-screen')!
    expect(screen.getAttribute('role')).toBe('alert')
    expect(screen.querySelector('h1')!.textContent).toBe('The map stopped working')
    expect(screen.textContent).toContain('What is saved on this phone is kept.')
    // Plain words only: not the error's own text.
    expect(screen.textContent).not.toMatch(/undefined|properties/)
    const button = [...screen.querySelectorAll('button')].find((b) => b.textContent === 'Reload')!
    act(() => void button.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(reload).toHaveBeenCalled()
    // The website: no Home to go back to.
    expect(screen.querySelector('a[href="/"]')).toBeNull()
    expect(screen.querySelector('.safety-version')!.textContent).toMatch(/website$/)
  })

  it('in the crew app it keeps the way back to Home', () => {
    act(() => root.render(createElement(SafetyScreen, { reload: vi.fn(), embedded: true, children: createElement(Boom) })))
    const home = host.querySelector<HTMLAnchorElement>('.safety-screen a[href="/"]')!
    expect(home.textContent).toBe('‹ Home')
    expect(host.querySelector('.safety-version')!.textContent).toMatch(/crew app$/)
  })

  it('is around the whole app, in both builds', () => {
    const main = readFileSync(join(ROOT, 'src', 'main.tsx'), 'utf8')
    expect(main).toMatch(/<SafetyScreen>\s*<App \/>\s*<\/SafetyScreen>/)
  })

  it('uses the look’s colours only, so it shows in Dark and Sunlight', () => {
    const css = readFileSync(join(ROOT, 'src', 'index.css'), 'utf8')
    const rules = css.slice(css.indexOf('/* ---- The safety screen'))
    expect(rules).toMatch(/background: var\(--bg\)/)
    expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })
})

describe('the version line', () => {
  it('says the version, the commit and the day it was made, and which build', () => {
    expect(versionLine({ version: '0.1.0', date: '2026-12-26', commit: '9ff44e0' }, true)).toBe(
      'Version 0.1.0 · 9ff44e0 of 26 Dec 2026 · crew app',
    )
    expect(versionLine({ version: '0.1.0', date: '2026-01-05', commit: '' }, false)).toBe('Version 0.1.0 · 5 Jan 2026 · website')
    // In the tests no build has set it.
    expect(versionLine(undefined, false)).toBe('Version unknown · website')
  })

  it('is this repo’s commit and that commit’s date, the same however often it is built', () => {
    const head = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT }).toString().trim()
    const day = new Date(execFileSync('git', ['show', '-s', '--format=%cI', 'HEAD'], { cwd: ROOT }).toString().trim()).toISOString().slice(0, 10)
    const info = buildInfo(ROOT, {})
    expect(info).toEqual({ version: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version, commit: head, date: day })
    // Another project's build running ours (its own GITHUB_SHA) still shows ours.
    expect(buildInfo(ROOT, { GITHUB_SHA: 'abcdef0123456789abcdef0123456789abcdef01' }).commit).toBe(head)
    // The same commit, built again: the same line.
    expect(buildInfo(ROOT, {})).toEqual(info)
  })

  it('CARMANAH_MAPS_COMMIT names the commit where there is no git; GITHUB_SHA is the last resort', () => {
    const copy = mkdtempSync(join(tmpdir(), 'maps-copy-'))
    try {
      writeFileSync(join(copy, 'package.json'), JSON.stringify({ version: '0.1.0' }))
      expect(buildInfo(copy, { CARMANAH_MAPS_COMMIT: '1234567' })).toEqual({ version: '0.1.0', commit: '1234567', date: '' })
      expect(buildInfo(copy, { GITHUB_SHA: 'abcdef0123456789' }).commit).toBe('abcdef0')
      expect(buildInfo(copy, { CARMANAH_MAPS_COMMIT: 'not a commit' }).commit).toBe('')
      // A date for a build without git, when the build gives one.
      expect(buildInfo(copy, { SOURCE_DATE_EPOCH: String(Date.UTC(2026, 11, 20) / 1000) }).date).toBe('2026-12-20')
    } finally {
      rmSync(copy, { recursive: true, force: true })
    }
  })

  it('goes into the app as __BUILD_INFO__, and shows in Profile and settings', () => {
    const plugin = buildInfoPlugin()
    const config = (plugin.config as (c: { root: string }) => { define: Record<string, string> })({ root: ROOT })
    expect(JSON.parse(config.define.__BUILD_INFO__)).toMatchObject({ version: expect.any(String), commit: expect.stringMatching(/^[0-9a-f]{7}$/) })
    expect(readFileSync(join(ROOT, 'vite.config.ts'), 'utf8')).toContain('buildInfoPlugin()')
    expect(readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8')).toContain('<div className="settings-hint settings-version">{versionLine()}</div>')
  })
})
