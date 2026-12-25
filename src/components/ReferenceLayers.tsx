import { useEffect, useState } from 'react'
import type { ReferenceGroupRow } from '../hooks/useReferenceLayers'
import { asOfLabel, type ReferencePack } from '../lib/reference-layers'
import './ReferenceLayers.css'

interface ReferenceLayersProps {
  groups: ReferenceGroupRow[]
  onToggleGroup: (name: string) => void
  onTogglePack: (packId: string) => void
  /** Fit the map to a pack's pins. */
  onFocusPack: (packId: string) => void
  /** Send the pack's original file to another phone or app. */
  onSharePack: (pack: ReferencePack) => void
  /** The panel has just opened: try again for anything that couldn't be read. */
  onShown?: () => void
}

const pins = (n: number) => `${n} pin${n === 1 ? '' : 's'}`

/**
 * "Built-in layers" in the Layers panel: one row per group (e.g. Medical
 * centres) with a master checkbox and its pin count, opening to one checkbox
 * per pack (one per fire centre). Read-only layers that ship with the app
 * (src/lib/reference-layers.ts); they are not part of My Data. Renders
 * nothing in a build that has no packs.
 */
export default function ReferenceLayers({
  groups,
  onToggleGroup,
  onTogglePack,
  onFocusPack,
  onSharePack,
  onShown,
}: ReferenceLayersProps) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  // This is mounted with the Layers panel, packs or no packs: opening the
  // panel is the moment to look again for packs that couldn't be read.
  useEffect(() => {
    onShown?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const toggleOpen = (name: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      return next
    })
  if (!groups.length) return null

  return (
    <>
      <div className="section-header">
        <span>Built-in layers</span>
      </div>
      {groups.map((group) => {
        const isOpen = open.has(group.name)
        const shown = group.packs.filter((p) => p.on).length
        return (
          <div key={group.name}>
            <div className="layer-row layer-group">
              <input
                type="checkbox"
                checked={group.state === 'on'}
                ref={(el) => {
                  if (el) el.indeterminate = group.state === 'mixed'
                }}
                onChange={() => onToggleGroup(group.name)}
                title={`Show/hide ${group.name}`}
                aria-label={`Show ${group.name}`}
              />
              <button
                className="tree-toggle"
                onClick={() => toggleOpen(group.name)}
                aria-label={isOpen ? `Collapse ${group.name}` : `Expand ${group.name}`}
                aria-expanded={isOpen}
              >
                {isOpen ? '▾' : '▸'}
              </button>
              <span
                className="name group-name"
                onClick={() => toggleOpen(group.name)}
                style={{ cursor: 'pointer' }}
              >
                {group.name}
                {group.count > 0 && <span className="meta"> · {group.count}</span>}
                <div className="meta">
                  {group.state === 'mixed' ? `${shown} of ${group.packs.length} shown · ` : ''}
                  Built in · read only
                </div>
              </span>
            </div>
            {isOpen &&
              group.packs.map(({ pack, on, count, failed }) => {
                const asOf = asOfLabel(pack.asOf)
                return (
                  <div className="layer-row sub-row reference-pack" key={pack.id}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => onTogglePack(pack.id)}
                      title={`Show/hide ${pack.title}`}
                      aria-label={`Show ${pack.title}`}
                    />
                    <span
                      className="name"
                      onClick={() => on && !failed && onFocusPack(pack.id)}
                      title={on && !failed ? 'Zoom to' : undefined}
                      style={{ cursor: on && !failed ? 'pointer' : undefined }}
                    >
                      {pack.title}
                      <div className="meta">
                        {failed
                          ? 'Could not be loaded'
                          : [count != null && pins(count), asOf && `as of ${asOf}`].filter(Boolean).join(' · ')}
                      </div>
                      {pack.credit && <div className="meta reference-credit">{pack.credit}</div>}
                    </span>
                    <span className="export-btns">
                      <button
                        onClick={() => onSharePack(pack)}
                        title={`Share "${pack.title}" as its original KML file (opens in Avenza and Google Earth)`}
                      >
                        Share
                      </button>
                    </span>
                  </div>
                )
              })}
          </div>
        )
      })}
    </>
  )
}
