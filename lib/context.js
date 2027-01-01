// Local context vault, token pressure, deterministic pruning and pre-step note building.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { contextDir, ACTIVE_STATUSES } from './store.js'
import { detectDomain, profileHint, getLevel, styleLine, DEFAULT_DOMAIN } from './profile.js'
import { routeSkills } from './skills.js'

export function safeSession(sessionId) {
  return String(sessionId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)
}

export function contextFile(sessionId) {
  return join(contextDir(), `${safeSession(sessionId)}.jsonl`)
}

export function clipLines(text, max) {
  const s = String(text ?? '')
  const chars = Array.from(s)
  if (chars.length <= max) return s
  return chars.slice(0, max - 1).join('') + '…'
}

function flattenContent(value, depth = 0) {
  if (depth > 5 || value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((v) => flattenContent(v, depth + 1)).filter(Boolean).join('\n')
  if (typeof value !== 'object') return ''
  if (typeof value.text === 'string') return value.text
  if (value.content !== undefined) return flattenContent(value.content, depth + 1)
  if (value.message !== undefined) return flattenContent(value.message, depth + 1)
  if (value.result !== undefined) return flattenContent(value.result, depth + 1)
  if (value.output !== undefined) return flattenContent(value.output, depth + 1)
  return ''
}

export function extractEventText(event) {
  try {
    if (!event || typeof event !== 'object') return ''
    return flattenContent(event.data) || ''
  } catch {
    return ''
  }
}

export function recordContextEvent(sessionId, event) {
  if (!sessionId || !event || typeof event !== 'object') return null
  const text = extractEventText(event)
  if (!text.trim()) return null
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 16)
  const entry = {
    seq: event.seq,
    type: event.type,
    at: Date.now(),
    hash,
    chars: text.length,
    text: clipLines(text, 20000),
  }
  try {
    mkdirSync(contextDir(), { recursive: true })
    appendFileSync(contextFile(sessionId), JSON.stringify(entry) + '\n', 'utf8')
  } catch {
    // vault failure must never break the conversation
  }
  return entry
}

function latestContextFile() {
  try {
    const files = readdirSync(contextDir())
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f, m: statSync(join(contextDir(), f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)
    return files[0] ? join(contextDir(), files[0].f) : null
  } catch {
    return null
  }
}

export function searchContext(sessionId, query, limit = 5) {
  const file = sessionId ? contextFile(sessionId) : latestContextFile()
  if (!file || !existsSync(file)) return []
  let lines = []
  try {
    lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
  const q = String(query || '').trim().toLowerCase()
  const results = []
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry
    try {
      entry = JSON.parse(lines[i])
    } catch {
      continue
    }
    if (!entry?.text) continue
    if (q && !entry.text.toLowerCase().includes(q)) continue
    results.push({
      seq: entry.seq,
      type: entry.type,
      at: entry.at,
      hash: entry.hash,
      text: clipLines(entry.text, 400),
    })
    if (results.length >= limit) break
  }
  return results
}

export function contextStats(engine, shared, sessionId) {
  let pressureTokens
  let contextWindow
  try {
    const tokenMeter = engine?.get?.('tokenMeter')
    const agents = engine?.agents
    const agent = agents?.get?.(sessionId)
    const session = agent?.session
    if (tokenMeter && session && typeof tokenMeter.contextPressure === 'function') {
      const p = tokenMeter.contextPressure(session)
      pressureTokens = p?.pressureTokens
      contextWindow = p?.contextWindow
    }
  } catch {
    // ignore and fall back to cache
  }
  if (pressureTokens === undefined) {
    const cached = shared?.pressure?.get?.(sessionId)
    if (cached) {
      pressureTokens = cached.pressureTokens
      contextWindow = cached.contextWindow
    }
  }
  const windowN = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 128000
  const pressure = Number.isFinite(pressureTokens) ? pressureTokens : 0
  const percent = Math.max(0, Math.min(999, Math.round((pressure / windowN) * 100)))
  return { pressureTokens: pressure || 0, contextWindow: windowN, percent, estimated: !Number.isFinite(pressureTokens) }
}

export function notePressure(shared, sessionId, p) {
  try {
    if (!shared.pressure) shared.pressure = new Map()
    if (p && (Number.isFinite(p.pressureTokens) || Number.isFinite(p.contextWindow))) {
      shared.pressure.set(sessionId, { ...(shared.pressure.get(sessionId) || {}), ...p, at: Date.now() })
    }
  } catch {
    // ignore
  }
}

export function pruneSession(engine, session) {
  try {
    const pruner = engine?.get?.('toolResultPruner')
    if (!pruner || typeof pruner.pruneSession !== 'function' || !session) {
      return { ok: false, reason: 'unavailable' }
    }
    const result = pruner.pruneSession(session)
    return { ok: true, result }
  } catch (error) {
    return { ok: false, reason: String(error?.message ?? error) }
  }
}

export function autoPruneIfNeeded(shared, agent) {
  try {
    const engine = shared.engine
    if (!engine || !agent?.session) return false
    const p = contextStats(engine, shared, agent.session.id ?? agent.id)
    if (p.percent < 60 || p.estimated) return false
    const res = pruneSession(engine, agent.session)
    if (res.ok) {
      shared.lastPruneAt = Date.now()
    }
    return res.ok
  } catch {
    return false
  }
}

export function makeSnapshotMessage(text) {
  const content = String(text || '').trim()
  if (!content) return null
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: `<wish-engine>\n${content}\n</wish-engine>` }],
    source: {
      kind: 'wish-engine',
      form: 'snapshot',
      sections: [{ name: 'wish-engine', text: content }],
    },
  }
}

export function buildContextNote({ state, wishes, sessionId, queryText = '', zh = true }) {
  const parts = []
  try {
    const active = (wishes || []).find(
      (w) => w.sessionId === sessionId && ['draft', 'contracted', 'executing', 'reviewing', 'reopened'].includes(w.status),
    )
    const detected = detectDomain(queryText || active?.anchor || '')
    const domain = active?.domain || detected.domain || DEFAULT_DOMAIN
    const level = getLevel(state, domain)
    const style = `${domain} = ${level}（${zh ? ['新手', '入门', '熟悉', '熟练', '专家'][level] : ['Novice', 'Beginner', 'Familiar', 'Proficient', 'Expert'][level]}）。${styleLine(level, zh)}`
    parts.push(`用户画像：${style}`)

    if (active) {
      const crit = (active.criteria || [])
        .slice(0, 3)
        .map((c, i) => `C${i + 1} ${clipLines(c.text, 32)}`)
        .join('；')
      parts.push(`当前愿望《${clipLines(active.title, 20)}》${crit ? '，验收：' + crit : ''}。完成后用 wish_review 核验。`)
    }

    const candidates = routeSkills(state?.skillIndex?.skills || [], {
      query: queryText || active?.anchor || '',
      domain,
      stage: active ? (active.status === 'reviewing' ? 'review' : 'execute') : '',
      limit: 2,
    })
    if (candidates.length) parts.push(`技能候选：${candidates.map((c) => c.name).join('、')}（按需调用）。`)
  } catch {
    // never fail the turn
  }
  const text = parts.join('\n')
  return text.length > 600 ? text.slice(0, 599) + '…' : text
}
