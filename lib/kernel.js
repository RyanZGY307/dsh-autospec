// Wish kernel: contract compile, evidence, verdict, opinion/spark/blindspot and RSI outcomes.
import { randomBytes } from 'node:crypto'
import { explainRules, noteOutcome } from './policy.js'
import { generateJson } from './llm.js'
import * as P from './prompts.js'
import {
  appendLog,
  audit,
  deriveTitle,
  emptyWish,
  findWishForSession,
  latestActiveWish,
  listWishes,
  loadState,
  loadWish,
  makeId,
  mutateState,
  normalizeState,
  saveState,
  saveWish,
  childrenOf,
} from './store.js'
import { collectGlossary, detectDomain, getLevel, glossaryText, profileHint, styleLine } from './profile.js'
import { routeSkills } from './skills.js'

function ensureArrays(state) {
  if (!Array.isArray(state.opinions)) state.opinions = []
  if (!Array.isArray(state.sparks)) state.sparks = []
  if (!Array.isArray(state.blinds)) state.blinds = []
  return state
}

export function rulesTextOf(state) {
  return explainRules(state.policy.rules)
}

export function skillCandidatesFor(state, { text = '', domain = '', stage = '', limit = 3 } = {}) {
  return routeSkills(state.skillIndex?.skills || [], { query: text, domain, stage, limit })
}

function prepared(state, text, zh) {
  const domain = detectDomain(text).domain
  const style = profileHint(state, domain, zh)
  const glossary = glossaryText(state)
  return { domain, style, glossary, rules: rulesTextOf(state) }
}

export async function buildContract({ text, zh, state, engine, sessionId, signal }) {
  const { domain, style, glossary, rules } = prepared(state, text, zh)
  const system = P.wishSystem(zh, rules, style, glossary)
  const base = P.wishUser(zh, text)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const repair = attempt === 0
        ? ''
        : (zh
          ? '\n\n上一次输出不合格：criteria 必须是非空数组，每条都必须同时有 text 和 check。只输出一个合法 JSON 对象。'
          : '\n\nThe previous output was invalid: criteria must be a non-empty array and every item needs both text and check. Output one valid JSON object only.')
      const raw = await generateJson({
        llm: engine?.llm,
        agents: engine?.agents,
        sessionId,
        system,
        user: base + repair,
        signal,
        temperature: 0.4,
        maxTokens: 900,
        timeoutMs: 45_000,
      })
      const contract = P.normalizeContract(P.parseModelJson(raw), text, zh)
      if (contract) {
        if (!contract.title) contract.title = deriveTitle(text, zh ? 16 : 24)
        return { contract, source: 'model', domain }
      }
    } catch (error) {
      if (signal?.aborted) throw error
      break
    }
  }
  const contract = P.fallbackContract(text, zh)
  contract.title = deriveTitle(text, zh ? 16 : 24)
  return { contract, source: 'local', domain }
}

export function applyContract(wish, contract, source) {
  wish.title = contract.title || deriveTitle(wish.anchor)
  wish.interpretation = contract.interpretation || ''
  wish.deliverable = contract.deliverable || ''
  wish.criteria = (contract.criteria || []).map((c, i) => ({
    id: `C${i + 1}`,
    text: c.text,
    check: c.check,
    type: c.type,
    status: 'pending',
    evidenceIds: [],
  }))
  wish.nonGoals = contract.nonGoals || []
  wish.assumptions = contract.assumptions || []
  wish.firstStep = contract.firstStep || ''
  wish.risk = contract.risk || ''
  wish.blindspots = contract.blindspots || []
  wish.opinion = contract.opinion || null
  wish.opinionWhy = contract.opinionWhy || ''
  wish.source = source || 'local'
  wish.clarifyQuestions = []
  if (wish.status === 'draft' || wish.status === 'clarify' || wish.status === 'reopened') wish.status = 'contracted'
  return wish
}

