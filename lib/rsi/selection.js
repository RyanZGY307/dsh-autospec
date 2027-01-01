// Blind selection over anonymized final deliverables, plus reflection parsing.
import { createHash } from 'node:crypto'
import { buildSelectorContext, buildReflectionContext } from './context.js'
import { selectMission, reflectMission } from './prompts.js'

function sha1(s) {
  return createHash('sha1').update(String(s)).digest('hex')
}

function anonId(i) {
  let n = i + 1
  let out = ''
  while (n) {
    n -= 1
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26)
  }
  return out
}

export function assignIds(labels, { taskId = '', k = 1, mode = 'sequential' } = {}) {
  const seed = sha1(`${taskId}|${k}|${mode}`)
  const ordered = [...labels].sort((a, b) => sha1(seed + a).localeCompare(sha1(seed + b)))
  const map = {}
  ordered.forEach((label, i) => {
    map[anonId(i)] = label
  })
  return map
}

export function parseChoice(text) {
  const m = /```choice\s*\n?\s*([A-Za-z0-9_-]+)\s*\n?```/i.exec(String(text || ''))
  return m ? m[1] : ''
}

export function parseWhy(text) {
  return /<why>([\s\S]*?)<\/why>/i.exec(String(text || ''))?.[1]?.trim() || ''
}

export function parseExperience(text) {
  const m = /<experience>([\s\S]*?)<\/experience>/i.exec(String(text || ''))
  if (!m) return null
  const raw = m[1].trim()
  try {
    const obj = JSON.parse(raw)
    if (obj && typeof obj === 'object') return normalizeExperience(obj)
  } catch {
    // fall through to key: value lines
  }
  const out = {}
  for (const line of raw.split('\n')) {
    const mm = /^\s*[-*]?\s*([A-Za-z]+)\s*:\s*(.+)$/.exec(line)
    if (mm) out[mm[1].toLowerCase()] = mm[2].trim()
  }
  return normalizeExperience(out)
}

function normalizeExperience(obj) {
  if (!obj || typeof obj !== 'object') return null
  const out = {}
  for (const key of ['cue', 'lesson', 'evidence', 'confidence']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) out[key] = obj[key].trim()
  }
  const edits = /<edits>([\s\S]*?)<\/edits>/i
  return out.cue && out.lesson && out.evidence ? out : (Object.keys(out).length ? out : null)
}

export function parseEdits(text) {
  return /<edits>([\s\S]*?)<\/edits>/i.exec(String(text || ''))?.[1]?.trim() || ''
}

export async function selectFinal({
  runner,
  task,
  finals,
  parentAgent,
  signal,
  runDir,
  config = {},
  log = () => {},
}) {
  const evaluated = finals.map((f) => {
    const run = f.run || {}
    const text = String(run.text || '')
    const delivered = run.ok !== false && (text.trim().length > 0 || (run.changedFiles || []).length > 0)
    return { ...f, run: { ...run, delivered } }
  })
  if (evaluated.length === 1) {
    return {
      chosen: evaluated[0],
      idMap: {},
      why: '只有一个最终候选，直接选中',
      fallback: false,
      trivial: true,
      selectorRun: null,
      candidates: evaluated.map((x) => x.label),
    }
  }
  const usable = evaluated.filter((x) => x.run.delivered)
  const pool = usable.length ? usable : evaluated
  const idMap = assignIds(pool.map((x) => x.label), { taskId: task.taskId, k: finals.length, mode: finals[0]?.mode || 'sequential' })
  const candidates = Object.entries(idMap).map(([id, label]) => ({ id, label, run: pool.find((x) => x.label === label)?.run }))
  const root = `${runDir}/contexts/selector`
  buildSelectorContext({
    root,
    prompt: selectMission({ k: finals.length, mode: finals[0]?.mode || 'sequential' }),
    task,
    candidates,
  })
  let selRun = null
  try {
    selRun = await runner.run({
      label: 'selector',
      purpose: 'select',
      prompt: selectMission({ k: finals.length, mode: finals[0]?.mode || 'sequential' }),
      workspace: root,
      harness: null,
      parentAgent,
      signal,
      timeoutMs: (config.childTimeoutMinutes || 20) * 60 * 1000,
    })
  } catch (error) {
    const fallback = pool[0]
    return {
      chosen: fallback,
      idMap,
      why: `selector 失败，使用兜底：${error instanceof Error ? error.message : String(error)}`,
      fallback: true,
      trivial: false,
      selectorRun: null,
      candidates: pool.map((x) => x.label),
    }
  }
  const choice = parseChoice(selRun?.text || '')
  const label = idMap[choice]
  const chosen = pool.find((x) => x.label === label)
  if (!chosen) {
    const fallback = pool[0]
    return {
      chosen: fallback,
      idMap,
      why: `selector 没有给出有效选择；使用兜底：${parseWhy(selRun?.text || '') || '无理由'}`,
      fallback: true,
      trivial: false,
      selectorRun: selRun,
      candidates: pool.map((x) => x.label),
    }
  }
  return {
    chosen,
    idMap,
    why: parseWhy(selRun?.text || '') || selRun?.text || '',
    fallback: false,
    trivial: false,
    selectorRun: selRun,
    candidates: pool.map((x) => x.label),
  }
}

export async function reflectAdoption({
  runner,
  task,
  selection,
  finals,
  candidates = null,
  baseTree,
  adoptedTree,
  decisions = '',
  parentAgent,
  signal,
  runDir,
  config = {},
}) {
  if (config.reflection === false) return { experience: null, run: null, reason: 'disabled' }
  const root = `${runDir}/contexts/reflection`
  buildReflectionContext({
    root,
    prompt: reflectMission({ k: finals.length, mode: finals[0]?.mode || 'sequential' }),
    task,
    baseTree,
    adoptedTree,
    candidates: candidates && candidates.length ? candidates : finals,
    runs: finals.map((f) => f.run).filter(Boolean),
    decisions: `# Selection reason\n${selection.why || ''}\n\n${decisions || ''}`,
  })
  let run
  try {
    run = await runner.run({
      label: 'reflection',
      purpose: 'reflect',
      prompt: reflectMission({ k: finals.length, mode: finals[0]?.mode || 'sequential' }),
      workspace: root,
      harness: null,
      parentAgent,
      signal,
      timeoutMs: (config.childTimeoutMinutes || 20) * 60 * 1000,
    })
  } catch (error) {
    return { experience: null, run: null, reason: `reflection failed: ${error instanceof Error ? error.message : error}` }
  }
  const experience = parseExperience(run?.text || '')
  return { experience, run, reason: experience ? '' : 'reflection output contained no valid experience' }
}
