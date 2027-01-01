// White-box, deterministic policy evolution. No model calls live here.
export const SEED_RULES = Object.freeze([
  { id: 'outcome-verifiable', source: 'seed', text: '每条验收都要能判真假：写不出怎么验证的，不算验收。' },
  { id: 'first-step-small', source: 'seed', text: '先给 10 分钟内能开始的第一个动作，再谈整体。' },
  { id: 'scope-trim', source: 'seed', text: '先砍范围：写出 1–3 条这次不做什么。' },
])

export const AUTO_RULES = Object.freeze([
  { id: 'halve-scope', text: '最近多次没做成：把范围砍半，只保留一个最小可验证切片。' },
  { id: 'evidence-check', text: '报完成前逐条对照验收，并附上可核对的证据。' },
  { id: 'shorten-wish', text: '愿望太长容易失焦：先压成一句核心结果再动手。' },
  { id: 'probe-first', text: '成功率偏低：先用 10 分钟验证性小实验试错，再完整实现。' },
  { id: 'keep-granularity', text: '最近连续做成：保持当前粒度，每次只推进一个可验收切片。' },
])

export const AUTO_ORDER = ['halve-scope', 'evidence-check', 'shorten-wish', 'probe-first', 'keep-granularity']
const MAX_AUTO = 3
const MIN_SAMPLES = 6
const DAY_MS = 24 * 60 * 60 * 1000
const HISTORY_MAX = 12

export function defaultPolicy() {
  return {
    version: 1,
    rules: SEED_RULES.map((r) => ({ ...r })),
    history: [],
    candidate: null,
    frozen: false,
    rollbackStreak: 0,
    lastCandidateAt: 0,
    updatedAt: 0,
  }
}

export function recentFeedback(wishes, window = 8) {
  const finished = (Array.isArray(wishes) ? wishes : [])
    .filter((w) => w.status === 'accepted' || w.status === 'failed')
    .slice(0, window)
  const done = finished.filter((w) => w.status === 'accepted').length
  const failed = finished.length - done
  const failedLong = finished.filter((w) => w.status === 'failed' && String(w.anchor ?? '').length > 80).length
  return { total: finished.length, done, failed, failedLong, rate: finished.length ? done / finished.length : 0 }
}

export function wantedAuto(fb) {
  const out = []
  if (fb.failed >= 2 && fb.total > 0 && fb.failed / fb.total >= 0.5) out.push('halve-scope')
  if (fb.failed >= 1) out.push('evidence-check')
  if (fb.failedLong >= 1) out.push('shorten-wish')
  if (fb.total >= 4 && fb.rate < 0.5) out.push('probe-first')
  if (fb.done >= 3 && fb.rate >= 0.7) out.push('keep-granularity')
  return out.filter((id) => AUTO_ORDER.includes(id)).slice(0, MAX_AUTO)
}

export function buildRules(autoIds) {
  const wanted = Array.isArray(autoIds) ? autoIds : []
  const rules = SEED_RULES.map((r) => ({ ...r }))
  for (const id of AUTO_ORDER) {
    if (!wanted.includes(id)) continue
    const def = AUTO_RULES.find((r) => r.id === id)
    if (def) rules.push({ id: def.id, source: 'auto', text: def.text })
  }
  return rules
}

export function explainRules(rules) {
  return (rules || []).map((r) => `- ${r.text}`).join('\n')
}

function currentAutoIds(rules) {
  return (rules || []).filter((r) => r.source === 'auto').map((r) => r.id)
}

function sameSet(a, b) {
  return a.length === b.length && a.every((id) => b.includes(id))
}

function snapshot(policy, reason) {
  return {
    version: policy.version,
    rules: policy.rules.map((r) => ({ ...r })),
    at: Date.now(),
    reason: reason || '',
  }
}

