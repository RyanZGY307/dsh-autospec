// Persistent shared task board for the autospec team orchestrator.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { rootDir, atomicWrite } from '../store.js'

export function teamRoot() {
  return join(rootDir(), 'team')
}

export function boardDir(boardId) {
  return join(teamRoot(), String(boardId).replace(/[^a-zA-Z0-9_.-]/g, '_'))
}

export function boardFile(boardId) {
  return join(boardDir(boardId), 'board.json')
}

export function newBoardId() {
  return `team_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
}

export function newTaskId() {
  return `t_${Date.now().toString(36)}_${randomBytes(2).toString('hex')}`
}

export function createBoard({ id, objective, specId = '', sessionId = '', cwd = '', config = {}, planOnly = false }) {
  const now = Date.now()
  return {
    v: 1,
    id: id || newBoardId(),
    objective: String(objective || '').trim(),
    specId: specId || '',
    sessionId: sessionId || '',
    cwd: cwd || '',
    createdAt: now,
    updatedAt: now,
    status: planOnly ? 'staged' : 'planning',
    config: { ...(config || {}) },
    planOnly: planOnly === true,
    plan: null,
    rootId: null,
    tasks: {},
    order: [],
    warnings: [],
    result: '',
    error: '',
    startedAt: 0,
    finishedAt: 0,
  }
}

export function newTask({
  id,
  key = '',
  parentId = null,
  title,
  description = '',
  acceptance = [],
  role = '',
  writeScope = [],
  dependsOn = [],
  children = [],
}) {
  const now = Date.now()
  return {
    id: id || newTaskId(),
    key: key || '',
    parentId: parentId || null,
    title: String(title || '未命名子任务'),
    description: String(description || ''),
    acceptance: Array.isArray(acceptance) ? acceptance.map(String) : [],
    role: String(role || ''),
    writeScope: Array.isArray(writeScope) ? writeScope.map(String) : [],
    dependsOn: Array.isArray(dependsOn) ? dependsOn.map(String) : [],
    children: Array.isArray(children) ? children.map(String) : [],
    status: 'pending',
    assignee: '',
    attempts: 0,
    output: '',
    error: '',
    reviews: [],
    attemptLog: [],
    createdAt: now,
    updatedAt: now,
    startedAt: 0,
    finishedAt: 0,
  }
}

export function readBoard(boardId) {
  const file = boardFile(boardId)
  try {
    if (!existsSync(file)) return null
    const board = JSON.parse(readFileSync(file, 'utf8'))
    if (!board || typeof board.id !== 'string') return null
    if (!board.tasks || typeof board.tasks !== 'object') board.tasks = {}
    if (!Array.isArray(board.order)) board.order = Object.keys(board.tasks)
    return board
  } catch {
    return null
  }
}

export function writeBoard(board) {
  board.updatedAt = Date.now()
  atomicWrite(boardFile(board.id), JSON.stringify(board, null, 2) + '\n')
  return board
}

export function updateBoard(boardId, fn) {
  const board = readBoard(boardId)
  if (!board) return null
  const result = fn(board) || board
  return writeBoard(result)
}

export function listBoards({ sessionId = '', limit = 20 } = {}) {
  let names = []
  try {
    names = readdirSync(teamRoot()).filter((name) => !name.startsWith('.'))
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    const b = readBoard(name)
    if (!b) continue
    if (sessionId && b.sessionId !== sessionId) continue
    out.push(b)
  }
  out.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
  return Number(limit) > 0 ? out.slice(0, Number(limit)) : out
}

export function latestBoardForSession(sessionId) {
  return listBoards({ sessionId, limit: 1 })[0] || null
}

export function addTask(board, task) {
  board.tasks[task.id] = task
  board.order.push(task.id)
  board.updatedAt = Date.now()
  return task
}

export function getTask(board, taskId) {
  if (!taskId) return null
  return board.tasks[taskId] || Object.values(board.tasks).find((t) => t.key === taskId) || null
}

export function childrenOfTask(board, taskId) {
  const task = getTask(board, taskId)
  if (!task) return []
  return (task.children || []).map((id) => board.tasks[id]).filter(Boolean)
}

export function boardSummaryLines(board, { zh = true } = {}) {
  const lines = []
  const walk = (taskId, depth) => {
    const t = board.tasks[taskId]
    if (!t) return
    const pad = '  '.repeat(depth)
    const deps = t.dependsOn?.length ? (zh ? ` 依赖=${t.dependsOn.join(',')}` : ` deps=${t.dependsOn.join(',')}`) : ''
    const role = (t.assignee || t.role) ? (zh ? ` 负责人=${t.assignee || t.role}` : ` owner=${t.assignee || t.role}`) : ''
    const retry = t.attempts ? (zh ? ` 尝试=${t.attempts}` : ` attempts=${t.attempts}`) : ''
    lines.push(zh
      ? `${pad}- [${t.status}] ${t.id}《${t.title}》${role}${deps}${retry}`
      : `${pad}- [${t.status}] ${t.id} "${t.title}"${role}${deps}${retry}`)
    if (t.error) lines.push(zh ? `${pad}    错误：${String(t.error).slice(0, 200)}` : `${pad}    error: ${String(t.error).slice(0, 200)}`)
    for (const c of t.children || []) walk(c, depth + 1)
  }
  if (board.rootId && board.tasks[board.rootId]) walk(board.rootId, 0)
  else for (const id of board.order) walk(id, 0)
  return lines
}
