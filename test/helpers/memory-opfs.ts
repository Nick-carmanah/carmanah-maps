/**
 * The browser's own file storage (OPFS), in memory, as far as
 * src/lib/storage/files.ts uses it: folders, files written through a
 * writable that commits on close (as browsers do), and removing. Install it
 * with `install()` (stubs `navigator.storage` and `FileSystemFileHandle`).
 *
 * `failWrites(test)` makes a write of a file whose path passes `test` fail on
 * close, leaving the file as it was, as a browser does; `failReads(test)`
 * makes reading such a file fail.
 */
import { vi } from 'vitest'

type Entry = DirNode | FileNode
interface FileNode {
  kind: 'file'
  data: Uint8Array
}
interface DirNode {
  kind: 'directory'
  children: Map<string, Entry>
}

const notFound = (name: string) => new DOMException(`${name} not found`, 'NotFoundError')

export function memoryOpfs() {
  const top: DirNode = { kind: 'directory', children: new Map() }
  let failing: ((path: string) => boolean) | null = null
  let unreadable: ((path: string) => boolean) | null = null
  const writes: string[] = []

  class MemoryFileHandle {
    readonly kind = 'file'
    constructor(
      readonly name: string,
      private node: FileNode,
      private path: string,
    ) {}
    async getFile(): Promise<File> {
      if (unreadable?.(this.path)) throw new DOMException(`reading ${this.path} failed`, 'NotReadableError')
      return new File([this.node.data.slice() as BlobPart], this.name)
    }
    async createWritable(opts?: { keepExistingData?: boolean }) {
      let buffer = opts?.keepExistingData ? this.node.data.slice() : new Uint8Array(0)
      let at = 0
      const node = this.node
      const path = this.path
      return {
        async seek(position: number) {
          at = position
        },
        async write(chunk: unknown) {
          const bytes =
            chunk instanceof Blob
              ? new Uint8Array(await chunk.arrayBuffer())
              : typeof chunk === 'string'
                ? new TextEncoder().encode(chunk)
                : chunk instanceof ArrayBuffer
                  ? new Uint8Array(chunk)
                  : new Uint8Array((chunk as ArrayBufferView).buffer, (chunk as ArrayBufferView).byteOffset, (chunk as ArrayBufferView).byteLength)
          const out = new Uint8Array(Math.max(buffer.length, at + bytes.length))
          out.set(buffer)
          out.set(bytes, at)
          buffer = out
          at += bytes.length
        },
        async close() {
          if (failing?.(path)) throw new DOMException(`writing ${path} failed`, 'InvalidStateError')
          node.data = buffer
          writes.push(path)
        },
        async abort() {},
      }
    }
  }

  const dirHandle = (node: DirNode, path: string): unknown => ({
    kind: 'directory',
    async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
      let child = node.children.get(name)
      if (!child) {
        if (!opts?.create) throw notFound(name)
        child = { kind: 'directory', children: new Map() }
        node.children.set(name, child)
      }
      if (child.kind !== 'directory') throw new DOMException(`${name} is a file`, 'TypeMismatchError')
      return dirHandle(child, path ? `${path}/${name}` : name)
    },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      let child = node.children.get(name)
      if (!child) {
        if (!opts?.create) throw notFound(name)
        child = { kind: 'file', data: new Uint8Array(0) }
        node.children.set(name, child)
      }
      if (child.kind !== 'file') throw new DOMException(`${name} is a folder`, 'TypeMismatchError')
      return new MemoryFileHandle(name, child, path ? `${path}/${name}` : name)
    },
    async removeEntry(name: string, opts?: { recursive?: boolean }) {
      const child = node.children.get(name)
      if (!child) throw notFound(name)
      if (child.kind === 'directory' && child.children.size && !opts?.recursive) {
        throw new DOMException(`${name} isn't empty`, 'InvalidModificationError')
      }
      node.children.delete(name)
    },
    async *keys() {
      yield* [...node.children.keys()]
    },
  })

  const find = (path: string): Entry | undefined => {
    let at: Entry = top
    for (const name of path.split('/')) {
      if (at.kind !== 'directory') return undefined
      const next = at.children.get(name)
      if (!next) return undefined
      at = next
    }
    return at
  }

  return {
    root: dirHandle(top, ''),
    /** Every file, `a/b/c`, sorted. */
    paths(): string[] {
      const out: string[] = []
      const walk = (node: Entry, prefix: string) => {
        if (node.kind === 'file') out.push(prefix)
        else for (const [name, child] of node.children) walk(child, prefix ? `${prefix}/${name}` : name)
      }
      walk(top, '')
      return out.sort()
    },
    put(path: string, data: string | Uint8Array) {
      const parts = path.split('/')
      let at: DirNode = top
      for (const name of parts.slice(0, -1)) {
        if (!at.children.has(name)) at.children.set(name, { kind: 'directory', children: new Map() })
        at = at.children.get(name) as DirNode
      }
      at.children.set(parts[parts.length - 1], { kind: 'file', data: typeof data === 'string' ? new TextEncoder().encode(data) : data })
    },
    text(path: string): string | undefined {
      const node = find(path)
      return node?.kind === 'file' ? new TextDecoder().decode(node.data) : undefined
    },
    /** Files written since install, by path. */
    writes,
    failWrites(test: ((path: string) => boolean) | null) {
      failing = test
    },
    failReads(test: ((path: string) => boolean) | null) {
      unreadable = test
    },
    install() {
      vi.stubGlobal('navigator', { ...globalThis.navigator, storage: { getDirectory: async () => this.root } })
      vi.stubGlobal('FileSystemFileHandle', MemoryFileHandle)
    },
  }
}
