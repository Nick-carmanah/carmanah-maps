/**
 * Is this file a PDF, going by its first bytes? Kept apart from the importers
 * (importers.ts re-exports it) so that code which only has to tell a PDF from
 * a layer file doesn't pull every importer in with it.
 */

/** How far into a file the "%PDF-" header may start (PDF 1.7, Annex H.3). */
export const PDF_HEADER_WINDOW = 1024

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b

/** Do these first bytes of a file say it is a PDF? A zip never is, even when
 * a PDF stored inside it puts "%PDF-" near the start. */
export function isPdfBytes(head: Uint8Array): boolean {
  if (isZip(head)) return false
  return new TextDecoder('latin1').decode(head.subarray(0, PDF_HEADER_WINDOW)).includes('%PDF-')
}
