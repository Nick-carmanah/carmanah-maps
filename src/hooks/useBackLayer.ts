import { useEffect, useRef } from 'react'
import { BackStack, type HistoryHost } from '../lib/back-stack'

let stack: BackStack | null = null

/**
 * While `open`, Android's back button (and an iPhone's swipe back) calls
 * `close` instead of leaving the page. The last one opened closes first.
 */
export function useBackLayer(open: boolean, close: () => void): void {
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (!open) return
    stack ??= new BackStack(window as unknown as HistoryHost)
    return stack.open(() => closeRef.current())
  }, [open])
}
