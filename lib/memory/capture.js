// Deterministic session-memory and project-memory capture. No model calls.
import { extractEventText } from '../context.js'
import {
  DEFAULT_PROJECT_TYPE,
  newMemoryId,
  readSessionMemory,
  stableMemoryId,
  updateSessionMemory,
  writeProjectEntry,
} from './store.js'

function clip(s, n) {
  const t = String(s ?? '').replace(/\r/g, '').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function rememberCue(text) {
  return /(记住|记一下|记下|别忘了|别忘记|以后都|以后一直|remember|don't forget|do not forget|keep in mind)/i.test(String(text || ''))
}

export function noteUserMessage(sessionId, text, { seq = null, at = Date.now() } = {}) {
  const content = clip(text, 800)
  if (!sessionId || !content) return null
  return updateSessionMemory(sessionId, (mem) => {
    const last = mem.recentUser[mem.recentUser.length - 1]
    const dup = last && last.text === content && Number(last.at) && Math.abs(at - Number(last.at)) < 60_000
    if (!dup) {
      mem.recentUser = [...mem.recentUser, { text: content, at, seq }].slice(-8)
    }
    if (rememberCue(content)) {
      const exists = mem.pinned.some((p) => p.text === content || (p.text.length > 40 && content.includes(p.text)))
      if (!exists) {
        mem.pinned = [...mem.pinned, { id: newMemoryId('pin'), text: clip(content, 600), at, seq }].slice(-20)
      }
    }
    if (Number.isFinite(seq)) mem.lastSeq = Math.max(Number(mem.lastSeq) || 0, seq)
    return mem
  })
}

export function captureSessionEvent(sessionId, event) {
  if (!sessionId || !event || typeof event !== 'object') return
  const type = event.type
  if (type === 'user/message') {
    const data = event.data || {}
    const sourceKind = data.source?.kind || data.message?.source?.kind
    if (sourceKind && sourceKind !== 'user') return
    const text = extractEventText(event).trim()
    if (!text) return
    noteUserMessage(sessionId, text, { seq: Number.isFinite(event.seq) ? event.seq : null, at: Date.now() })
    return
  }
  if (type === 'compaction/summary' || (type === 'compaction/end' && !event.data?.error)) {
    updateSessionMemory(sessionId, (mem) => {
      const data = event.data || {}
      const id = data.compactionId || ''
      if (!mem.compactions.some((c) => id && c.compactionId === id && c.kind === type)) {
        mem.compactions = [...mem.compactions, {
          kind: type,
          compactionId: id,
          at: Date.now(),
          seq: Number.isFinite(event.seq) ? event.seq : null,
          summary: clip(data.summary, 500),
        }].slice(-20)
      }
      if (Number.isFinite(event.seq)) mem.lastSeq = Math.max(Number(mem.lastSeq) || 0, event.seq)
      return mem
    })
  }
}

export function setSessionProjectType(sessionId, projectType) {
  if (!sessionId || !projectType) return
  updateSessionMemory(sessionId, (mem) => {
    mem.projectType = String(projectType)
    return mem
  })
}

export function recordConsultedKnowledge(sessionId, entries) {
  const ids = (entries || []).map((e) => e?.id).filter(Boolean)
  if (!sessionId || !ids.length) return
  updateSessionMemory(sessionId, (mem) => {
    mem.consulted = [...new Set([...mem.consulted, ...ids])].slice(-40)
    return mem
  })
}

function statusLabel(status) {
  return {
    accepted: '已完成',
    failed: '失败',
    reopened: '被退回',
    executing: '进行中',
    contracted: '已立约',
  }[status] || status || '未知'
}

export function archiveTaskMemory(spec) {
  if (!spec || !spec.id) return null
  if (spec.status !== 'accepted' && spec.status !== 'failed') return null
  const projectType = spec.projectType || DEFAULT_PROJECT_TYPE
  const sessionId = spec.sessionId || ''
  const memory = sessionId ? readSessionMemory(sessionId) : null
  const id = stableMemoryId(`${sessionId}|${spec.id}|${spec.status}`, 'mem')
  const criteria = (spec.criteria || []).map((c) => {
    const evidence = (c.evidenceIds || []).map((eid) => (spec.evidence || []).find((e) => e.id === eid)).filter(Boolean)
    const evText = evidence.map((e) => `${e.summary || e.quote || e.source || e.kind}`).join('；')
    return `- [${c.status || 'pending'}] ${c.id} ${c.text}${c.check ? `（验证：${c.check}）` : ''}${evText ? `\n  证据：${clip(evText, 300)}` : ''}`
  })
  const recentAttempts = (spec.attempts || []).slice(-3).map((a) => `- ${a.kind || 'attempt'}${a.allPass === true ? ' 通过' : a.allPass === false ? ' 未通过' : ''}：${clip(a.summary || a.note || '', 220)}`)
  const recentUsers = (memory?.recentUser || []).slice(-4).map((m) => `- ${clip(m.text, 240)}`)
  const sources = [...new Set((spec.evidence || []).map((e) => e.source).filter(Boolean).map((s) => clip(s, 160)))]
  const body = [
    `# 任务记忆：${spec.title || spec.id}`,
    '',
    `- 结果：${statusLabel(spec.status)}`,
    `- 领域：${spec.domain || '通用'}；项目类型：${projectType}`,
    `- 验收项：${(spec.criteria || []).length} 条；证据：${(spec.evidence || []).length} 条`,
    '',
    '## 用户原话',
    clip(spec.anchor, 1200) || '（无）',
    '',
    '## 任务文本（含补充）',
    clip(spec.taskText || spec.anchor, 1600) || '（无）',
    '',
    '## 理解与目标',
    [spec.interpretation, spec.deliverable].filter(Boolean).map((x) => clip(x, 600)).join('\n') || '（无）',
    '',
    '## 非目标与假设',
    [...(spec.nonGoals || []).map((x) => `- 不做：${clip(x, 200)}`), ...(spec.assumptions || []).map((x) => `- 假设：${clip(x, 200)}`)].join('\n') || '（无）',
    '',
    '## 验收与证据',
    criteria.join('\n') || '（无）',
    '',
    '## 最近尝试',
    recentAttempts.join('\n') || '（无）',
    '',
    '## 最近用户消息',
    recentUsers.join('\n') || '（无）',
    '',
    '## 来源/产物',
    sources.length ? sources.map((s) => `- ${s}`).join('\n') : '（无）',
  ].join('\n')
  return writeProjectEntry({
    id,
    projectType,
    title: `任务记忆：${clip(spec.title || spec.id, 80)}`,
    summary: `${statusLabel(spec.status)}：${clip(spec.anchor, 160)}`,
    body: clip(body, 10000),
    tags: [...new Set([spec.domain || '通用', projectType, spec.status].filter(Boolean))],
    kind: 'task-outcome',
    sessionId,
    specId: spec.id,
    status: spec.status,
    createdAt: spec.updatedAt || Date.now(),
  })
}
