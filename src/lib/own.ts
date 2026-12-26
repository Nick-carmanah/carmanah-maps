/**
 * Looking something up by text that came from a file.
 *
 * A plain object answers to more names than the ones written in it:
 * `table['constructor']` is a function and `table['__proto__']` is an object,
 * for every table. An icon called "constructor.png" or "__proto__.png" must
 * find nothing, not one of those. Any table that is indexed by text from a
 * file, a link or another app goes through `own` (or is a Map).
 */

/** `table[key]`, only if `key` is one of the entries written in the table. */
export function own<T>(table: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined
}

/** A name every plain object already answers to ("constructor", "toString", "__proto__"…). */
export function isObjectMemberName(name: string): boolean {
  return name in Object.prototype
}
