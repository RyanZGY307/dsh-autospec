// Local cross-conversation knowledge base store. Zero model calls.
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
import { dirname, join, relative } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'

export const KB_DIR_NAME = '经验总结知识库（dsh-autospec创建）'
export const CONTENT_TYPES = ['踩坑经历', '经验说明', '成功案例', '工具与Skill建议', '理论分析', '技术建议', '项目研究']
export const DEFAULT_PROJECT_TYPE = '通用'

export function workspaceRoot() {
  if (process.env.DSH_AUTOSPEC_WORKSPACE) return process.env.DSH_AUTOSPEC_WORKSPACE
  try {
    if (existsSync('/root/workspace')) return '/root/workspace'
  } catch {
    // ignore
  }
  return process.cwd()
}

export function kbRoot() {
  return process.env.DSH_AUTOSPEC_KB_ROOT || join(workspaceRoot(), KB_DIR_NAME)
}

export function rsiMachineRoot() {
  return join(kbRoot(), '_rsi')
}

export function indexFile() {
  return join(kbRoot(), '.index.json')
}

export function inboxFile() {
  return join(kbRoot(), '.inbox.jsonl')
}

export function ensureKb() {
  mkdirSync(kbRoot(), { recursive: true })
  mkdirSync(rsiMachineRoot(), { recursive: true })
}

export function atomicWrite(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, file)
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // ignore
    }
    throw error
  }
}

function emptyIndex() {
  return { version: 1, entries: [] }
}

export function loadIndex() {
  try {
    if (!existsSync(indexFile())) return emptyIndex()
    const raw = JSON.parse(readFileSync(indexFile(), 'utf8'))
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.entries)) return emptyIndex()
    return { version: 1, entries: raw.entries.filter((e) => e && typeof e.id === 'string' && typeof e.title === 'string') }
  } catch {
    return emptyIndex()
  }
}

export function saveIndex(index) {
  ensureKb()
  atomicWrite(indexFile(), JSON.stringify({ version: 1, entries: index.entries || [] }, null, 2) + '\n')
}

export function safeSegment(value, fallback = '未分类') {
  const s = String(value ?? '').replace(/[\\/]+/g, '_').replace(/\.\.+/g, '_').trim()
  return s || fallback
}

export function newEntryId(prefix = 'KB') {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`
}

export function hashContent(text) {
  return createHash('sha1').update(String(text ?? '')).digest('hex')
}

export function entryHash(entry) {
  return hashContent([entry.projectType, entry.contentType, entry.title, entry.summary, entry.body].join('\u0000'))
}

export function entryPath(entry) {
  return join(kbRoot(), safeSegment(entry.projectType), safeSegment(entry.contentType), `${safeSegment(entry.id, 'entry')}.md`)
}

export function formatEntry(entry) {
  const lines = [
    `# ${entry.title}`,
    '',
    `- ID: ${entry.id}`,
    `- 日期: ${entry.createdAt || ''}`,
    `- 环境: ${entry.environment || ''}`,
    `- 项目类型: ${entry.projectType || DEFAULT_PROJECT_TYPE}`,
    `- 类型: ${entry.contentType || '经验说明'}`,
    `- 状态: ${entry.status || 'active'}`,
    `- 标签: ${(entry.tags || []).join(', ')}`,
    `- 来源: ${entry.source || ''}`,
    `- 失败次数: ${Number(entry.failCount) || 0}`,
    '',
    String(entry.body || '').trim(),
    '',
  ]
  return lines.join('\n')
}

export function upsertIndex(entry) {
  const index = loadIndex()
  const i = index.entries.findIndex((e) => e.id === entry.id)
  if (i >= 0) index.entries[i] = entry
  else index.entries.push(entry)
  saveIndex(index)
  return index
}

