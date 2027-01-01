// Local file store for the wish engine. No external dependencies.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { defaultPolicy, SEED_RULES } from './policy.js'
import { defaultProfile } from './profile.js'

export const ACTIVE_STATUSES = new Set(['draft', 'clarify', 'contracted', 'executing', 'reviewing', 'reopened'])
export const FINISHED_STATUSES = new Set(['accepted', 'failed', 'abandoned'])

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function rootDir() {
  return join(dshHome(), 'wish-engine')
}

export function stateFile() {
  return join(rootDir(), 'state.json')
}

export function wishDir() {
  return join(rootDir(), 'wishes')
}

export function contextDir() {
  return join(rootDir(), 'context')
}

export function policyDir() {
  return join(rootDir(), 'policy')
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

export function atomicWrite(file, text) {
  ensureDir(dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, file)
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // ignore cleanup failure
    }
    throw error
  }
}

function readJson(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
}

export function deriveTitle(text, max = 16) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return '未命名愿望'
  const chars = Array.from(clean)
  return chars.length > max ? chars.slice(0, max).join('') + '…' : clean
}

export function defaultState() {
  return {
    v: 1,
    createdAt: Date.now(),
    policy: defaultPolicy(),
    profile: defaultProfile(),
    stats: { opinions: 0, opinionsGood: 0, opinionsBad: 0, sparks: 0, blinds: 0 },
    sessions: {},
    skillIndex: { at: 0, skills: [] },
    opinions: [],
    sparks: [],
    blinds: [],
  }
}

function normalizePolicy(raw) {
  const base = defaultPolicy()
  if (!raw || typeof raw !== 'object') return base
  const rules = Array.isArray(raw.rules) && raw.rules.length > 0
    ? raw.rules.filter((r) => r && typeof r.id === 'string' && typeof r.text === 'string').map((r) => ({
      id: r.id,
      source: r.source === 'auto' ? 'auto' : 'seed',
      text: r.text,
    }))
    : SEED_RULES.map((r) => ({ ...r }))
  const merged = { ...base, ...raw, rules }
  merged.version = Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1
  merged.history = Array.isArray(raw.history) ? raw.history.slice(-12) : []
  merged.candidate = raw.candidate && typeof raw.candidate === 'object' ? raw.candidate : null
  merged.frozen = raw.frozen === true
  merged.rollbackStreak = Number.isInteger(raw.rollbackStreak) ? raw.rollbackStreak : 0
  merged.lastCandidateAt = Number.isFinite(raw.lastCandidateAt) ? raw.lastCandidateAt : 0
  return merged
}

export function normalizeState(raw) {
  const base = defaultState()
  if (!raw || typeof raw !== 'object') return base
  return {
    ...base,
    ...raw,
    policy: normalizePolicy(raw.policy),
    profile: {
      domains: raw.profile && typeof raw.profile.domains === 'object' && raw.profile.domains !== null ? raw.profile.domains : {},
      glossary: raw.profile && Array.isArray(raw.profile.glossary) ? raw.profile.glossary.slice(-40) : [],
    },
    stats: { ...base.stats, ...(raw.stats && typeof raw.stats === 'object' ? raw.stats : {}) },
    sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
    skillIndex: raw.skillIndex && typeof raw.skillIndex === 'object' ? raw.skillIndex : { at: 0, skills: [] },
    opinions: Array.isArray(raw.opinions) ? raw.opinions.slice(0, 30) : [],
    sparks: Array.isArray(raw.sparks) ? raw.sparks.slice(0, 30) : [],
    blinds: Array.isArray(raw.blinds) ? raw.blinds.slice(0, 20) : [],
  }
}

export function loadState() {
  return normalizeState(readJson(stateFile(), null))
}

export function saveState(state) {
  atomicWrite(stateFile(), JSON.stringify(state, null, 2))
}

export function mutateState(fn) {
  const state = loadState()
  const result = fn(state)
  saveState(state)
  return result
}

// ── wish records ────────────────────────────────────────────────

