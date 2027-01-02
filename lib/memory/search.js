// Local memory search: current-session raw vault + project/global curated memory
// + the existing long-term knowledge base (only when a cross-session scope is
// explicitly requested). No model calls.
import { existsSync, readFileSync } from 'node:fs'
import { contextFile, flushContextEvents } from '../context.js'
import { searchKnowledge } from '../kb/query.js'
import { loadIndex } from '../kb/store.js'
import {
  DEFAULT_PROJECT_TYPE,
  listProjectEntries,
  readProjectEntry,
  readSessionMemory,
} from './store.js'

function clip(s, n) {
  const t = String(s ?? '').replace(/\r/g, '').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

export function tokens(text) {
  const s = String(text ?? '').toLowerCase()
  const out = new Set()
  for (const word of s.match(/[a-z0-9_]{2,}/g) || []) out.add(word)
  for (const run of s.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
  }
  for (const part of s.match(/[\u4e00-\u9fff]/g) || []) out.add(part)
  return out
}

function scoreText(text, queryTokens, query = '') {
  const hay = String(text ?? '').toLowerCase()
  let score = 0
  for (const t of queryTokens) if (hay.includes(t)) score += t.length >= 2 ? 2 : 1
  if (query && hay.includes(String(query).toLowerCase())) score += 4
  return score
}

function readContextEntries(sessionId) {
  flushContextEvents()
  const file = contextFile(sessionId)
  if (!file || !existsSync(file)) return []
  let lines = []
  try {
    lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
  const out = []
  for (const line of lines) {
    try {
      const entry = JSON.parse(line)
      if (entry && typeof entry.text === 'string' && entry.text.trim()) out.push(entry)
    } catch {
      // ignore malformed line
    }
  }
  return out
}

function isMemoryInjectedText(text) {
  const s = String(text || '').trim()
  return s.startsWith('<autospec') || s.startsWith('【自动任务协议') || s.startsWith('【本次对话记忆') || s.startsWith('【上下文压缩后的记忆恢复')
}

export function searchSessionMemory(sessionId, query, limit = 5) {
  const base = readContextEntries(sessionId).filter((e) => !isMemoryInjectedText(e.text))
  const mem = readSessionMemory(sessionId)
  const scored = []
  const qTokens = tokens(query)
  for (const e of base) {
    const text = String(e.text || '')
    const score = query ? scoreText(text, qTokens, query) : 0
    if (query && score <= 0) continue
    scored.push({
      scope: 'session',
      id: `sess:${e.seq}`,
      seq: e.seq,
      type: e.type || 'event',
      at: e.at || 0,
      text: clip(text, 600),
      score,
    })
  }
  for (const p of mem.pinned || []) {
    const score = query ? scoreText(p.text, qTokens, query) : 0
    if (query && score <= 0) continue
    scored.push({ scope: 'session', id: `sess:pin:${p.id}`, seq: p.seq ?? null, type: 'pinned', at: p.at || 0, text: clip(p.text, 600), score })
  }
  scored.sort((a, b) => b.score - a.score || Number(b.at || 0) - Number(a.at || 0) || Number(b.seq ?? -1) - Number(a.seq ?? -1))
  return scored.slice(0, Math.max(1, Number(limit) || 5))
}

function projectEntryAllowed(entry, projectType, global) {
  if (global || !projectType) return true
  return entry.projectType === projectType || entry.projectType === DEFAULT_PROJECT_TYPE
}

export function searchProjectMemory({ query = '', projectType = '', global = false, limit = 5 } = {}) {
  const qTokens = tokens(query)
  const entries = listProjectEntries({ global: true, limit: 10000 }).filter((e) => projectEntryAllowed(e, projectType, global))
  const hits = []
  for (const e of entries) {
    const score = query ? scoreText([e.title, e.summary, e.tags?.join(' '), e.body].join('\n'), qTokens, query) : 0
    if (query && score <= 0) continue
    hits.push({
      scope: global ? 'global' : 'project',
      id: e.id,
      type: 'project-memory',
      title: e.title,
      snippet: clip(e.summary || e.body, 320),
      at: e.createdAt || 0,
      projectType: e.projectType,
      tags: e.tags || [],
      score,
    })
  }
  return hits.sort((a, b) => b.score - a.score || Number(b.at) - Number(a.at)).slice(0, Math.max(1, Number(limit) || 5))
}

export function searchKnowledgeMemory({ query = '', projectType = '', global = false, limit = 5 } = {}) {
  if (!global && !projectType) return []
  const hits = searchKnowledge({
    queryText: query,
    projectType: global ? '' : projectType,
    limit: Math.max(3, Number(limit) || 5),
  })
  return hits
    .filter((h) => global || h.projectType === projectType || h.projectType === DEFAULT_PROJECT_TYPE)
    .map((h) => ({
      scope: global ? 'global' : 'project',
      id: `kb:${h.id}`,
      type: 'knowledge',
      title: h.title,
      snippet: clip(h.summary, 300),
      at: null,
      projectType: h.projectType,
      contentType: h.contentType,
      path: h.path,
      score: h.score || 0,
    }))
}

export function memorySearch({ sessionId = '', query = '', scope = 'session', projectType = '', limit = 5 } = {}) {
  const lim = Math.max(1, Math.min(10, Number(limit) || 5))
  if (scope === 'session') return searchSessionMemory(sessionId, query, lim)
  if (scope !== 'project' && scope !== 'global') return []
  const global = scope === 'global'
  const projectHits = searchProjectMemory({ query, projectType, global, limit: lim })
  const kbHits = searchKnowledgeMemory({ query, projectType, global, limit: lim })
  return [...projectHits, ...kbHits].sort((a, b) => Number(b.score || 0) - Number(a.score || 0) || Number(b.at || 0) - Number(a.at || 0)).slice(0, lim)
}

export function readMemoryHit({ sessionId = '', scope = 'session', id = '', projectType = '' } = {}) {
  if (!id) return null
  if (scope === 'session') {
    const mem = readSessionMemory(sessionId)
    if (String(id).startsWith('sess:pin:')) {
      const pid = String(id).slice('sess:pin:'.length)
      const p = (mem.pinned || []).find((x) => x.id === pid)
      if (!p) return null
      return { scope: 'session', id, title: '置顶记忆', text: p.text, at: p.at, seq: p.seq }
    }
    const seq = Number(String(id).replace(/^sess:/, ''))
    if (!Number.isFinite(seq)) return null
    const entry = readContextEntries(sessionId).find((e) => Number(e.seq) === seq)
    if (!entry) return null
    return { scope: 'session', id: `sess:${entry.seq}`, title: `事件 #${entry.seq}`, text: entry.text, at: entry.at, seq: entry.seq, type: entry.type }
  }
  if (scope !== 'project' && scope !== 'global') return null
  const global = scope === 'global'
  if (String(id).startsWith('kb:')) {
    const kid = String(id).slice(3)
    const entry = loadIndex().entries.find((e) => e.id === kid)
    if (!entry) return null
    if (!global && projectType && entry.projectType !== projectType && entry.projectType !== DEFAULT_PROJECT_TYPE) return null
    return {
      scope,
      id,
      title: entry.title,
      text: [entry.summary, entry.body].filter(Boolean).join('\n\n'),
      projectType: entry.projectType,
      contentType: entry.contentType,
      path: entry.path,
    }
  }
  const entry = readProjectEntry(id)
  if (!entry) return null
  if (!projectEntryAllowed(entry, projectType, global)) return null
  return {
    scope,
    id,
    title: entry.title,
    text: entry.body,
    summary: entry.summary,
    projectType: entry.projectType,
    kind: entry.kind,
    sessionId: entry.sessionId,
    specId: entry.specId,
    at: entry.createdAt,
    tags: entry.tags,
  }
}