export function writeEntry(entry) {
  const record = {
    ...entry,
    id: entry.id || newEntryId(entry.contentType === '成功案例' ? 'OK' : entry.contentType === '踩坑经历' ? 'PT' : 'KB'),
    projectType: safeSegment(entry.projectType || DEFAULT_PROJECT_TYPE, DEFAULT_PROJECT_TYPE),
    contentType: CONTENT_TYPES.includes(entry.contentType) ? entry.contentType : '经验说明',
    createdAt: entry.createdAt || new Date().toISOString().slice(0, 10),
    status: entry.status || 'active',
    failCount: Number(entry.failCount) || 0,
    failedSpecs: Array.isArray(entry.failedSpecs) ? entry.failedSpecs : [],
    tags: Array.isArray(entry.tags) ? entry.tags.filter(Boolean) : [],
  }
  record.hash = record.hash || entryHash(record)
  record.path = entryPath(record)
  record.searchText = [record.title, record.summary, (record.tags || []).join(' '), String(record.body || '').slice(0, 1000)].join(' ').slice(0, 1500)
  mkdirSync(dirname(record.path), { recursive: true })
  atomicWrite(record.path, formatEntry(record))
  upsertIndex(record)
  return record
}

export function findEntry(id) {
  return loadIndex().entries.find((e) => e.id === id) || null
}

export function appendInbox(record) {
  ensureKb()
  const item = {
    ...record,
    id: record.id || newEntryId('IN'),
    createdAt: record.createdAt || new Date().toISOString(),
  }
  appendFileSync(inboxFile(), JSON.stringify(item) + '\n', 'utf8')
  return item
}

export function readInbox() {
  try {
    if (!existsSync(inboxFile())) return []
    return readFileSync(inboxFile(), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

export function writeInbox(items) {
  ensureKb()
  atomicWrite(inboxFile(), (items || []).map((x) => JSON.stringify(x)).join('\n') + ((items || []).length ? '\n' : ''))
}

export function setStatus(id, status) {
  const index = loadIndex()
  const entry = index.entries.find((e) => e.id === id)
  if (!entry) return null
  entry.status = status
  saveIndex(index)
  try {
    if (entry.path && existsSync(entry.path)) {
      let text = readFileSync(entry.path, 'utf8')
      text = text.replace(/^- 状态: .*$/m, `- 状态: ${status}`)
      atomicWrite(entry.path, text)
    }
  } catch {
    // index remains authoritative
  }
  return entry
}

export function recordFailure(id, specId) {
  const index = loadIndex()
  const entry = index.entries.find((e) => e.id === id)
  if (!entry) return null
  entry.failedSpecs = Array.isArray(entry.failedSpecs) ? entry.failedSpecs : []
  if (specId && entry.failedSpecs.includes(specId)) return { entry, changed: false }
  if (specId) entry.failedSpecs.push(specId)
  entry.failCount = (Number(entry.failCount) || 0) + 1
  let downgraded = false
  if (entry.contentType === '成功案例' && entry.failCount >= 2 && entry.status !== 'invalid') {
    entry.status = 'invalid'
    downgraded = true
  }
  saveIndex(index)
  try {
    if (entry.path && existsSync(entry.path)) {
      let text = readFileSync(entry.path, 'utf8')
      text = text.replace(/^- 状态: .*$/m, `- 状态: ${entry.status}`)
      text = text.replace(/^- 失败次数: .*$/m, `- 失败次数: ${entry.failCount}`)
      atomicWrite(entry.path, text)
    }
  } catch {
    // ignore
  }
  return { entry, changed: true, downgraded }
}

export function listEntries({ status = 'active', projectType = '', contentType = '' } = {}) {
  return loadIndex().entries.filter((e) => {
    if (status && e.status !== status) return false
    if (projectType && e.projectType !== projectType) return false
    if (contentType && e.contentType !== contentType) return false
    return true
  })
}

export function relocatePath(path, fromRoot = kbRoot()) {
  return relative(fromRoot, path)
}

export function ensureProjectType(projectType) {
  const dir = join(kbRoot(), safeSegment(projectType, DEFAULT_PROJECT_TYPE))
  mkdirSync(dir, { recursive: true })
  return dir
}

export function ensureContentType(projectType, contentType) {
  const dir = join(ensureProjectType(projectType), safeSegment(contentType, '经验说明'))
  mkdirSync(dir, { recursive: true })
  return dir
}

export function listKbFiles() {
  const out = []
  if (!existsSync(kbRoot())) return out
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name.startsWith('.') || name === '_rsi') continue
      const path = join(dir, name)
      let st
      try {
        st = statSync(path)
      } catch {
        continue
      }
      if (st.isDirectory()) walk(path)
      else if (name.endsWith('.md')) out.push(path)
    }
  }
  walk(kbRoot())
  return out
}