export function emptyWish({ id, sessionId, text, title, parentId, policyVersion, domain }) {
  const now = Date.now()
  return {
    id: id || makeId('wish'),
    parentId: parentId || null,
    sessionId: sessionId || null,
    title: title || deriveTitle(text),
    anchor: String(text ?? '').trim(),
    domain: domain || '通用',
    status: 'draft',
    source: 'local',
    interpretation: '',
    deliverable: '',
    criteria: [],
    nonGoals: [],
    assumptions: [],
    firstStep: '',
    risk: '',
    blindspots: [],
    opinion: null,
    evidence: [],
    attempts: [],
    children: [],
    policyVersion: Number.isInteger(policyVersion) ? policyVersion : 1,
    createdAt: now,
    updatedAt: now,
  }
}

export function normalizeWish(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null
  const base = emptyWish({
    id: raw.id,
    sessionId: raw.sessionId,
    text: raw.anchor || raw.title || '',
    title: raw.title,
    parentId: raw.parentId,
    policyVersion: raw.policyVersion,
    domain: raw.domain,
  })
  return {
    ...base,
    ...raw,
    criteria: Array.isArray(raw.criteria) ? raw.criteria : [],
    nonGoals: Array.isArray(raw.nonGoals) ? raw.nonGoals : [],
    assumptions: Array.isArray(raw.assumptions) ? raw.assumptions : [],
    blindspots: Array.isArray(raw.blindspots) ? raw.blindspots : [],
    evidence: Array.isArray(raw.evidence) ? raw.evidence : [],
    attempts: Array.isArray(raw.attempts) ? raw.attempts.slice(-30) : [],
    children: Array.isArray(raw.children) ? raw.children : [],
  }
}

function wishFile(id) {
  const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '')
  return join(wishDir(), `${safe}.json`)
}

export function saveWish(wish) {
  wish.updatedAt = Date.now()
  atomicWrite(wishFile(wish.id), JSON.stringify(wish, null, 2))
  return wish
}

export function loadWish(id) {
  if (!id) return null
  return normalizeWish(readJson(wishFile(id), null))
}

export function listWishes() {
  let files = []
  try {
    files = readdirSync(wishDir()).filter((f) => f.endsWith('.json'))
  } catch {
    return []
  }
  const wishes = []
  for (const file of files) {
    const w = normalizeWish(readJson(join(wishDir(), file), null))
    if (w) wishes.push(w)
  }
  wishes.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  return wishes
}

export function latestActiveWish(wishes, sessionId) {
  const list = Array.isArray(wishes) ? wishes : listWishes()
  if (sessionId) {
    const found = list.find((w) => w.sessionId === sessionId && ACTIVE_STATUSES.has(w.status))
    if (found) return found
    return null
  }
  return list.find((w) => ACTIVE_STATUSES.has(w.status)) || null
}

export function findWishForSession(wishes, sessionId, wishId) {
  if (wishId) return (wishes || []).find((w) => w.id === wishId) || null
  return latestActiveWish(wishes, sessionId)
}

export function activeCount(wishes, sessionId) {
  return (wishes || []).filter(
    (w) => ACTIVE_STATUSES.has(w.status) && (!sessionId || w.sessionId === sessionId),
  ).length
}

export function childrenOf(wishes, parentId) {
  return (wishes || []).filter((w) => w.parentId === parentId)
}

// ── append-only logs ────────────────────────────────────────────

export function appendLog(name, entry) {
  const file = join(rootDir(), name)
  ensureDir(dirname(file))
  appendFileSync(file, JSON.stringify({ at: Date.now(), ...entry }) + '\n', 'utf8')
}

export function readLog(name, limit = 50) {
  const file = join(rootDir(), name)
  try {
    if (!existsSync(file)) return []
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
    return lines.slice(-limit).map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    }).filter(Boolean)
  } catch {
    return []
  }
}

export function audit(kind, detail = {}) {
  try {
    appendLog('audit.jsonl', { kind, ...detail })
  } catch {
    // audit failure never breaks a user action
  }
}

export function fileSizeSafe(file) {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}
