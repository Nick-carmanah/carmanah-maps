/**
 * Every map credit fits on every page "Send this area as a map" makes. The
 * footer's notes get smaller when they wouldn't otherwise fit, and stop
 * writing when they are full even then (src/lib/geopdf-write.ts), so a credit
 * that grew could be cut without anyone seeing it. Written with the most
 * notes there can be (UTM grid, live fires with perimeters, heat detections
 * cut to their newest with too many squares) and read back with pdf.js.
 */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it } from 'vitest'
import { areaAt, buildGeoPdf, encodeRgbFlate, pageLayout, PAGE_SIZES, type MapArea, type PageSizeId } from '../src/lib/geopdf-write'
import { attributionLines } from '../src/lib/send-area'

function flatPiece(area: MapArea) {
  const rgba = new Uint8ClampedArray(8 * 8 * 4).fill(200)
  return { x: 0, y: 0, w: area.w, h: area.h, format: 'flate-rgb' as const, bytes: encodeRgbFlate(rgba, 8, 8), width: 8, height: 8 }
}

async function pageText(bytes: Uint8Array): Promise<string> {
  const doc = await getDocument({ data: bytes, useSystemFonts: false }).promise
  const page = await doc.getPage(1)
  const { items } = await page.getTextContent()
  return items.map((i) => ('str' in i ? i.str : '')).join(' ').replace(/\s+/g, ' ')
}

const heatSet = {
  source: 'nasa-firms',
  madeAt: Date.UTC(2026, 6, 1, 18, 0),
  hours: 120,
  bbox: [-141, 47.5, -112, 61.5],
  found: 211_865,
  thinned: 'oldest',
  detections: [{ lon: -120.5, lat: 58.3, t: Date.UTC(2026, 6, 1, 17, 5), sensor: 'viirs', sat: 'NOAA-20', conf: 'nominal', frp: 5, scanKm: 0.4, trackKm: 0.4 }],
}
// Heat detections with both of what a printed map can say it left out; and
// from NRCan, whose citation is the longest credit there is.
const creditsFor = (source: string) =>
  attributionLines(
    { liveFires: { fetchedAt: Date.UTC(2026, 6, 1, 18, 30), perimeters: true }, heat: { set: { ...heatSet, source }, at: Date.UTC(2026, 6, 1, 18, 30) } } as never,
    { heatSquaresCapped: true },
  )
const credits = creditsFor('nasa-firms')

describe('credits on a sent map', () => {
  it('include OpenStreetMap’s copyright address, the terrain’s sources and BC’s licence', () => {
    expect(credits.join(' ')).toContain('openstreetmap.org/copyright')
    expect(credits.join(' ')).toContain('Open Government Licence – Canada')
    expect(credits.join(' ')).toContain('Contains information licensed under the Open Government Licence – British Columbia.')
    expect(credits.join(' ')).toContain('Heat detections: NASA FIRMS, as of 2026-07-01 18:00 UTC')
  })

  for (const size of Object.keys(PAGE_SIZES) as PageSizeId[]) {
    for (const orientation of ['portrait', 'landscape'] as const) {
      it(`all fit, with the last line, on ${size} ${orientation}, with NRCan's heat credit too`, async () => {
        const layout = pageLayout(size, orientation)
        const area = areaAt([-120.34, 50.67], 12, layout.framePx)
        const nrcan = creditsFor('nrcan-cwfis')
        const bytes = await buildGeoPdf({
          title: 'K61067 2P14 2026-07-01',
          layout,
          area,
          pieces: [flatPiece(area)],
          grid: true,
          attribution: nrcan,
          generatedAt: new Date(2026, 6, 1, 11, 30),
        })
        const text = (await pageText(bytes)).replace(/- /g, '-').replace(/ /g, '')
        for (const line of nrcan) expect(text).toContain(line.replace(/ /g, '').slice(-40))
        expect(text).toContain('GeneratedbyCarmanahMaps')
      })

      it(`all fit, with the last line, on ${size} ${orientation}`, async () => {
        const layout = pageLayout(size, orientation)
        const area = areaAt([-120.34, 50.67], 12, layout.framePx)
        const bytes = await buildGeoPdf({
          title: 'K61067 2P14 2026-07-01',
          layout,
          area,
          pieces: [flatPiece(area)],
          grid: true,
          attribution: credits,
          generatedAt: new Date(2026, 6, 1, 11, 30),
        })
        const text = (await pageText(bytes)).replace(/- /g, '-').replace(/ /g, '')
        for (const line of credits) expect(text).toContain(line.replace(/ /g, '').slice(-40))
        expect(text).toContain('GeneratedbyCarmanahMaps')
      })
    }
  }
})