export async function compileAutoWish({
  text,
  zh,
  state,
  engine,
  sessionId,
  signal,
  previousQuestions = [],
  answer = '',
}) {
  const { domain, style, glossary, rules } = prepared(state, text, zh)
  const system = P.wishSystem(zh, rules, style, glossary)
  let base = P.wishUser(zh, text)
  if (Array.isArray(previousQuestions) && previousQuestions.length && answer) {
    const qa = previousQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n')
    base += zh
      ? `\n\n之前问过的问题：\n${qa}\n用户的回答：${clipText(answer, 500)}`
      : `\n\nPrevious clarifying questions:\n${qa}\nThe user's answer: ${clipText(answer, 500)}`
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const repair = attempt === 0
        ? ''
        : (zh
          ? '\n\n上一次输出无效。只能输出合法的 {"clarify":["..."]}（最多3个问题）或完整的契约 JSON（criteria 每条都要有 text 和 check）。'
          : '\n\nThe last output was invalid. Output either {"clarify":["..."]} (max 3 questions) or a full contract JSON (every criterion needs text and check).')
      const raw = await generateJson({
        llm: engine?.llm,
        agents: engine?.agents,
        sessionId,
        system,
        user: base + repair,
        signal,
        temperature: 0.4,
        maxTokens: 900,
        timeoutMs: 30_000,
      })
      const parsed = P.parseModelJson(raw)
      const questions = P.extractClarify(parsed, zh)
      if (questions) return { kind: 'clarify', questions, domain, source: 'model' }
      const contract = P.normalizeContract(parsed, text, zh)
      if (contract) {
        if (!contract.title) contract.title = deriveTitle(text, zh ? 16 : 24)
        return { kind: 'contract', contract, source: 'model', domain }
      }
    } catch (error) {
      if (signal?.aborted) throw error
      break
    }
  }
  const contract = P.fallbackContract(text, zh)
  contract.title = deriveTitle(text, zh ? 16 : 24)
  return { kind: 'contract', contract, source: 'local', domain }
}

export function contractStyleHint(state, domain, zh) {
  return styleLine(getLevel(state, domain), zh)
}

export function renderWishInsert(contract, text, zh, state, domain) {
  const styleHint = contractStyleHint(state, domain, zh)
  const skills = skillCandidatesFor(state, { text, domain, stage: 'contract', limit: 3 })
  return P.renderWishPrompt(contract, text, zh, { skillCandidates: skills, styleHint })
}

export async function makeSpark({ seed, zh, state, engine, sessionId, signal, seq = 1 }) {
  const domain = detectDomain(seed).domain
  const style = profileHint(state, domain, zh)
  try {
    const raw = await generateJson({
      llm: engine?.llm,
      agents: engine?.agents,
      sessionId,
      system: P.sparkSystem(zh, rulesTextOf(state), style),
      user: P.sparkUser(zh, seed),
      signal,
      temperature: 0.85,
      maxTokens: 450,
      timeoutMs: 30_000,
    })
    const spark = P.normalizeSpark(P.parseModelJson(raw), zh)
    if (spark) return { spark, source: 'model' }
  } catch (error) {
    if (signal?.aborted) throw error
  }
  return { spark: P.fallbackSpark(seed, seq, zh), source: 'local' }
}

export function recordSpark(state, { spark, source, sessionId, at = Date.now() }) {
  ensureArrays(state)
  const rec = {
    id: makeId('spark'),
    operator: spark.operator,
    spark: spark.spark,
    breakAssumption: spark.breakAssumption,
    step: spark.step,
    signal: spark.signal,
    risk: spark.risk,
    source,
    sessionId: sessionId || null,
    feedback: null,
    at,
  }
  state.sparks.unshift(rec)
  if (state.sparks.length > 30) state.sparks.length = 30
  state.stats.sparks = (state.stats.sparks || 0) + 1
  return rec
}

