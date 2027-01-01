// Isolated probe workspaces and deliverable diffing.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { writeTree } from './surface.js'

const SKIP = new Set(['.autospec-harness', '.git', 'node_modules'])

export function copyWorkspace(src, dest) {
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  cpSync(src, dest, {
    recursive: true,
    filter: (p) => !String(p).split(/[\\/]/).some((seg) => SKIP.has(seg)),
  })
  return dest
}

export function materializeHarness(workspace, tree) {
  const dir = join(workspace, '.autospec-harness')
  writeTree(dir, tree)
  return dir
}

function walkFiles(dir, base = dir, out = new Map()) {
  let list
  try {
    list = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of list) {
    if (SKIP.has(name)) continue
    const path = join(dir, name)
    let st
    try {
      st = statSync(path)
    } catch {
      continue
    }
    if (st.isDirectory()) walkFiles(path, base, out)
    else if (st.isFile()) out.set(relative(base, path).replace(/\\/g, '/'), { path, size: st.size })
  }
  return out
}

function readText(path, size) {
  if (size > 256 * 1024) return `[二进制或过大文件，${size} 字节]`
  try {
    const buf = readFileSync(path)
    if (buf.includes(0)) return `[二进制文件，${size} 字节]`
    return buf.toString('utf8')
  } catch {
    return ''
  }
}

export function diffWorkspace(sourceDir, workDir) {
  const before = walkFiles(sourceDir)
  const after = walkFiles(workDir)
  const files = []
  const deleted = []
  for (const [rel, meta] of after) {
    const prev = before.get(rel)
    if (!prev) {
      files.push({ path: rel, change: 'added', text: readText(meta.path, meta.size) })
    } else {
      const a = readFileSync(prev.path)
      const b = readFileSync(meta.path)
      if (!a.equals(b)) files.push({ path: rel, change: 'modified', text: readText(meta.path, meta.size) })
    }
  }
  for (const rel of before.keys()) {
    if (!after.has(rel)) deleted.push(rel)
  }
  return { files, deleted }
}

export function copyDirSafe(src, dest) {
  if (!existsSync(src)) return false
  cpSync(src, dest, { recursive: true })
  return true
}
