// Planner child agent + strict task-tree validation/normalization.
import { parseModelJson } from '../prompts.js'
import { newTask, newTaskId } from './store.js'
import { plannerPrompt } from './prompts.js'

function clip(s, n) {
  const t = String(s ?? '').replace(/\r/g, '').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function strList(value) {
  if (!Array.isArray(value)) return []
  return value.map((x) => String(x ?? '').trim()).filter(Boolean)
}

function checkSiblingDeps(children, errors) {
  const keys = new Map()
  for (const c of children) {
    if (!c.key) errors.push(`子任务「${c.title || '未命名'}」缺少 key`)
    else if (keys.has(c.key)) errors.push(`同级子任务 key 重复：${c.key}`)
    else keys.set(c.key, c)
  }
  const graph = new Map()
  for (const c of children) {
    const deps = Array.isArray(c.dependsOn) ? c.dependsOn.map(String) : []
    graph.set(c.key, deps)
    for (const d of deps) {
      if (!keys.has(d)) errors.push(`子任务 ${c.key} 的依赖不存在或不在同一层：${d}`)
      if (d === c.key) errors.push(`子任务 ${c.key} 不能依赖自己`)
    }
  }
  const visiting = new Set()
  const visited = new Set()
  const dfs = (key) => {
    if (visiting.has(key)) return true
    if (visited.has(key)) return false
    visiting.add(key)
    for (const d of graph.get(key) || []) {
      if (graph.has(d) && dfs(d)) return true
    }
    visiting.delete(key)
    visited.add(key)
    return false
  }
  for (const key of keys.keys()) {
    if (dfs(key)) {
      errors.push(`同级子任务依赖成环：${key}`)
      break
    }
  }
  return keys
}

export function validateAndBuildPlan(raw, { objective = '', config = {} } = {}) {
  const errors = []
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['规划不是 JSON 对象'], tasks: [], order: [], rootId: null }
  const minSub = Number(config.minSubtasks) || 2
  const maxSub = Number(config.maxSubtasks) || 4
  const maxDepth = Number(config.maxDepth) || 0
  const maxTasks = Number(config.maxTasksPerRun) || 12
  const tasks = {}
  const order = []
  let count = 0

  const make = (data, { parentId = null, depth = 0, isRoot = false, fixedId = null, siblingKeys = new Map() } = {}) => {
    count++
    if (count > maxTasks) {
      errors.push(`任务树节点超过上限 ${maxTasks}`)
      return null
    }
    if (maxDepth > 0 && depth > maxDepth) {
      errors.push(`任务树深度超过上限 ${maxDepth}`)
      return null
    }
    const title = String(data?.title || (isRoot ? objective : '')).trim()
    if (!title) errors.push('存在没有 title 的节点')
    const acceptance = strList(data?.acceptance)
    if (!acceptance.length) errors.push(`节点《${title || '未命名'}》缺少 acceptance 验收标准`)
    const childrenRaw = data?.children === undefined ? [] : data.children
    if (!Array.isArray(childrenRaw)) {
      errors.push(`节点《${title}》的 children 不是数组`)
      return null
    }
    if (childrenRaw.length > 0 && (childrenRaw.length < minSub || childrenRaw.length > maxSub)) {
      errors.push(`节点《${title}》的子任务数 ${childrenRaw.length} 不在 ${minSub}–${maxSub} 范围（不想拆就返回 children: []）`)
    }
    if (childrenRaw.length > 0) {
      checkSiblingDeps(childrenRaw, errors)
    }
    const deps = isRoot ? [] : (Array.isArray(data?.dependsOn) ? data.dependsOn.map(String).map((k) => siblingKeys.get(k)).filter(Boolean) : [])
    const id = fixedId || newTaskId()
    const task = newTask({
      id,
      key: isRoot ? 'root' : String(data?.key || ''),
      parentId,
      title: title || (isRoot ? objective : '未命名子任务'),
      description: String(data?.description || ''),
      acceptance,
      role: data?.role || (isRoot ? '协调者' : '执行者'),
      writeScope: strList(data?.writeScope),
      dependsOn: deps,
      children: [],
    })
    tasks[id] = task
    order.push(id)
    if (childrenRaw.length > 0) {
      const entries = childrenRaw.map((c) => ({ raw: c, id: newTaskId(), key: String(c?.key || '') }))
      const keyMap = new Map()
      for (const e of entries) if (e.key && !keyMap.has(e.key)) keyMap.set(e.key, e.id)
      task.children = entries.map((e) => e.id)
      for (const e of entries) {
        make(e.raw, { parentId: id, depth: depth + 1, isRoot: false, fixedId: e.id, siblingKeys: keyMap })
      }
    }
    return task
  }

  const root = make({ ...raw, children: raw.children || [] }, { isRoot: true })
  if (!root) errors.push('无法生成根任务')
  return { ok: errors.length === 0, errors, tasks, order, rootId: root?.id || null }
}

export function buildFallbackRoot(objective, config = {}) {
  const id = newTaskId()
  const task = newTask({
    id,
    key: 'root',
    parentId: null,
    title: clip(objective || '任务', 80),
    description: String(objective || ''),
    acceptance: ['完成目标并给出可核对的结果'],
    role: '执行者',
    writeScope: [],
    dependsOn: [],
    children: [],
  })
  return { ok: true, errors: [], tasks: { [id]: task }, order: [id], rootId: id, fallback: true, fallbackReason: '' }
}

export async function planTeam({ runner, board, config, parentAgent, signal, context = '' }) {
  const objective = board.objective || '任务'
  const basePrompt = plannerPrompt({ objective, context, config, workspace: board.cwd })
  let lastError = ''
  let lastRun = null
  for (let attempt = 1; attempt <= 2; attempt++) {
    const prompt = lastError
      ? `${basePrompt}\n\n上一次规划无效：${lastError}\n请只返回修正后的 JSON。`
      : basePrompt
    let run
    try {
      run = await runner.run({
        label: `team-planner-${attempt}`,
        purpose: 'team-planner',
        prompt,
        workspace: board.cwd,
        harness: null,
        parentAgent,
        signal,
        timeoutMs: (config.childTimeoutMinutes || 20) * 60_000,
        sessionPrefix: 'session-asteam-',
        sourceKind: 'plugin:autospec-team',
      })
    } catch (error) {
      lastError = `规划子代理启动失败：${error instanceof Error ? error.message : String(error)}`
      continue
    }
    lastRun = run
    if (!run.ok) {
      lastError = `规划子代理没有正常完成（${run.stopReason || 'unknown'}）`
      continue
    }
    const raw = parseModelJson(run.text)
    const built = validateAndBuildPlan(raw, { objective, config })
    if (built.ok && built.rootId) {
      return { ...built, plannerRun: run, attempts: attempt, fallback: false }
    }
    lastError = built.errors.join('；') || '规划 JSON 无效'
  }
  return { ...buildFallbackRoot(objective, config), plannerRun: lastRun, attempts: 2, fallback: true, fallbackReason: lastError }
}
