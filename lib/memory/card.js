// Builds short memory cards. Current-task material always ranks first; other
// conversations are never included here (they are tool-only).
import { latestActiveSpec } from '../store.js'
import { readSessionMemory } from './store.js'

function clip(s, n) {
  const t = String(s ?? '').replace(/\r/g, '').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function latestSpecForSession(specs, sessionId) {
  return (specs || [])
    .filter((s) => s?.sessionId === sessionId)
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0] || null
}

function criteriaLine(spec, limit = 4) {
  const list = spec?.criteria || []
  if (!list.length) return ''
  const shown = list.slice(0, limit).map((c) => `[${c.status || 'pending'}] ${c.id} ${clip(c.text, 48)}`).join('；')
  return shown + (list.length > limit ? `；等 ${list.length} 条` : '')
}

function evidenceLine(spec, limit = 3) {
  const list = spec?.evidence || []
  if (!list.length) return ''
  return list.slice(-limit).map((e) => `- [${e.kind || 'evidence'}] ${clip(e.summary || e.quote || e.source || '', 120)}`).join('\n')
}

function attemptLine(spec) {
  const attempts = spec?.attempts || []
  if (!attempts.length) return ''
  const last = attempts[attempts.length - 1]
  return clip(last.summary || last.note || last.kind || '', 160)
}

function recentUserLines(mem, exclude, limit = 3) {
  const out = []
  const seen = new Set()
  for (let i = (mem.recentUser || []).length - 1; i >= 0 && out.length < limit; i--) {
    const text = String(mem.recentUser[i].text || '').trim()
    if (!text || text === exclude || seen.has(text)) continue
    seen.add(text)
    out.push(`- ${clip(text, 180)}`)
  }
  return out.reverse()
}

export function buildSessionMemoryCard({ sessionId, state = null, specs = [], mode = 'normal' }) {
  if (!sessionId) return ''
  const mem = readSessionMemory(sessionId)
  const active = latestActiveSpec(specs, sessionId)
  const spec = active || (mode === 'restore' ? latestSpecForSession(specs, sessionId) : null)
  const pinned = (mem.pinned || []).slice(-5)
  const restore = mode === 'restore'
  if (!spec && !pinned.length && !(restore && (mem.recentUser || []).length)) return ''
  const lines = [restore ? '【上下文压缩后的记忆恢复 · 当前任务优先】' : '【本次对话记忆 · 当前任务优先】']
  if (spec) {
    lines.push(`当前任务：《${clip(spec.title, 40)}》（${spec.status || ''}；id=${spec.id}）`)
    lines.push(`用户原话：${clip(spec.anchor, 300)}`)
    if (spec.taskText && String(spec.taskText).trim() !== String(spec.anchor || '').trim()) {
      lines.push(`任务文本/补充：${clip(spec.taskText, restore ? 500 : 260)}`)
    }
    const cs = criteriaLine(spec, restore ? 6 : 4)
    if (cs) lines.push(`验收进度：${cs}`)
    const ev = evidenceLine(spec, restore ? 5 : 3)
    if (ev) lines.push(`最近证据：\n${ev}`)
    const at = attemptLine(spec)
    if (at) lines.push(`最近尝试：${at}`)
    if (spec.assumptions?.length) lines.push(`假设：${clip(spec.assumptions.slice(0, 3).join('；'), restore ? 300 : 160)}`)
    const users = recentUserLines(mem, spec.anchor, restore ? 4 : 2)
    if (users.length) lines.push(`最近用户补充/更正：\n${users.join('\n')}`)
  } else {
    const users = recentUserLines(mem, '', restore ? 4 : 2)
    if (users.length) lines.push(`最近用户消息：\n${users.join('\n')}`)
  }
  if (pinned.length) {
    lines.push(`记住的细节（置顶）：\n${pinned.map((p) => `- ${clip(p.text, restore ? 260 : 180)}`).join('\n')}`)
  }
  lines.push('明细可用 mem_search（默认查本次对话；跨对话要显式 scope=project 或 global）或 ctx_get 查询。')
  return clip(lines.join('\n'), restore ? 1800 : 700)
}

export function buildProposalMemory({ sessionId, specs = [], taskId = '' }) {
  if (!sessionId) return ''
  const mem = readSessionMemory(sessionId)
  const spec = (taskId ? (specs || []).find((s) => s?.id === taskId) : null) ||
    latestSpecForSession(specs, sessionId) || latestActiveSpec(specs, sessionId)
  if (!spec && !(mem.recentUser || []).length && !(mem.pinned || []).length) return ''
  const lines = ['# 当前任务记忆（仅用户提供的信息；无验收/评分）']
  if (spec) {
    lines.push(`- 任务：${clip(spec.title, 60)}`)
    lines.push(`- 用户原话：${clip(spec.anchor, 700)}`)
    if (spec.taskText && String(spec.taskText).trim() !== String(spec.anchor || '').trim()) {
      lines.push(`- 任务文本/补充：${clip(spec.taskText, 900)}`)
    }
  }
  const users = recentUserLines(mem, spec?.anchor, 4)
  if (users.length) lines.push(`- 最近用户补充/更正：\n${users.join('\n')}`)
  if (mem.pinned?.length) {
    lines.push(`- 用户要求记住的细节：\n${mem.pinned.slice(-5).map((p) => `  - ${clip(p.text, 300)}`).join('\n')}`)
  }
  return clip(lines.join('\n'), 1400)
}