export function claimCheck(wish, message, zh) {
  const claims = /(完成了|已完成|修好了|通过了|测试通过|搞定了|搞定|已解决|done|fixed|passed|all tests pass|completed)/i.test(message)
  if (!claims) return null
  if (!wish) return null
  const criteria = wish.criteria || []
  const pending = criteria.filter((c) => c.status !== 'pass' || !(c.evidenceIds?.length))
  if (pending.length === 0) return null
  return zh
    ? `宣称完成，但验收账本里还有 ${pending.length} 条未通过或无证据的记录`
    : `Claims completion, but ${pending.length} criteria in the ledger are not passed or have no evidence`
}

export async function makeOpinion({ message, zh, state, engine, sessionId, signal }) {
  const domain = detectDomain(message).domain
  const style = profileHint(state, domain, zh)
  let op = null
  let source = 'local'
  try {
    const raw = await generateJson({
      llm: engine?.llm,
      agents: engine?.agents,
      sessionId,
      system: P.opinionSystem(zh, rulesTextOf(state), style),
      user: P.opinionUser(zh, message),
      signal,
      temperature: 0.3,
      maxTokens: 520,
      timeoutMs: 30_000,
    })
    op = P.normalizeOpinion(P.parseModelJson(raw), zh)
    if (op) source = 'model'
  } catch (error) {
    if (signal?.aborted) throw error
  }
  if (!op) op = P.fallbackOpinion(message, zh)

  const wish = latestActiveWish(listWishes(), sessionId)
  const warning = claimCheck(wish, message, zh)
  let ledgerNote = ''
  if (warning) {
    op = {
      ...op,
      stance: '保留',
      confidence: '中',
      point: zh ? '宣称完成，但验收账本里没有足够证据' : 'Claims completion without enough evidence in the ledger',
      why: warning,
      falsifier: zh ? '补齐证据并让 wish_review 有一条条 pass，我就改判' : 'Evidence entries that make every criterion pass would change my stance',
      fix: zh ? '先调用 wish_review 补齐证据，再宣称完成' : 'Call wish_review and fill the evidence before claiming done',
    }
    ledgerNote = zh ? '注意：上面的回复声称完成，但验收账本不足；请先补齐证据。' : 'Note: the reply claims completion but the evidence ledger is insufficient; add evidence first.'
  }
  return { opinion: op, source, warning, ledgerNote, domain }
}

export function recordOpinion(state, { opinion, source, sessionId, at = Date.now(), warning = null }) {
  ensureArrays(state)
  const rec = {
    id: makeId('op'),
    stance: opinion.stance,
    confidence: opinion.confidence,
    quote: opinion.quote,
    point: opinion.point,
    why: opinion.why,
    falsifier: opinion.falsifier,
    fix: opinion.fix,
    source,
    sessionId: sessionId || null,
    warning: warning || null,
    feedback: null,
    at,
  }
  state.opinions.unshift(rec)
  if (state.opinions.length > 30) state.opinions.length = 30
  state.stats.opinions = (state.stats.opinions || 0) + 1
  return rec
}

export async function makeBlindspots({ seed, zh, state, engine, sessionId, signal }) {
  const domain = detectDomain(seed).domain
  const style = profileHint(state, domain, zh)
  try {
    const raw = await generateJson({
      llm: engine?.llm,
      agents: engine?.agents,
      sessionId,
      system: P.blindspotSystem(zh, style),
      user: P.blindspotUser(zh, seed),
      signal,
      temperature: 0.5,
      maxTokens: 600,
      timeoutMs: 30_000,
    })
    const items = P.normalizeBlindspotList(P.parseModelJson(raw), zh)
    if (items.length) return { items, source: 'model' }
  } catch (error) {
    if (signal?.aborted) throw error
  }
  return { items: P.fallbackBlindspots(zh), source: 'local' }
}