export function startCandidate(state, wishes, { now = Date.now(), reason = 'auto' } = {}) {
  const p = state.policy
  if (p.candidate) return { status: 'trial', candidate: p.candidate }
  if (p.frozen) return { status: 'frozen' }
  if (p.lastCandidateAt && now - p.lastCandidateAt < DAY_MS) return { status: 'cooldown' }

  const fb = recentFeedback(wishes)
  if (fb.total < MIN_SAMPLES) return { status: 'insufficient', have: fb.total, need: MIN_SAMPLES }
  const auto = wantedAuto(fb)
  if (sameSet(currentAutoIds(p.rules), auto)) return { status: 'same' }

  p.history = [...(p.history || []), snapshot(p, reason)].slice(-HISTORY_MAX)
  p.version += 1
  p.rules = buildRules(auto)
  p.candidate = {
    version: p.version,
    fromVersion: p.version - 1,
    createdAt: now,
    needed: 3,
    trials: [],
    baseline: { total: fb.total, done: fb.done, rate: fb.rate },
    reason,
  }
  p.lastCandidateAt = now
  p.updatedAt = now
  return { status: 'started', candidate: p.candidate }
}

function recordCandidateTrial(p, wish, status, now) {
  const c = p.candidate
  if (wish.policyVersion !== c.version) return { status: 'ignored' }
  c.trials.push({ wishId: wish.id, outcome: status === 'accepted' ? 'done' : 'failed', at: now })
  if (c.trials.length < c.needed) {
    return { status: 'trialing', trials: c.trials.length, needed: c.needed, version: c.version }
  }
  const wins = c.trials.filter((t) => t.outcome === 'done').length
  const rate = wins / c.trials.length
  const baseRate = c.baseline.total > 0 ? c.baseline.rate : 0

  if (rate > baseRate) {
    p.candidate = null
    p.rollbackStreak = 0
    p.updatedAt = now
    return { status: 'promoted', version: p.version, wins, total: c.trials.length, baseRate }
  }

  // Roll back to the snapshot taken before the candidate started.
  const prior = [...(p.history || [])].reverse().find((h) => h.version === c.fromVersion)
  const fallbackRules = prior ? prior.rules.map((r) => ({ ...r })) : buildRules([])
  p.history = [...(p.history || []), snapshot(p, `rollback v${c.version}`)].slice(-HISTORY_MAX)
  p.version += 1
  p.rules = fallbackRules
  p.candidate = null
  p.rollbackStreak = (p.rollbackStreak || 0) + 1
  if (p.rollbackStreak >= 2) p.frozen = true
  p.updatedAt = now
  return { status: 'rolled-back', version: p.version, fromVersion: c.version, wins, total: c.trials.length, baseRate }
}

export function noteOutcome(state, wishes, wish, status, now = Date.now()) {
  const p = state.policy
  const events = []
  let rolledBack = false
  if (p.candidate) {
    const trial = recordCandidateTrial(p, wish, status, now)
    events.push(trial)
    rolledBack = trial.status === 'rolled-back'
  }
  if (!p.candidate && !p.frozen && !rolledBack) {
    const started = startCandidate(state, wishes, { now, reason: '根据最近反馈自动进化' })
    if (started.status === 'started') events.push(started)
  }
  return events
}

export function manualRollback(state, now = Date.now()) {
  const p = state.policy
  const history = Array.isArray(p.history) ? p.history : []
  if (history.length === 0) return null
  const prev = history[history.length - 1]
  p.history = history.slice(0, -1)
  const fromVersion = p.version
  p.version += 1
  p.rules = prev.rules.map((r) => ({ ...r }))
  p.candidate = null
  p.frozen = false
  p.updatedAt = now
  return { fromVersion, version: p.version, restoredVersion: prev.version }
}

export function unfreeze(state, now = Date.now()) {
  const p = state.policy
  p.frozen = false
  p.rollbackStreak = 0
  p.updatedAt = now
}

export function forceEvolution(state, wishes, now = Date.now()) {
  const p = state.policy
  if (p.frozen) return { status: 'frozen' }
  if (p.candidate) return { status: 'trial', candidate: p.candidate }
  // Manual request still obeys the daily candidate cap.
  return startCandidate(state, wishes, { now, reason: '手动触发进化' })
}
