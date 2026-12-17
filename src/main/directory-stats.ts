import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

export interface DirectoryStats { exists: boolean; bytes: number; files: number }

const pendingScans = new Map<string, Promise<DirectoryStats>>()

/** Share overlapping diagnostics, but read fresh sizes after a scan completes. */
export function directoryStats(root: string, maxDepth = 14): Promise<DirectoryStats> {
  const key = `${maxDepth}\0${root}`
  const pending = pendingScans.get(key)
  if (pending) return pending
  const scan = collectDirectoryStats(root, maxDepth).finally(() => { pendingScans.delete(key) })
  pendingScans.set(key, scan)
  return scan
}

/** Bounded asynchronous traversal: never block Electron's window/input loop on
 * thousands of statSync calls, or follow junctions out of the selected tree. */
async function collectDirectoryStats(root: string, maxDepth: number): Promise<DirectoryStats> {
  const result: DirectoryStats = { exists: false, bytes: 0, files: 0 }
  const pending = [{ path: root, depth: 0 }]
  while (pending.length) {
    const batch = pending.splice(Math.max(0, pending.length - 32), 32)
    await Promise.all(batch.map(async ({ path, depth }) => {
      try {
        const st = await lstat(path)
        if (depth === 0) result.exists = true
        if (st.isSymbolicLink()) return
        if (st.isDirectory()) {
          if (depth >= maxDepth) return
          for (const child of await readdir(path, { withFileTypes: true })) {
            if (!child.isSymbolicLink()) pending.push({ path: join(path, child.name), depth: depth + 1 })
          }
        } else if (st.isFile()) {
          result.bytes += st.size; result.files++
        }
      } catch { /* Removed/inaccessible entries do not prevent showing other data. */ }
    }))
  }
  return result
}
