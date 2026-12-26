import { Component, type ReactNode } from 'react'

interface SymbolBoundaryProps {
  /** What to show in its place if drawing fails. */
  fallback: ReactNode
  /** When this changes (another pin, another symbol), drawing is tried again. */
  watch?: unknown
  children: ReactNode
}

/**
 * A pin's picture is never what takes the app down.
 *
 * A symbol is the one part of a pin that is looked up and drawn from data
 * that arrives in other people's files. If drawing it ever throws, React
 * would take the whole app off the screen, and put it off again every time
 * that pin's row is shown. This catches the error where the picture is drawn
 * and shows `fallback` (a plain pin) instead: one pin looks wrong, the map,
 * the lists and every other pin keep working.
 */
export default class SymbolBoundary extends Component<SymbolBoundaryProps, { failed: boolean; watched: unknown }> {
  state = { failed: false, watched: this.props.watch }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  static getDerivedStateFromProps(props: SymbolBoundaryProps, state: { failed: boolean; watched: unknown }) {
    return Object.is(props.watch, state.watched) ? null : { failed: false, watched: props.watch }
  }

  componentDidCatch(error: unknown) {
    console.warn('[symbols] a symbol could not be drawn; showing a plain pin', error)
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