export function recordBlindspots(state, { items, source, sessionId, at = Date.now() }) {
  ensureArrays(state)
  const rec = { id: makeId('blind'), items, source, sessionId: sessionId || null, feedback: null, at }
  state.blinds.unshift(rec)
  if (state.blinds.length > 20) state.blinds.length = 20
  state.stats.blinds = (state.stats.blinds || 0) + 1
  return rec
}

export function addEvidence(wish, { criterionId, kind = 'observed', source = '', summary = '', quote = '' }) {
  const criteria = wish.criteria || []
  const target = criteria.find((c) => c.id === criterionId) ||
    criteria.find((c) => String(c.id).toLowerCase() === String(criterionId || '').toLowerCase())
  if (!target) return { ok: false, reason: 'no-criterion' }
  const ev = {
    id: makeId('ev'),
    criterionId: target.id,
    kind: ['command', 'file', 'observed', 'spec'].includes(kind) ? kind : 'observed',
    source: P.clipText(source, 160),
    summary: P.clipText(summary, 240),
    quote: P.clipText(quote, 600),
    at: Date.now(),
  }
  wish.evidence.push(ev)
  if (!Array.isArray(target.evidenceIds)) target.evidenceIds = []
  target.evidenceIds.push(ev.id)
  if (wish.status === 'contracted' || wish.status === 'reopened') wish.status = 'executing'
  return { ok: true, evidence: ev, criterion: target }
}

function evidenceText(wish) {
  const list = wish.evidence || []
  if (!list.length) return ''
  return list.map((e) => `${e.id} [${e.kind}] ${e.source ? `来源=${e.source}; ` : ''}${e.summary}; ${P.clipText(e.quote, 240)}`).join('\n')
}

function normalizeVerdicts(raw, wish, zh) {
  const out = new Map()
  const arr = Array.isArray(raw?.verdicts) ? raw.verdicts : []
  for (const c of wish.criteria || []) {
    const v = arr.find((x) => String(x.criterion ?? x.criterionId ?? x.id ?? '').toLowerCase() === c.id.toLowerCase())
    out.set(c.id, {
      status: ['pass', 'fail', 'blocked'].includes(v?.status) ? v.status : 'blocked',
      evidenceIds: Array.isArray(v?.evidenceIds) ? v.evidenceIds.map(String) : [],
      note: P.clipText(v?.note ?? '', 140),
    })
  }
  return out
}

