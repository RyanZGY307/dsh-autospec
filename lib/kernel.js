// Spec kernel: contract compile, evidence, verdict and RSI outcomes.
import { harnessTextFor } from './rsi/store.js'
import { noteSpecOutcome } from './rsi/outcomes.js'
import { rsiVersion } from './rsi/state.js'
import { generateJson } from './llm.js'
import * as P from './prompts.js'
import {
  appendLog,
  appendAttempt,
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
  reportCaught,
  saveState,
  saveSpec,
  childrenOf,
} from './store.js'
import { detectDomain, getLevel, profileHint, styleLine } from './profile.js'

function prepared(state, text, zh) {
  const domain = detectDomain(text).domain
  const style = profileHint(state, domain, zh)
  return { domain, style, rules: harnessTextFor(state, domain, zh) }
}

export async function buildContract({ text, zh, state, engine, sessionId, signal }) {
  const { domain, style, rules } = prepared(state, text, zh)
  const system = P.specSystem(zh, rules, style)
  const base = P.specUser(zh, text)
  const deadline = Date.now() + 30_000
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    if (attempt > 0 && remaining < 1000) break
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
        timeoutMs: remaining,
      })
      const contract = P.normalizeContract(P.parseModelJson(raw), text, zh)
      if (contract) {
        if (!contract.title) contract.title = deriveTitle(text, zh ? 16 : 24)
        return { contract, source: 'model', domain }
      }
    } catch (error) {
      if (signal?.aborted) throw error
      // A timeout or abort is final: do not start a second attempt that could
      // push the total past the 30 second deadline.
      if (error?.code === 'timeout' || error?.name === 'AbortError' || error?.code === 'aborted') break
      reportCaught('kernel-build-contract', error)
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
  const { domain, style, rules } = prepared(state, text, zh)
  const system = P.specSystem(zh, rules, style)
  let base = P.specUser(zh, text)
  if (Array.isArray(previousQuestions) && previousQuestions.length && answer) {
    const qa = previousQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n')
    base += zh
      ? `\n\n之前问过的问题：\n${qa}\n用户的回答：${P.clipText(answer, 500)}`
      : `\n\nPrevious clarifying questions:\n${qa}\nThe user's answer: ${P.clipText(answer, 500)}`
  }
  const deadline = Date.now() + 30_000
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    if (attempt > 0 && remaining < 1000) break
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
        timeoutMs: remaining,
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
      if (error?.code === 'timeout' || error?.name === 'AbortError' || error?.code === 'aborted') break
      reportCaught('kernel-compile-spec', error)
      break
    }
  }
  const contract = P.fallbackContract(text, zh)
  contract.title = deriveTitle(text, zh ? 16 : 24)
  return { kind: 'contract', contract, source: 'local', domain }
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
    reportCaught('kernel-review-spec', error)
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
  appendAttempt(spec, {
    at: Date.now(),
    kind: 'review',
    allPass,
    pattern,
    summary: summary || (zh ? (allPass ? '全部验收通过' : '仍有未通过的验收') : (allPass ? 'All criteria passed' : 'Some criteria failed')),
    results,
  })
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
  appendAttempt(parent, { at: Date.now(), kind: 'split', childId: child.id, childTitle: child.title })
  saveSpec(parent)
  return { ok: true, parent, child, source: result.source }
}

export { loadState, loadSpec, saveState, saveSpec, listSpecs, mutateState, appendLog, audit, latestActiveSpec, childrenOf }
