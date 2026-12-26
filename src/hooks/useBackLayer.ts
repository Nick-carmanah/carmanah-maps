import { useEffect, useRef } from 'react'
import { BackStack, type HistoryHost } from '../lib/back-stack'

let stack: BackStack | null = null
const theStack = () => (stack ??= new BackStack(window as unknown as HistoryHost))

/**
 * While `open`, Android's back button (and an iPhone's swipe back) calls
 * `close` instead of leaving the page. The last one opened closes first.
 * `kind` names the layer for useLayerOpens.
 */
export function useBackLayer(open: boolean, close: () => void, kind?: string): void {
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (!open) return
    return theStack().open(() => closeRef.current(), kind)
  }, [open, kind])
}

/**
 * Put away everything that is open (all that Back would close: a sheet, a
 * tool, the scanner), newest first, but what `keep` says to leave. Each is
 * asked by the kind it gave, if it gave one.
 */
export function closeLayers(keep: (kind?: string) => boolean): void {
  theStack().closeAll(keep)
}

/**
 * While `active`, hear of every layer that opens (anything Back would
 * close: a sheet, a tool, the scanner), with the kind it gave, if any.
 * For a sheet that should make way for whatever is opened next.
 */
export function useLayerOpens(active: boolean, onOpen: (kind?: string) => void): void {
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  useEffect(() => {
    if (!active) return
    return theStack().watch((kind) => onOpenRef.current(kind))
  }, [active])
}
