/**
 * The built-in functions Safari on iOS 15 doesn't have, added where missing
 * (src/lib/old-safari.ts says which and why). Alone in this file, with
 * nothing imported: the build also writes it out as a script of its own,
 * `old-safari-workers.js`, for MapLibre's workers (build/old-safari-workers.ts).
 */
export function fillIn(): void {
  const add = (on: object, name: string, value: unknown) => {
    if (!(name in on)) Object.defineProperty(on, name, { value, writable: true, configurable: true })
  }
  const at = function (this: ArrayLike<unknown>, n: number) {
    const i = Math.trunc(n) || 0
    return this[i < 0 ? this.length + i : i]
  }
  add(Object, 'hasOwn', (o: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(o, key))
  add(Array.prototype, 'at', at)
  add(String.prototype, 'at', at)
  add(Object.getPrototypeOf(Int8Array.prototype) as object, 'at', at) // every typed array
  add(Array.prototype, 'toReversed', function (this: unknown[]) {
    return this.slice().reverse()
  })
}
