// Deterministic, zero-extra-call knowledge capture from task outcomes + downgrade rule.
import { writeEntry, loadIndex, recordFailure, entryHash, findEntry } from './store.js'

function clip(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function latestReview(spec) {
  const attempts = Array.isArray(spec?.attempts) ? spec.attempts : []
  for (let i = attempts.length - 1; i >= 0; i--) {
    const a = attempts[i]
    if (a?.kind === 'review') return a
  }
  return null
}

function evidenceRefs(spec) {
  const list = Array.isArray(spec?.evidence) ? spec.evidence : []
  const ids = list.slice(-3).map((e) => e.id).filter(Boolean)
  return ids.length ? ids.join(', ') : '（无独立证据编号）'
}

function projectTypeOf(spec) {
  return spec?.projectType || '通用'
}

function envOf() {
  const v = process.env.DSH_VERSION || process.env.DSH_APP_VERSION || ''
  return `autospec 0.4.0${v ? ' / DSH ' + v : ''}`
}

function existsSame(hash) {
  return loadIndex().entries.some((e) => e.hash === hash)
}

export function captureSpecOutcome(spec, status, { state, now = Date.now(), reason = '' } = {}) {
  if (!spec || !status) return null
  if (state?.rsi?.config?.knowledge?.enabled === false) return null
  if (process.env.DSH_AUTOSPEC_KB_DISABLE === '1') return null
  const date = new Date(now).toISOString().slice(0, 10)
  const review = latestReview(spec)
  const summary = clip(review?.summary || reason || (status === 'accepted' ? '任务通过验收' : '任务未通过'), 120)
  const accepted = status === 'accepted'
  const contentType = accepted ? '成功案例' : '踩坑经历'
  const title = clip(accepted ? `成功：${spec.title}` : `踩坑：${spec.title}`, 60)
  const body = accepted
    ? [
        `## 适用场景\n${clip(spec.interpretation || spec.deliverable || spec.anchor, 300)}`,
        `## 做法\n${clip(spec.firstStep || spec.deliverable || '按任务要求完成并通过验收', 300)}`,
        `## 验证\n${summary}；证据：${evidenceRefs(spec)}`,
        spec.assumptions?.length ? `## 前提\n${clip(spec.assumptions.join('；'), 200)}` : '',
      ].filter(Boolean).join('\n\n')
    : [
        `## 现象\n${clip(reason || spec.anchor, 300)}`,
        `## 原因/模式\n${summary}`,
        `## 结论\n本次未通过验收，待后续任务验证有效做法。`,
        `## 验证\n证据：${evidenceRefs(spec)}`,
      ].join('\n\n')
  const entry = {
    projectType: projectTypeOf(spec),
    contentType,
    title,
    summary,
    body,
    tags: [spec.domain, 'autospec'].filter(Boolean),
    source: `spec:${spec.id}`,
    environment: envOf(),
    createdAt: date,
    status: 'active',
    failCount: 0,
    failedSpecs: [],
  }
  const hash = entryHash(entry)
  if (existsSame(hash)) return null
  entry.hash = hash
  return writeEntry(entry)
}

function duplicateDowngrade(originalId) {
  return loadIndex().entries.some((e) => e.source === `downgrade:${originalId}`)
}

export function noteKnowledgeOutcome(spec, status) {
  if (!spec?.kbInjected?.length) return []
  if (status !== 'failed' && status !== 'reopened') return []
  const events = []
  for (const hit of spec.kbInjected) {
    const id = typeof hit === 'string' ? hit : hit?.id
    if (!id) continue
    const found = findEntry(id)
    if (!found || found.contentType !== '成功案例' || found.status !== 'active') continue
    const res = recordFailure(id, spec.id)
    if (!res?.changed) continue
    events.push({ id, failCount: res.entry.failCount, downgraded: res.downgraded })
    if (res.downgraded && !duplicateDowngrade(id)) {
      writeEntry({
        projectType: res.entry.projectType,
        contentType: '踩坑经历',
        title: `成功案例失效：${clip(res.entry.title, 50)}`,
        summary: `该方案已在 ${res.entry.failCount} 个任务中验证失败，已标记失效。`,
        body: [
          `## 原方案\n${clip(res.entry.title, 120)}（${res.entry.id}）`,
          `## 适用前提\n见原条目 ${res.entry.id}`,
          '## 失败场景\n在后续任务中通过 mem_search 查到并用于指导，但任务未通过验收。',
          `## 失败次数\n${res.entry.failCount}`,
          '## 替代建议\n先不要优先采用；改用其它已验证经验，或重新验证前提后再使用。',
        ].join('\n\n'),
        tags: [...(res.entry.tags || []), '已失效'],
        source: `downgrade:${id}`,
        environment: envOf(),
        createdAt: new Date().toISOString().slice(0, 10),
        status: 'active',
        failCount: 0,
        failedSpecs: [],
      })
    }
  }
  return events
}

export function captureRsiExperience({ domain, taskId, runId, experience, environment = '' }) {
  if (!experience || !experience.cue || !experience.lesson) return null
  if (process.env.DSH_AUTOSPEC_KB_DISABLE === '1') return null
  const entry = {
    projectType: 'DSH插件与环境',
    contentType: '经验说明',
    title: clip(`Harness²：${experience.lesson}`, 60),
    summary: clip(experience.cue, 120),
    body: [
      `## 情境\n${clip(experience.cue, 300)}`,
      `## 教训\n${clip(experience.lesson, 400)}`,
      experience.edits ? `## 改动要点\n${clip(experience.edits, 400)}` : '',
      `## 证据\n${clip(experience.evidence || '', 300)}`,
      `## 来源\n任务 ${taskId}；运行 ${runId}；领域 ${domain}`,
      experience.confidence ? `## 置信度\n${experience.confidence}` : '',
    ].filter(Boolean).join('\n\n'),
    tags: ['rsi', 'harness2', domain].filter(Boolean),
    source: `rsi:${runId}:${taskId}`,
    environment: environment || envOf(),
    createdAt: new Date().toISOString().slice(0, 10),
    status: 'active',
    failCount: 0,
    failedSpecs: [],
  }
  const hash = entryHash(entry)
  if (existsSame(hash)) return null
  entry.hash = hash
  return writeEntry(entry)
}
