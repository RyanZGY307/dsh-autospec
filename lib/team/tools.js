// Model-callable tools for decomposing a task into a shared task-board tree.
import { TeamRuntime, boardStatusText } from './runtime.js'
import { readBoard, latestBoardForSession } from './store.js'
import { isInternalAgentSession } from '../internal.js'
import { latestActiveSpec, listSpecs, loadSpec } from '../store.js'
import { prefersZh } from '../lang.js'

function textOutput(value) {
  if (typeof value === 'string') return [{ type: 'text', text: value }]
  return [{ type: 'text', text: typeof value?.text === 'string' ? value.text : JSON.stringify(value ?? null) }]
}

function makeTool({ name, description, parameters, run }) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return textOutput(value)
      },
    },
    async execute(args, exec) {
      try {
        return await run(args || {}, exec)
      } catch (error) {
        return { text: `${name} failed: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}

function sessionOf(exec) {
  return exec?.agent?.session?.id ?? exec?.agent?.id ?? exec?.session?.id
}

function specZh(spec, fallback = '') {
  if (spec?.lang === 'zh') return true
  if (spec?.lang === 'en') return false
  if (spec?.anchor) return prefersZh(spec.anchor)
  return prefersZh(fallback)
}

function zhForSession(sessionId, text = '') {
  const spec = latestActiveSpec(listSpecs(), sessionId || '')
  if (spec) return specZh(spec, text)
  return prefersZh(text)
}

function zhForBoard(board, exec, text = '') {
  let spec = board?.specId ? loadSpec(board.specId) : null
  if (!spec) spec = latestActiveSpec(listSpecs(), board?.sessionId || sessionOf(exec) || '')
  if (spec) return specZh(spec, text)
  return prefersZh(`${board?.objective || ''}\n${text}`)
}

function pickOverrides(args) {
  const out = {}
  for (const key of ['maxDepth', 'minSubtasks', 'maxSubtasks', 'maxReviewRetries', 'concurrency', 'maxTasksPerRun']) {
    if (args[key] !== undefined && args[key] !== null) out[key] = args[key]
  }
  return out
}

function jobText(shared, boardId, zh = true) {
  const job = shared?.teamJobs?.get?.(boardId)
  if (!job) return ''
  if (zh) return job.status === 'running' ? '后台状态：运行中。' : `后台状态：${job.status}${job.error ? `；${job.error}` : ''}。`
  return job.status === 'running' ? 'Background: running.' : `Background: ${job.status}${job.error ? `; ${job.error}` : ''}.`
}

export function createTeamToolDefinitions(shared) {
  const start = makeTool({
    name: 'spec_team_start',
    description:
      '自主把当前任务拆成子任务树，建立共享任务板，派给不同子代理执行；父节点自动审查子任务、按 maxReviewRetries 打回返工，结果逐层汇总。默认后台运行，完成后会通知主对话；可用 spec_team_status 看进度。只在任务确实适合拆分时使用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        objective: { type: 'string', description: '要完成的目标；省略时用当前会话最近的任务契约。' },
        specId: { type: 'string', description: '关联的任务契约 id；省略自动取当前任务。' },
        planOnly: { type: 'boolean', description: 'true 时只拆解并建立任务板，不派发；之后用 spec_team_approve 启动。' },
        wait: { type: 'boolean', description: 'true 时等待整个任务树完成并直接返回汇总；默认 false（后台运行）。' },
        maxDepth: { type: 'integer', description: '最大拆解深度（0 表示不限，默认 2）。' },
        minSubtasks: { type: 'integer', description: '非叶子节点最少子任务数（默认 2）。' },
        maxSubtasks: { type: 'integer', description: '非叶子节点最多子任务数（默认 4）。' },
        maxReviewRetries: { type: 'integer', description: '每个子任务审查不通过后最多返工次数（默认 2）。' },
        concurrency: { type: 'integer', description: '同时执行的子任务数（默认 2）。' },
        maxTasksPerRun: { type: 'integer', description: '一次运行最多任务数（默认 12）。' },
      },
    },
    async run(args, exec) {
      if (isInternalAgentSession(sessionOf(exec))) {
        const zh = prefersZh(args.objective || '')
        return { text: zh ? '内部子代理不能启动新的团队任务。' : 'Internal subagents cannot start a new team run.' }
      }
      if (!shared.engine) {
        const zh = prefersZh(args.objective || '')
        return { text: zh ? '当前没有可用的 DSH 引擎，无法启动子代理。' : 'No DSH engine is available; cannot start child agents.' }
      }
      const sessionId = sessionOf(exec) || ''
      const zh = zhForSession(sessionId, args.objective || '')
      const runtime = new TeamRuntime({ engine: shared.engine, shared, log: (m) => shared.teamLog?.(m) })
      const res = await runtime.start({
        objective: args.objective || '',
        specId: args.specId || '',
        sessionId,
        overrides: pickOverrides(args),
        parentAgent: exec.agent || null,
        signal: (args.wait === true || args.planOnly === true) ? (exec.signal || null) : null,
        wait: args.wait === true,
        planOnly: args.planOnly === true,
      })
      if (res.staged) {
        const hint = zh
          ? `\n任务板已暂存。确认后用 spec_team_approve({boardId:"${res.boardId}"}) 开始派发。`
          : `\nBoard staged. Confirm with spec_team_approve({boardId:"${res.boardId}"}) to start dispatching.`
        return { text: boardStatusText(res.board, { maxResult: 3000, zh }) + hint }
      }
      if (res.awaited) {
        return { text: boardStatusText(res.board, { maxResult: 5000, zh }) }
      }
      return {
        text: zh
          ? `已启动任务板 ${res.boardId}（后台运行）。完成后会自动通知主对话；也可用 spec_team_status({boardId:"${res.boardId}"}) 查看进度。`
          : `Team board ${res.boardId} started in the background. The main conversation is notified when it finishes; you can also poll spec_team_status({boardId:"${res.boardId}"}).`,
      }
    },
  })

  const status = makeTool({
    name: 'spec_team_status',
    description: '查看共享任务板：任务树、状态、尝试次数、审查意见、产出摘要。省略 boardId 时查看当前会话最近的团队任务板；传 taskId 可看单个子任务详情。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        boardId: { type: 'string', description: '任务板 id；省略取当前会话最近的任务板。' },
        taskId: { type: 'string', description: '可选：查看某个子任务的详细产出。' },
      },
    },
    async run(args, exec) {
      const boardId = args.boardId || ''
      const board = boardId ? readBoard(boardId) : latestBoardForSession(sessionOf(exec) || '')
      if (!board) {
        const zh = prefersZh(boardId || '')
        return { text: zh ? '找不到任务板。' : 'Team board not found.' }
      }
      const zh = zhForBoard(board, exec)
      const text = boardStatusText(board, { taskId: args.taskId || '', maxResult: 5000, zh })
      const jt = jobText(shared, board.id, zh)
      return { text: jt ? `${text}\n${jt}` : text }
    },
  })

  const approve = makeTool({
    name: 'spec_team_approve',
    description: '确认一个处于 staged（只拆解未派发）的团队任务板，开始派发子代理并推进审查。默认后台运行。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['boardId'],
      properties: {
        boardId: { type: 'string', description: '之前 spec_team_start(planOnly:true) 返回的任务板 id。' },
        wait: { type: 'boolean', description: 'true 时等待完成并直接返回汇总；默认后台。' },
      },
    },
    async run(args, exec) {
      if (isInternalAgentSession(sessionOf(exec))) {
        const zh = prefersZh(args.boardId || '')
        return { text: zh ? '内部子代理不能确认新的团队任务。' : 'Internal subagents cannot approve a new team run.' }
      }
      if (!shared.engine) {
        const zh = prefersZh(args.boardId || '')
        return { text: zh ? '当前没有可用的 DSH 引擎，无法启动子代理。' : 'No DSH engine is available; cannot start child agents.' }
      }
      const board = readBoard(args.boardId || '')
      const zh = zhForBoard(board, exec)
      const runtime = new TeamRuntime({ engine: shared.engine, shared, log: (m) => shared.teamLog?.(m) })
      const res = await runtime.approve({
        boardId: args.boardId || '',
        parentAgent: exec.agent || null,
        signal: args.wait === true ? (exec.signal || null) : null,
        wait: args.wait === true,
      })
      if (res.awaited) return { text: boardStatusText(res.board, { maxResult: 5000, zh }) }
      return {
        text: zh
          ? `任务板 ${args.boardId} 已确认，开始后台运行。完成后会通知主对话。`
          : `Team board ${args.boardId} approved; running in the background. The main conversation is notified when it finishes.`,
      }
    },
  })

  return [start, status, approve]
}
