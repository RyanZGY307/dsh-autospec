// Local file store for the spec protocol. No external dependencies.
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
import { defaultProfile } from './profile.js'
import { defaultRsiState, normalizeRsiState } from './rsi/state.js'
import { defaultTeamState, normalizeTeamState } from './team/state.js'

export const ACTIVE_STATUSES = new Set(['draft', 'clarify', 'contracted', 'executing', 'reviewing', 'reopened'])
export const FINISHED_STATUSES = new Set(['accepted', 'failed', 'abandoned'])
export const ATTEMPT_LIMIT = 60

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function rootDir() {
  return join(dshHome(), 'autospec')
}

export function stateFile() {
  return join(rootDir(), 'state.json')
}

export function specDir() {
  return join(rootDir(), 'specs')
}

export function contextDir() {
  return join(rootDir(), 'context')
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
    } catch (cleanupError) {
      // cleanup failure must not hide the original write error
    }
    throw error
  }
}

function readJson(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    reportDegraded('store-read-json', error)
    return fallback
  }
}

export function isAbortError(error, signal = null) {
  if (signal?.aborted) return true
  return error?.name === 'AbortError' || error?.code === 'aborted' || error?.code === 'ABORT_ERR'
}

export function reportInternalError(where, error) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  try {
    appendLog('audit.jsonl', { kind: 'internal-error', where, message: String(message).slice(0, 500) })
  } catch (logError) {
    // the audit log itself is unavailable; never break the caller
  }
}

export function reportDegraded(where, error) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  try {
    appendLog('audit.jsonl', { kind: 'degraded', where, message: String(message).slice(0, 300) })
  } catch (logError) {
    // the audit log itself is unavailable; never break the caller
  }
}

export function isProgramError(error) {
  return error instanceof ReferenceError || error instanceof TypeError || error instanceof SyntaxError
}

export function reportCaught(where, error) {
  if (isProgramError(error)) reportInternalError(where, error)
  else reportDegraded(where, error)
}

export function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
}

export function deriveTitle(text, max = 16) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return '未命名任务'
  const chars = Array.from(clean)
  return chars.length > max ? chars.slice(0, max).join('') + '…' : clean
}

export function defaultState() {
  return {
    v: 1,
    createdAt: Date.now(),
    rsi: defaultRsiState(),
    team: defaultTeamState(),
    profile: defaultProfile(),
    sessions: {},
    skillIndex: { at: 0, skills: [] },
  }
}

export function normalizeState(raw) {
  const base = defaultState()
  if (!raw || typeof raw !== 'object') return base
  const rsi = normalizeRsiState(raw.rsi)
  if (!raw.rsi && raw.policy && Array.isArray(raw.policy.rules)) {
    rsi.legacyRules = raw.policy.rules
      .filter((r) => r && typeof r.text === 'string')
      .map((r) => r.text)
      .slice(0, 20)
  }
  // Legacy fields from the removed spark/opinion/blindspot generation are
  // read-and-ignored: they are stripped so they are never written back.
  const {
    policy: _legacyPolicy,
    stats: _legacyStats,
    opinions: _legacyOpinions,
    sparks: _legacySparks,
    blinds: _legacyBlinds,
    ...rest
  } = raw
  return {
    ...base,
    ...rest,
    rsi,
    team: normalizeTeamState(raw.team),
    profile: {
      domains: raw.profile && typeof raw.profile.domains === 'object' && raw.profile.domains !== null ? raw.profile.domains : {},
    },
    sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
    skillIndex: raw.skillIndex && typeof raw.skillIndex === 'object' ? raw.skillIndex : { at: 0, skills: [] },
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

// ── spec records ────────────────────────────────────────────────

export function emptySpec({ id, sessionId, text, title, parentId, policyVersion, domain }) {
  const now = Date.now()
  return {
    id: id || makeId('spec'),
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
    teamBoardId: '',
    policyVersion: Number.isInteger(policyVersion) ? policyVersion : 1,
    createdAt: now,
    updatedAt: now,
  }
}

export function normalizeSpec(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null
  const base = emptySpec({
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
    attempts: Array.isArray(raw.attempts) ? raw.attempts.slice(-ATTEMPT_LIMIT) : [],
    children: Array.isArray(raw.children) ? raw.children : [],
  }
}

function specFile(id) {
  const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '')
  return join(specDir(), `${safe}.json`)
}

export function saveSpec(spec) {
  spec.updatedAt = Date.now()
  atomicWrite(specFile(spec.id), JSON.stringify(spec, null, 2))
  specCache = null
  return spec
}

export function appendAttempt(spec, entry) {
  if (!Array.isArray(spec.attempts)) spec.attempts = []
  spec.attempts.push(entry)
  while (spec.attempts.length > ATTEMPT_LIMIT) {
    const index = spec.attempts.findIndex((item) => item?.kind !== 'review')
    if (index >= 0) spec.attempts.splice(index, 1)
    else spec.attempts.shift()
  }
  return spec.attempts
}

export function loadSpec(id) {
  if (!id) return null
  return normalizeSpec(readJson(specFile(id), null))
}

let specCache = null

export function listSpecs() {
  let files = []
  try {
    files = readdirSync(specDir()).filter((f) => f.endsWith('.json'))
  } catch (error) {
    if (error?.code !== 'ENOENT') reportDegraded('store-list-specs-dir', error)
    specCache = null
    return []
  }
  files.sort()
  const stamp = files
    .map((file) => {
      try {
        const st = statSync(join(specDir(), file))
        return `${file}:${st.mtimeMs}:${st.size}`
      } catch (error) {
        reportDegraded('store-list-specs-stat', error)
        return file
      }
    })
    .join('|')
  if (specCache && specCache.stamp === stamp) return structuredClone(specCache.specs)
  const specs = []
  for (const file of files) {
    const w = normalizeSpec(readJson(join(specDir(), file), null))
    if (w) specs.push(w)
  }
  specs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  specCache = { stamp, specs }
  return structuredClone(specs)
}

export function latestActiveSpec(specs, sessionId) {
  const list = Array.isArray(specs) ? specs : listSpecs()
  if (sessionId) {
    const found = list.find((w) => w.sessionId === sessionId && ACTIVE_STATUSES.has(w.status))
    if (found) return found
    return null
  }
  return list.find((w) => ACTIVE_STATUSES.has(w.status)) || null
}

export function findSpecForSession(specs, sessionId, specId) {
  if (specId) return (specs || []).find((w) => w.id === specId) || null
  return latestActiveSpec(specs, sessionId)
}

export function childrenOf(specs, parentId) {
  return (specs || []).filter((w) => w.parentId === parentId)
}

// ── append-only logs ────────────────────────────────────────────

export function appendLog(name, entry) {
  const file = join(rootDir(), name)
  ensureDir(dirname(file))
  appendFileSync(file, JSON.stringify({ at: Date.now(), ...entry }) + '\n', 'utf8')
}

export function audit(kind, detail = {}) {
  try {
    appendLog('audit.jsonl', { kind, ...detail })
  } catch (error) {
    // audit failure never breaks a user action
  }
}
