/**
 * The reader of built CSS for selectors the floor lacks (test/helpers/css-floor.ts):
 * it finds them, wherever they sit, and only them. The builds themselves are
 * checked in test/embedded-build.test.ts and test/notices.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { newerInSelectorList, selectorsTheFloorLacks, splitList } from './helpers/css-floor'

describe('selectors the floor lacks, in a style sheet', () => {
  it('finds :is() and :where(), alone or in a list, inside @media too', () => {
    expect(selectorsTheFloorLacks('.a .bar,html:is(.k,.s) .bar{display:none}')).toEqual([':is() (Chrome 88) in .a .bar,html:is(.k,.s) .bar'])
    expect(selectorsTheFloorLacks('@media (max-height:480px){.app :is(.x,.y){color:red}}')).toEqual([':is() (Chrome 88) in .app :is(.x,.y)'])
    expect(selectorsTheFloorLacks(':where(:root) :where(input){border:0}')).toEqual([':where() (Chrome 88) in :where(:root) :where(input)'])
  })

  it('finds :not() of a list or of more than one compound, not of one', () => {
    expect(newerInSelectorList("input:not([type='checkbox'],[type='range'])")).toEqual([':not() of a list (Chrome 88)'])
    expect(newerInSelectorList('a:not(.b .c)')).toEqual([':not() of a list (Chrome 88)'])
    expect(newerInSelectorList("input:not([type='checkbox']):not([type='range'])")).toEqual([])
    expect(newerInSelectorList('.caption:not(.from-map)')).toEqual([])
    // A comma or a space in a quoted value is no list.
    expect(newerInSelectorList('a:not([title="b, c d"])')).toEqual([])
  })

  it('finds :has(), nesting and newer at-rules', () => {
    expect(selectorsTheFloorLacks('.a:has(.b){color:red}')).toEqual([':has() (Chrome 105, iOS 15.4) in .a:has(.b)'])
    expect(selectorsTheFloorLacks('.a{color:red;& .b{color:blue}}')).toEqual(['nesting & (Chrome 112, iOS 16.5) in & .b'])
    expect(selectorsTheFloorLacks('@container (min-width:1px){.a{color:red}}')).toEqual(['@container (Chrome 105, iOS 16) in @container (min-width:1px)'])
    expect(selectorsTheFloorLacks('@layer base{.a{color:red}}')).toEqual(['@layer (Chrome 99, iOS 15.4) in @layer base'])
  })

  it(':focus-visible alone in its rule, as iOS before 15.4 needs it', () => {
    expect(newerInSelectorList('button:focus-visible,a:focus-visible')).toEqual([])
    expect(newerInSelectorList('button:focus,a:focus-visible')).toEqual([':focus-visible beside other selectors (iOS 15.4)'])
  })

  it('leaves alone what isn’t a selector, and what @supports selector() keeps from the old browsers', () => {
    expect(selectorsTheFloorLacks('.a::before{content:":is(x)"}.b{background:url("data:a{b}")}')).toEqual([])
    expect(selectorsTheFloorLacks('@keyframes k{0%{opacity:0}to{opacity:1}}')).toEqual([])
    expect(selectorsTheFloorLacks('@supports selector(:where(a)){:where(.a){color:red}}')).toEqual([])
    expect(selectorsTheFloorLacks('@supports (display:grid){.a:is(.b){color:red}}')).toEqual([':is() (Chrome 88) in .a:is(.b)'])
    expect(selectorsTheFloorLacks('.a,.b .c,.d>.e{color:red}@media (pointer:coarse){html.k .bar{display:none}}')).toEqual([])
  })

  it('splits a list at its own commas only', () => {
    expect(splitList('a:not(b, c), d[x="1,2"], e')).toEqual(['a:not(b, c)', 'd[x="1,2"]', 'e'])
  })
})