export async function reviewWish({ wish, zh, state, engine, sessionId, signal }) {
  const all = listWishes()
  const children = childrenOf(all, wish.id)
  const criteriaText = (wish.criteria || [])
    .map((c) => `${c.id}. ${c.text}（验证：${c.check}）`)
    .join('\n')
  const childrenText = children.length
    ? children.map((ch) => `${ch.id} ${ch.title}: ${ch.status}`).join('；')
    : ''

  let verdictMap = new Map()
  let summary = ''
  let modelOk = false
  try {
    const raw = await generateJson({
      llm: engine?.llm,
      agents: engine?.agents,
      sessionId,
      system: P.reviewSystem(zh),
      user: P.reviewUser(zh, {
        title: wish.title,
        criteria: criteriaText,
        evidence: evidenceText(wish),
        children: childrenText,
      }),
      signal,
      temperature: 0,
      maxTokens: 650,
      timeoutMs: 40_000,
    })
    const parsed = P.parseModelJson(raw)
    if (parsed) {
      verdictMap = normalizeVerdicts(parsed, wish, zh)
      summary = P.clipText(parsed.summary ?? '', 200)
      modelOk = true
    }
  } catch (error) {
    if (signal?.aborted) throw error
  }

  const evidenceById = new Map((wish.evidence || []).map((e) => [e.id, e]))
  const results = []
  for (const c of wish.criteria || []) {
    const attached = (c.evidenceIds || []).map((id) => evidenceById.get(id)).filter(Boolean)
    const v = verdictMap.get(c.id)
    let status = 'blocked'
    let note = ''
    if (attached.length === 0) {
      note = zh ? '没有证据，不能判通过' : 'No evidence; cannot pass'
    } else if (!modelOk || !v) {
      note = zh ? '没有可用的核验结果' : 'No usable verdict'
    } else {
      const validIds = v.evidenceIds.filter((id) => (c.evidenceIds || []).includes(id) && evidenceById.has(id))
      if (v.status === 'pass' && validIds.length > 0) {
        status = 'pass'
        note = v.note
      } else if (v.status === 'fail') {
        status = 'fail'
        note = v.note || (zh ? '证据不满足验收标准' : 'Evidence does not satisfy the criterion')
      } else {
        status = 'blocked'
        note = v.note || (zh ? '证据不足或无法核对' : 'Evidence is insufficient or unverifiable')
      }
    }
    c.status = status
    c.reviewNote = note
    results.push({ id: c.id, text: c.text, status, note, evidenceIds: c.evidenceIds || [] })
  }

  const childrenOk = children.every((ch) => ch.status === 'accepted')
  const allPass = results.length > 0 && results.every((r) => r.status === 'pass') && childrenOk
  let pattern = 'pass'
  if (!allPass) {
    if (children.length && !childrenOk) pattern = 'scope'
    else if (results.some((r) => r.status === 'fail')) pattern = 'wrong-method'
    else if (results.some((r) => r.status === 'blocked')) pattern = 'no-evidence'
    else pattern = 'unknown'
  }
  const previous = wish.status
  wish.status = allPass ? 'accepted' : 'reopened'
  wish.attempts.push({
    at: Date.now(),
    kind: 'review',
    allPass,
    pattern,
    summary: summary || (zh ? (allPass ? '全部验收通过' : '仍有未通过的验收') : (allPass ? 'All criteria passed' : 'Some criteria failed')),
    results,
  })
  if (wish.attempts.length > 30) wish.attempts = wish.attempts.slice(-30)
  if (!allPass && children.length && !childrenOk) {
    wish.attempts[wish.attempts.length - 1].childrenPending = children.filter((c) => c.status !== 'accepted').map((c) => c.id)
  }
  saveWish(wish)

  let evolution = []
  if (allPass && previous !== 'accepted' && previous !== 'failed') {
    const freshState = loadState()
    evolution = noteOutcome(freshState, listWishes(), wish, 'accepted')
    saveState(freshState)
  }
  audit('wish-review', { wishId: wish.id, allPass, text: summary })
  appendLog('experience.jsonl', {
    kind: 'wish-review',
    wishId: wish.id,
    allPass,
    criteria: results.map((r) => `${r.id}:${r.status}`),
    policyVersion: wish.policyVersion,
  })
  return {
    allPass,
    pattern,
    summary: summary || (allPass ? (zh ? '全部验收通过' : 'All criteria passed') : (zh ? '还有验收没通过' : 'Some criteria did not pass')),
    results,
    evolution,
  }
}

export function waiveWish({ sessionId, wishId }) {
  const all = listWishes()
  const wish = findWishForSession(all, sessionId, wishId)
  if (!wish) return { ok: false, reason: 'no-wish' }
  if (wish.status === 'accepted' || wish.status === 'failed' || wish.status === 'abandoned') {
    return { ok: false, reason: 'already-finished' }
  }
  wish.waived = true
  wish.status = 'accepted'
  wish.attempts.push({
    at: Date.now(),
    kind: 'waiver',
    note: '用户显式豁免证据验收（入账）',
  })
  saveWish(wish)
  const state = loadState()
  const events = noteOutcome(state, listWishes(), wish, 'accepted')
  saveState(state)
  audit('wish-waived', { wishId: wish.id })
  return { ok: true, wish, events }
}

