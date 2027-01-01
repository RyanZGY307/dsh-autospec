// Local lexical retrieval over the knowledge index. No model calls.
import { loadIndex } from './store.js'

function tokens(text) {
  const s = String(text ?? '').toLowerCase()
  const out = new Set()
  for (const word of s.match(/[a-z0-9_]{2,}/g) || []) out.add(word)
  for (const run of s.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
  }
  for (const part of s.match(/[\u4e00-\u9fff]+/g) || []) {
    if (part.length === 1) out.add(part)
  }
  return out
}

export function scoreEntry(entry, queryTokens, query) {
  const hay = `${entry.title || ''}\n${entry.summary || ''}\n${(entry.tags || []).join(' ')}\n${entry.projectType || ''}\n${entry.contentType || ''}\n${entry.searchText || ''}`.toLowerCase()
  let score = 0
  for (const t of queryTokens) {
    if (hay.includes(t)) score += t.length >= 2 ? 2 : 1
  }
  if (entry.primary) score += 2
  if (entry.status !== 'active') score -= 100
  if (query && (entry.title || '').includes(query)) score += 4
  return score
}

export function searchKnowledge({ queryText = '', projectType = '', limit = 3, includeTypes = [] } = {}) {
  const index = loadIndex()
  const q = String(queryText || '').trim()
  const qt = tokens(q)
  const wantedTypes = new Set(includeTypes)
  let entries = index.entries.filter((e) => e.status === 'active')
  if (wantedTypes.size) entries = entries.filter((e) => wantedTypes.has(e.contentType))
  if (projectType) {
    const preferred = entries.filter((e) => e.projectType === projectType || e.projectType === '通用')
    if (preferred.length) entries = preferred
  }
  const scored = entries
    .map((e) => ({ entry: e, score: scoreEntry(e, qt, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || String(b.entry.createdAt).localeCompare(String(a.entry.createdAt)))
    .slice(0, Math.max(1, Number(limit) || 3))
  return scored.map(({ entry, score }) => ({
    id: entry.id,
    title: entry.title,
    summary: entry.summary || '',
    projectType: entry.projectType,
    contentType: entry.contentType,
    path: entry.path,
    score,
  }))
}

export function formatKnowledgeHits(hits, maxChars = 500) {
  if (!Array.isArray(hits) || hits.length === 0) return ''
  const lines = ['本地知识库命中（仅参考，引用时可写编号）：']
  for (const h of hits.slice(0, 3)) {
    lines.push(`- [${h.id}]《${h.title}》${h.summary ? '：' + h.summary : ''}（${h.projectType}/${h.contentType}；路径 ${h.path}）`)
  }
  let text = lines.join('\n')
  if (text.length > maxChars) text = text.slice(0, maxChars - 1) + '…'
  return text
}
