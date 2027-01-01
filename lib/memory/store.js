// Local memory store: per-conversation working memory and project/global entries.
// No network, no model calls, no dependency on the knowledge base index.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { rootDir, atomicWrite } from '../store.js'

export const DEFAULT_PROJECT_TYPE = '通用'

export function memoryRoot() {
  return join(rootDir(), 'memory')
}

export function sessionsDir() {
  return join(memoryRoot(), 'sessions')
}

export function projectsDir() {
  return join(memoryRoot(), 'projects')
}

export function safePart(value, fallback = '未分类') {
  const s = String(value ?? '').replace(/[\\/]+/g, '_').replace(/\.\.+/g, '_').trim()
  return s || fallback
}

export function newMemoryId(prefix = 'mem') {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(2).toString('hex')}`
}

export function stableMemoryId(seed, prefix = 'mem') {
  return `${prefix}_${createHash('sha1').update(String(seed)).digest('hex').slice(0, 16)}`
}

export function sessionMemoryFile(sessionId) {
  return join(sessionsDir(), `${safePart(sessionId, 'unknown')}.json`)
}

export function projectDir(projectType) {
  return join(projectsDir(), safePart(projectType, DEFAULT_PROJECT_TYPE))
}

export function projectEntryFile(projectType, id) {
  return join(projectDir(projectType), `${safePart(id, 'entry')}.json`)
}

export function ensureMemoryDirs() {
  atomicWrite(join(sessionsDir(), '.keep'), '')
  atomicWrite(join(projectsDir(), '.keep'), '')
}

export function defaultSessionMemory(sessionId) {
  return {
    v: 1,
    sessionId: sessionId || '',
    projectType: DEFAULT_PROJECT_TYPE,
    lastSeq: 0,
    recentUser: [],
    pinned: [],
    compactions: [],
    consulted: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

function normalizeSessionMemory(raw, sessionId) {
  const base = defaultSessionMemory(raw?.sessionId || sessionId)
  if (!raw || typeof raw !== 'object') return base
  const recentUser = Array.isArray(raw.recentUser)
    ? raw.recentUser.filter((x) => x && typeof x.text === 'string').slice(-8).map((x) => ({
      text: String(x.text).slice(0, 800),
      at: Number(x.at) || 0,
      seq: Number.isFinite(x.seq) ? x.seq : null,
    }))
    : []
  const pinned = Array.isArray(raw.pinned)
    ? raw.pinned.filter((x) => x && typeof x.text === 'string').slice(-20).map((x) => ({
      id: x.id || newMemoryId('pin'),
      text: String(x.text).slice(0, 600),
      at: Number(x.at) || 0,
      seq: Number.isFinite(x.seq) ? x.seq : null,
    }))
    : []
  const compactions = Array.isArray(raw.compactions) ? raw.compactions.slice(-20) : []
  const consulted = Array.isArray(raw.consulted) ? raw.consulted.slice(-40) : []
  return {
    ...base,
    ...raw,
    sessionId: raw.sessionId || sessionId || '',
    projectType: raw.projectType || DEFAULT_PROJECT_TYPE,
    lastSeq: Number.isFinite(raw.lastSeq) ? raw.lastSeq : 0,
    recentUser,
    pinned,
    compactions,
    consulted,
    createdAt: Number(raw.createdAt) || base.createdAt,
    updatedAt: Number(raw.updatedAt) || base.updatedAt,
  }
}

export function readSessionMemory(sessionId) {
  const file = sessionMemoryFile(sessionId)
  try {
    if (!existsSync(file)) return defaultSessionMemory(sessionId)
    return normalizeSessionMemory(JSON.parse(readFileSync(file, 'utf8')), sessionId)
  } catch {
    return defaultSessionMemory(sessionId)
  }
}

export function writeSessionMemory(mem) {
  const normalized = normalizeSessionMemory(mem, mem?.sessionId || '')
  normalized.updatedAt = Date.now()
  atomicWrite(sessionMemoryFile(normalized.sessionId), JSON.stringify(normalized, null, 2) + '\n')
  return normalized
}

export function updateSessionMemory(sessionId, fn) {
  const mem = readSessionMemory(sessionId)
  const result = fn(mem) || mem
  return writeSessionMemory(result)
}

export function writeProjectEntry(entry) {
  const projectType = entry?.projectType || DEFAULT_PROJECT_TYPE
  const id = entry?.id || newMemoryId('mem')
  const record = {
    v: 1,
    id,
    projectType,
    title: String(entry?.title || '未命名记忆').slice(0, 120),
    summary: String(entry?.summary || '').slice(0, 300),
    body: String(entry?.body || '').slice(0, 12000),
    tags: Array.isArray(entry?.tags) ? entry.tags.map(String).slice(0, 20) : [],
    kind: entry?.kind || 'note',
    sessionId: entry?.sessionId || '',
    specId: entry?.specId || '',
    status: entry?.status || '',
    createdAt: Number(entry?.createdAt) || Date.now(),
    updatedAt: Date.now(),
  }
  atomicWrite(projectEntryFile(projectType, id), JSON.stringify(record, null, 2) + '\n')
  return record
}

export function readProjectEntry(id, projectType = '') {
  if (!id) return null
  if (projectType) {
    const file = projectEntryFile(projectType, id)
    try {
      if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // ignore
    }
  }
  const all = listProjectEntries({ limit: 100000 })
  return all.find((e) => e.id === id) || null
}

export function listProjectEntries({ projectType = '', global = false, limit = 200 } = {}) {
  const root = projectsDir()
  let dirs = []
  try {
    dirs = readdirSync(root).filter((name) => {
      if (name.startsWith('.')) return false
      try {
        return statSync(join(root, name)).isDirectory()
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
  if (!global && projectType) dirs = dirs.filter((d) => d === safePart(projectType, DEFAULT_PROJECT_TYPE))
  const entries = []
  for (const dir of dirs) {
    let files = []
    try {
      files = readdirSync(join(root, dir)).filter((f) => f.endsWith('.json'))
    } catch {
      continue
    }
    for (const file of files) {
      try {
        const entry = JSON.parse(readFileSync(join(root, dir, file), 'utf8'))
        if (entry && typeof entry.id === 'string') entries.push(entry)
      } catch {
        // skip malformed entry
      }
    }
  }
  entries.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0) || String(b.id).localeCompare(String(a.id)))
  return Number(limit) > 0 ? entries.slice(0, Number(limit)) : entries
}

export function projectTypes() {
  try {
    return readdirSync(projectsDir()).filter((name) => {
      if (name.startsWith('.')) return false
      try {
        return statSync(join(projectsDir(), name)).isDirectory()
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
}
