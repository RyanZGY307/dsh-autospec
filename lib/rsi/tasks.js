// DSH local task packages: original request + bounded workspace snapshot + hidden rubric.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, relative, sep } from 'node:path'
import { taskDir, tasksRoot, ensureRsiDirs, configOf } from './store.js'
import { KB_DIR_NAME } from '../kb/store.js'
import { loadSpec } from '../store.js'

const IGNORED_DIRS = new Set(['node_modules', '.git', '.cache', '.next', '.turbo', 'dist', 'build', 'coverage', '经验与踩坑记录', KB_DIR_NAME])

function dirSize(dir, limitBytes, size = { value: 0 }) {
  if (size.value > limitBytes) return size
  let list
  try {
    list = readdirSync(dir)
  } catch {
    return size
  }
  for (const name of list) {
    const path = join(dir, name)
    let st
    try {
      st = statSync(path)
    } catch {
      continue
    }
    if (st.isDirectory()) {
      if (IGNORED_DIRS.has(name)) continue
      dirSize(path, limitBytes, size)
    } else if (st.isFile()) {
      size.value += st.size
    }
    if (size.value > limitBytes) return size
  }
  return size
}

export function inferProjectType(spec) {
  return spec?.projectType || '通用'
}

export function captureTaskPackage({ spec, cwd, taskText, state, now = Date.now() }) {
  if (!spec?.id || !cwd) return { ok: false, reason: 'no-cwd' }
  if (process.env.DSH_AUTOSPEC_TASK_CAPTURE === '0') return { ok: false, reason: 'disabled' }
  const cfg = configOf(state)
  if (cfg.captureSnapshots === false) return { ok: false, reason: 'disabled' }
  ensureRsiDirs()
  const dir = taskDir(spec.id)
  mkdirSync(dir, { recursive: true })
  const prompt = String(taskText || spec.taskText || spec.anchor || '').trim()
  writeFileSync(join(dir, 'task.md'), prompt + '\n', 'utf8')
  const rubric = {
    specId: spec.id,
    title: spec.title,
    criteria: (spec.criteria || []).map((c) => ({ id: c.id, text: c.text, check: c.check, type: c.type })),
    nonGoals: spec.nonGoals || [],
    assumptions: spec.assumptions || [],
  }
  writeFileSync(join(dir, 'rubric.json'), JSON.stringify(rubric, null, 2) + '\n', 'utf8')
  let captured = false
  let sourceSize = 0
  let partial = false
  const skipped = []
  let error = ''
  const sourceDir = join(dir, 'source')
  try {
    const maxBytes = Math.max(1, Number(cfg.maxWorkspaceMB) || 50) * 1024 * 1024
    const skipTop = new Set()
    let included = 0
    for (const name of readdirSync(cwd)) {
      if (IGNORED_DIRS.has(name)) continue
      const path = join(cwd, name)
      let st
      try {
        st = statSync(path)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        const size = dirSize(path, maxBytes)
        if (size.value > maxBytes) {
          skipTop.add(name)
          skipped.push(name)
        } else {
          included += size.value
        }
      } else if (st.isFile()) {
        if (st.size > maxBytes) skipped.push(name)
        else included += st.size
      }
    }
    sourceSize = included
    if (included > maxBytes) {
      error = `workspace exceeds ${cfg.maxWorkspaceMB}MB`
    } else if (skipTop.size > 0 || skipped.length > 0) {
      partial = true
    }
    if (!error) {
      rmSync(sourceDir, { recursive: true, force: true })
      cpSync(cwd, sourceDir, {
        recursive: true,
        filter: (src) => {
          if (src === cwd) return true
          const parts = relative(cwd, src).split(sep)
          if (parts.some((seg) => IGNORED_DIRS.has(seg))) return false
          if (parts[0] && skipTop.has(parts[0])) return false
          return true
        },
      })
      captured = existsSync(sourceDir)
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  const meta = {
    taskId: spec.id,
    specId: spec.id,
    sessionId: spec.sessionId || '',
    title: spec.title,
    domain: spec.domain || 'general',
    projectType: inferProjectType(spec),
    cwd,
    createdAt: now,
    sourceCaptured: captured,
    partial,
    skipped,
    sourceSize,
    error,
    taskText: prompt,
  }
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')
  spec.rsiTaskPackage = { taskId: spec.id, captured, at: now, error }
  return { ok: captured, dir, meta }
}

export function loadTaskPackage(taskId) {
  const dir = taskDir(taskId)
  if (!existsSync(join(dir, 'meta.json'))) return null
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
    if (!meta.sessionId && meta.specId) {
      const oldSpec = loadSpec(meta.specId)
      if (oldSpec?.sessionId) meta.sessionId = oldSpec.sessionId
    }
    const taskText = readFileSync(join(dir, 'task.md'), 'utf8').trim()
    let rubric = null
    try {
      rubric = JSON.parse(readFileSync(join(dir, 'rubric.json'), 'utf8'))
    } catch {
      // optional
    }
    return {
      ...meta,
      dir,
      taskText,
      rubric,
      sourceDir: join(dir, 'source'),
      sourceAvailable: meta.sourceCaptured && existsSync(join(dir, 'source')),
    }
  } catch {
    return null
  }
}

export function listTaskPackages({ domain = '', limit = 20 } = {}) {
  if (!existsSync(tasksRoot())) return []
  const out = []
  for (const name of readdirSync(tasksRoot())) {
    const item = loadTaskPackage(name)
    if (!item) continue
    if (domain && item.domain !== domain) continue
    out.push(item)
  }
  return out.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).slice(0, limit)
}

export function latestCapturedTask({ domain = '' } = {}) {
  const all = listTaskPackages({ domain, limit: 100 }).filter((t) => t.sourceAvailable)
  return all.find((t) => !t.partial) || all[0] || null
}
