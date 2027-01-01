// Spec kernel: contract compile, evidence, verdict, opinion/spark/blindspot and RSI outcomes.
import { randomBytes } from 'node:crypto'
import { harnessTextFor } from './rsi/store.js'
import { noteSpecOutcome } from './rsi/outcomes.js'
import { rsiVersion } from './rsi/state.js'
import { generateJson } from './llm.js'
import * as P from './prompts.js'
import {
  appendLog,
  audit,
  deriveTitle,
  emptySpec,
  findSpecForSession,
  latestActiveSpec,
  listSpecs,
  loadState,
  loadSpec,
  makeId,
  mutateState,
  normalizeState,
  saveState,
  saveSpec,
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

export function rulesTextOf(state, domain = '') {
  return harnessTextFor(state, domain)
}

export function skillCandidatesFor(state, { text = '', domain = '', stage = '', limit = 3 } = {}) {
  return routeSkills(state.skillIndex?.skills || [], { query: text, domain, stage, limit })
}

function prepared(state, text, zh) {
  const domain = detectDomain(text).domain
  const style = profileHint(state, domain, zh)
  const glossary = glossaryText(state)
  return { domain, style, glossary, rules: rulesTextOf(state, domain) }
}

export async function buildContract({ text, zh, state, engine, sessionId, signal }) {
  const { domain, style, glossary, rules } = prepared(state, text, zh)
  const system = P.specSystem(zh, rules, style, glossary)
  const base = P.specUser(zh, text)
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

export function applyContract(spec, contract, source) {
  spec.title = contract.title || deriveTitle(spec.anchor)
  spec.interpretation = contract.interpretation || ''
  spec.deliverable = contract.deliverable || ''
  spec.criteria = (contract.criteria || []).map((c, i) => ({
    id: `C${i + 1}`,
    text: c.text,
    check: c.check,
    type: c.type,
    status: 'pending',
    evidenceIds: [],
  }))
  spec.nonGoals = contract.nonGoals || []
  spec.assumptions = contract.assumptions || []
  spec.firstStep = contract.firstStep || ''
  spec.risk = contract.risk || ''
  spec.blindspots = contract.blindspots || []
  spec.opinion = contract.opinion || null
  spec.opinionWhy = contract.opinionWhy || ''
  spec.source = source || 'local'
  spec.clarifyQuestions = []
  if (spec.status === 'draft' || spec.status === 'clarify' || spec.status === 'reopened') spec.status = 'contracted'
  return spec
}

export async function compileAutoSpec({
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
  const system = P.specSystem(zh, rules, style, glossary)
  let base = P.specUser(zh, text)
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

export function renderSpecInsert(contract, text, zh, state, domain) {
  const styleHint = contractStyleHint(state, domain, zh)
  const skills = skillCandidatesFor(state, { text, domain, stage: 'contract', limit: 3 })
  return P.renderSpecPrompt(contract, text, zh, { skillCandidates: skills, styleHint })
}

export async function makeSpark({ seed, zh, state, engine, sessionId, signal, seq = 1 }) {
  const domain = detectDomain(seed).domain
  const style = profileHint(state, domain, zh)
  try {
    const raw = await generateJson({
      llm: engine?.llm,
      agents: engine?.agents,
      sessionId,
      system: P.sparkSystem(zh, rulesTextOf(state, domain), style),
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

export function claimCheck(spec, message, zh) {
  const claims = /(完成了|已完成|修好了|通过了|测试通过|搞定了|搞定|已解决|done|fixed|passed|all tests pass|completed)/i.test(message)
  if (!claims) return null
  if (!spec) return null
  const criteria = spec.criteria || []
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
      system: P.opinionSystem(zh, rulesTextOf(state, domain), style),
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

  const spec = latestActiveSpec(listSpecs(), sessionId)
  const warning = claimCheck(spec, message, zh)
  let ledgerNote = ''
  if (warning) {
    op = {
      ...op,
      stance: '保留',
      confidence: '中',
      point: zh ? '宣称完成，但验收账本里没有足够证据' : 'Claims completion without enough evidence in the ledger',
      why: warning,
      falsifier: zh ? '补齐证据并让 spec_review 有一条条 pass，我就改判' : 'Evidence entries that make every criterion pass would change my stance',
      fix: zh ? '先调用 spec_review 补齐证据，再宣称完成' : 'Call spec_review and fill the evidence before claiming done',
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

export function addEvidence(spec, { criterionId, kind = 'observed', source = '', summary = '', quote = '' }) {
  const criteria = spec.criteria || []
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
  spec.evidence.push(ev)
  if (!Array.isArray(target.evidenceIds)) target.evidenceIds = []
  target.evidenceIds.push(ev.id)
  if (spec.status === 'contracted' || spec.status === 'reopened') spec.status = 'executing'
  return { ok: true, evidence: ev, criterion: target }
}

function evidenceText(spec) {
  const list = spec.evidence || []
  if (!list.length) return ''
  return list.map((e) => `${e.id} [${e.kind}] ${e.source ? `来源=${e.source}; ` : ''}${e.summary}; ${P.clipText(e.quote, 240)}`).join('\n')
}

function normalizeVerdicts(raw, spec, zh) {
  const out = new Map()
  const arr = Array.isArray(raw?.verdicts) ? raw.verdicts : []
  for (const c of spec.criteria || []) {
    const v = arr.find((x) => String(x.criterion ?? x.criterionId ?? x.id ?? '').toLowerCase() === c.id.toLowerCase())
    out.set(c.id, {
      status: ['pass', 'fail', 'blocked'].includes(v?.status) ? v.status : 'blocked',
      evidenceIds: Array.isArray(v?.evidenceIds) ? v.evidenceIds.map(String) : [],
      note: P.clipText(v?.note ?? '', 140),
    })
  }
  return out
}

export async function reviewSpec({ spec, zh, state, engine, sessionId, signal }) {
  const all = listSpecs()
  const children = childrenOf(all, spec.id)
  const criteriaText = (spec.criteria || [])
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
        title: spec.title,
        criteria: criteriaText,
        evidence: evidenceText(spec),
        children: childrenText,
      }),
      signal,
      temperature: 0,
      maxTokens: 650,
      timeoutMs: 40_000,
    })
    const parsed = P.parseModelJson(raw)
    if (parsed) {
      verdictMap = normalizeVerdicts(parsed, spec, zh)
      summary = P.clipText(parsed.summary ?? '', 200)
      modelOk = true
    }
  } catch (error) {
    if (signal?.aborted) throw error
  }

  const evidenceById = new Map((spec.evidence || []).map((e) => [e.id, e]))
  const results = []
  for (const c of spec.criteria || []) {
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
  const previous = spec.status
  spec.status = allPass ? 'accepted' : 'reopened'
  spec.attempts.push({
    at: Date.now(),
    kind: 'review',
    allPass,
    pattern,
    summary: summary || (zh ? (allPass ? '全部验收通过' : '仍有未通过的验收') : (allPass ? 'All criteria passed' : 'Some criteria failed')),
    results,
  })
  if (spec.attempts.length > 30) spec.attempts = spec.attempts.slice(-30)
  if (!allPass && children.length && !childrenOk) {
    spec.attempts[spec.attempts.length - 1].childrenPending = children.filter((c) => c.status !== 'accepted').map((c) => c.id)
  }
  saveSpec(spec)

  let evolution = []
  if ((allPass && previous !== 'accepted' && previous !== 'failed') || !allPass) {
    const freshState = loadState()
    evolution = allPass
      ? noteSpecOutcome(freshState, spec, 'accepted')
      : noteSpecOutcome(freshState, spec, 'reopened', { reason: summary })
    saveState(freshState)
  }
  audit('spec-review', { specId: spec.id, allPass, text: summary })
  appendLog('experience.jsonl', {
    kind: 'spec-review',
    specId: spec.id,
    allPass,
    criteria: results.map((r) => `${r.id}:${r.status}`),
    policyVersion: spec.policyVersion,
  })
  return {
    allPass,
    pattern,
    summary: summary || (allPass ? (zh ? '全部验收通过' : 'All criteria passed') : (zh ? '还有验收没通过' : 'Some criteria did not pass')),
    results,
    evolution,
  }
}

export function waiveSpec({ sessionId, specId }) {
  const all = listSpecs()
  const spec = findSpecForSession(all, sessionId, specId)
  if (!spec) return { ok: false, reason: 'no-spec' }
  if (spec.status === 'accepted' || spec.status === 'failed' || spec.status === 'abandoned') {
    return { ok: false, reason: 'already-finished' }
  }
  spec.waived = true
  spec.status = 'accepted'
  spec.attempts.push({
    at: Date.now(),
    kind: 'waiver',
    note: '用户显式豁免证据验收（入账）',
  })
  saveSpec(spec)
  const state = loadState()
  const events = noteSpecOutcome(state, spec, 'accepted', { reason: '用户豁免验收' })
  saveState(state)
  audit('spec-waived', { specId: spec.id })
  return { ok: true, spec, events }
}

export function markSpecOutcome({ specId, sessionId, status }) {
  const all = listSpecs()
  const spec = findSpecForSession(all, sessionId, specId)
  if (!spec) return { ok: false, reason: 'no-spec' }
  if (spec.status === 'accepted' || spec.status === 'failed' || spec.status === 'abandoned') {
    return { ok: false, reason: 'already-finished', spec }
  }
  spec.status = status
  spec.attempts.push({ at: Date.now(), kind: 'manual-outcome', status })
  saveSpec(spec)
  const state = loadState()
  const events = noteSpecOutcome(state, spec, status)
  saveState(state)
  audit('spec-outcome', { specId: spec.id, status })
  return { ok: true, spec, events }
}

export function abandonLatest({ sessionId }) {
  const all = listSpecs()
  const spec = latestActiveSpec(all, sessionId)
  if (!spec) return { ok: false }
  spec.status = 'abandoned'
  spec.attempts.push({ at: Date.now(), kind: 'abandon' })
  saveSpec(spec)
  return { ok: true, spec }
}

export async function splitSpec({ parentId, sessionId, text, zh, state, engine, signal }) {
  const all = listSpecs()
  const parent = findSpecForSession(all, sessionId, parentId)
  if (!parent) return { ok: false, reason: 'no-parent' }
  const result = await buildContract({ text, zh, state, engine, sessionId, signal })
  const domain = result.domain || parent.domain || detectDomain(text).domain
  const child = applyContract(
    emptySpec({
      sessionId: parent.sessionId,
      text,
      title: deriveTitle(text),
      parentId: parent.id,
      policyVersion: rsiVersion(state),
      domain,
    }),
    result.contract,
    result.source,
  )
  saveSpec(child)
  parent.children.push(child.id)
  parent.attempts.push({ at: Date.now(), kind: 'split', childId: child.id, childTitle: child.title })
  saveSpec(parent)
  return { ok: true, parent, child, source: result.source }
}

export function latestForSession(sessionId) {
  return latestActiveSpec(listSpecs(), sessionId)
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

export function normalizeLoadedSpecState(state) {
  return ensureArrays(normalizeState(state))
}

export { loadState, loadSpec, saveState, saveSpec, listSpecs, mutateState, appendLog, audit, collectGlossary, latestActiveSpec, childrenOf }