export function markWishOutcome({ wishId, sessionId, status }) {
  const all = listWishes()
  const wish = findWishForSession(all, sessionId, wishId)
  if (!wish) return { ok: false, reason: 'no-wish' }
  if (wish.status === 'accepted' || wish.status === 'failed' || wish.status === 'abandoned') {
    return { ok: false, reason: 'already-finished', wish }
  }
  wish.status = status
  wish.attempts.push({ at: Date.now(), kind: 'manual-outcome', status })
  saveWish(wish)
  const state = loadState()
  const events = noteOutcome(state, listWishes(), wish, status)
  saveState(state)
  audit('wish-outcome', { wishId: wish.id, status })
  return { ok: true, wish, events }
}

export function abandonLatest({ sessionId }) {
  const all = listWishes()
  const wish = latestActiveWish(all, sessionId)
  if (!wish) return { ok: false }
  wish.status = 'abandoned'
  wish.attempts.push({ at: Date.now(), kind: 'abandon' })
  saveWish(wish)
  return { ok: true, wish }
}

export async function splitWish({ parentId, sessionId, text, zh, state, engine, signal }) {
  const all = listWishes()
  const parent = findWishForSession(all, sessionId, parentId)
  if (!parent) return { ok: false, reason: 'no-parent' }
  const result = await buildContract({ text, zh, state, engine, sessionId, signal })
  const domain = result.domain || parent.domain || detectDomain(text).domain
  const child = applyContract(
    emptyWish({
      sessionId: parent.sessionId,
      text,
      title: deriveTitle(text),
      parentId: parent.id,
      policyVersion: state.policy.version,
      domain,
    }),
    result.contract,
    result.source,
  )
  saveWish(child)
  parent.children.push(child.id)
  parent.attempts.push({ at: Date.now(), kind: 'split', childId: child.id, childTitle: child.title })
  saveWish(parent)
  return { ok: true, parent, child, source: result.source }
}

export function latestForSession(sessionId) {
  return latestActiveWish(listWishes(), sessionId)
}

export function getStateForUpdate() {
  return ensureArrays(loadState())
}

export function saveStateWithArrays(state) {
  ensureArrays(state)
  saveState(state)
}

export function markOpinionFeedback(state, good) {
  ensureArrays(state)
  const rec = state.opinions[0]
  if (!rec) return null
  rec.feedback = good ? 'good' : 'bad'
  rec.feedbackAt = Date.now()
  state.stats.opinionsGood = state.stats.opinionsGood || 0
  state.stats.opinionsBad = state.stats.opinionsBad || 0
  if (good) state.stats.opinionsGood += 1
  else state.stats.opinionsBad += 1
  return rec
}

export function markSparkFeedback(state, good) {
  ensureArrays(state)
  const rec = state.sparks.find((s) => s.feedback == null) || state.sparks[0]
  if (!rec) return null
  rec.feedback = good ? 'used' : 'unused'
  rec.feedbackAt = Date.now()
  return rec
}

export function markBlindFeedback(state, good) {
  ensureArrays(state)
  const rec = state.blinds.find((b) => b.feedback == null) || state.blinds[0]
  if (!rec) return null
  rec.feedback = good ? 'good' : 'bad'
  rec.feedbackAt = Date.now()
  return rec
}

export function operatorStats(state) {
  const map = new Map()
  for (const s of state.sparks || []) {
    if (!map.has(s.operator)) map.set(s.operator, { operator: s.operator, total: 0, used: 0, unused: 0 })
    const rec = map.get(s.operator)
    rec.total += 1
    if (s.feedback === 'used') rec.used += 1
    else if (s.feedback === 'unused') rec.unused += 1
  }
  return [...map.values()].sort((a, b) => b.used - a.used || b.total - a.total)
}

export function normalizeLoadedWishState(state) {
  return ensureArrays(normalizeState(state))
}

export { loadState, loadWish, saveState, saveWish, listWishes, mutateState, appendLog, audit, collectGlossary, latestActiveWish, childrenOf }
