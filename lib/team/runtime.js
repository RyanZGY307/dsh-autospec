// Recursive team orchestration on top of DSH child agents:
// planner -> shared board -> leaf workers -> parent review/rework -> upward aggregation.
import { randomUUID } from 'node:crypto'
import { loadState, listSpecs, latestActiveSpec, loadSpec, saveSpec, appendAttempt } from '../store.js'
import { DshChildRunner } from '../rsi/runner.js'
import { parseModelJson } from '../prompts.js'
import { teamConfig } from './config.js'
import {
  createBoard,
  readBoard,
  writeBoard,
  boardSummaryLines,
} from './store.js'
import { planTeam } from './planner.js'
import { workerPrompt, reviewerPrompt, aggregatorPrompt } from './prompts.js'
import { loadTaskPackage } from '../rsi/tasks.js'
import { pruneJobs } from '../jobs.js'

function clip(s, n) {
  const t = String(s ?? '').replace(/\r/g, '').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function sessionCwd(agent) {
  try {
    return agent?.session?.header?.cwd || agent?.session?.cwd || ''
  } catch {
    return ''
  }
}

function latestSpecForSession(specs, sessionId) {
  return (specs || []).filter((s) => s?.sessionId === sessionId).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0] || null
}

function specContextText(spec) {
  if (!spec) return ''
  const lines = []
  if (spec.title) lines.push(`标题：${spec.title}`)
  if (spec.anchor) lines.push(`用户目标：${spec.anchor}`)
  if (spec.taskText && spec.taskText !== spec.anchor) lines.push(`补充信息：${clip(spec.taskText, 1200)}`)
  if (spec.interpretation) lines.push(`理解：${spec.interpretation}`)
  if (spec.deliverable) lines.push(`交付目标：${spec.deliverable}`)
  if (spec.criteria?.length) {
    lines.push('当前验收标准：')
    for (const c of spec.criteria) lines.push(`- ${c.id} ${c.text}（验证：${c.check}）`)
  }
  if (spec.assumptions?.length) lines.push(`假设：${spec.assumptions.join('；')}`)
  if (spec.nonGoals?.length) lines.push(`不做什么：${spec.nonGoals.join('；')}`)
  return lines.join('\n')
}

function teamResultMessage(board) {
  const lines = [
    `<autospec-team>`,
    `共享任务板 ${board.id} 的状态：${board.status}`,
  ]
  if (board.status === 'completed') {
    lines.push(`目标：${clip(board.objective, 300)}`)
    lines.push('任务树：')
    lines.push(...boardSummaryLines(board).slice(0, 24))
    lines.push('', '最终汇总结果：', clip(board.result || '（无结果）', 7000))
    lines.push('', '请把上面的最终结果整理后回复用户；不要再启动同一个任务板。')
  } else {
    lines.push(`失败原因：${clip(board.error || '未知错误', 1000)}`)
    lines.push('任务树：')
    lines.push(...boardSummaryLines(board).slice(0, 24))
    lines.push('', '请向用户说明失败情况，保留已经完成的部分。')
  }
  lines.push('</autospec-team>')
  return structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: lines.join('\n') }],
    source: { kind: 'plugin:autospec-team' },
  })
}

export class TeamRuntime {
  constructor({ engine = null, runner = null, shared = null, log = () => {} } = {}) {
    this.engine = engine
    this.runner = runner
    this.shared = shared
    this.log = log
    if (shared) {
      if (!shared.teamJobs) shared.teamJobs = new Map()
      this.jobs = shared.teamJobs
    } else {
      this.jobs = new Map()
    }
  }

  getRunner(cfg, explicit = null) {
    if (explicit) return explicit
    if (this.runner) return this.runner
    if (!this.engine) throw new Error('没有可用的 DSH 运行时，无法启动子代理')
    return new DshChildRunner({ engine: this.engine, config: cfg, log: this.log })
  }

  _ctx({ board, parentAgent, signal, runner, cfg, log }) {
    return {
      board,
      parentAgent,
      signal,
      runner,
      config: cfg || board.config,
      workspace: board.cwd || sessionCwd(parentAgent) || process.cwd(),
      log: log || this.log,
    }
  }

  _specForBoard(board) {
    if (board.specId) {
      const found = loadSpec(board.specId)
      if (found) return found
    }
    const specs = listSpecs()
    if (board.sessionId) {
      return latestActiveSpec(specs, board.sessionId) || latestSpecForSession(specs, board.sessionId)
    }
    return null
  }

  async _agent(ctx, { label, purpose, prompt, timeoutMs }) {
    try {
      return await ctx.runner.run({
        label,
        purpose,
        prompt,
        workspace: ctx.workspace,
        harness: null,
        parentAgent: ctx.parentAgent,
        signal: ctx.signal,
        timeoutMs: timeoutMs || (ctx.config.childTimeoutMinutes || 20) * 60_000,
        sessionPrefix: 'session-asteam-',
        sourceKind: 'plugin:autospec-team',
      })
    } catch (error) {
      return { label, purpose, ok: false, text: '', stopReason: 'error', error: error instanceof Error ? error.message : String(error) }
    }
  }

  _linkSpec(board, spec) {
    if (!spec) return
    try {
      const target = loadSpec(spec.id) || spec
      target.teamBoardId = board.id
      saveSpec(target)
    } catch {
      // linking is best-effort
    }
  }

  _recordSpecResult(board) {
    if (!board.specId) return
    try {
      const spec = loadSpec(board.specId)
      if (!spec) return
      spec.teamBoardId = board.id
      appendAttempt(spec, {
        at: Date.now(),
        kind: 'team-run',
        boardId: board.id,
        status: board.status,
        summary: clip(board.result || board.error || '', 400),
      })
      saveSpec(spec)
    } catch {
      // best-effort linkage
    }
  }

  async planBoard(board, ctx) {
    const spec = this._specForBoard(board)
    const context = specContextText(spec)
    const plan = await planTeam({
      runner: ctx.runner,
      board,
      config: board.config,
      parentAgent: ctx.parentAgent,
      signal: ctx.signal,
      context,
    })
    board.tasks = plan.tasks || {}
    board.order = plan.order || []
    board.rootId = plan.rootId || null
    board.plan = {
      fallback: plan.fallback === true,
      attempts: plan.attempts || 0,
      warnings: plan.errors || [],
      reason: plan.fallbackReason || '',
    }
    if (plan.fallback) {
      board.warnings = [...new Set([...(board.warnings || []), `规划失败，已退化为单任务执行：${plan.fallbackReason || ''}`])]
    }
    writeBoard(board)
    return plan
  }

  async _generateNode(board, task, ctx, { feedback = '', previous = '' } = {}) {
    if (!task) return { ok: false, stage: 'missing', error: '任务不存在' }
    if (task.status === 'completed') return { ok: true, text: task.output || '' }
    task.status = 'running'
    task.startedAt = task.startedAt || Date.now()
    task.attempts = (Number(task.attempts) || 0) + 1
    const attempt = task.attempts
    task.assignee = task.role || (task.children?.length ? '协调者' : '执行者')
    task.attemptLog = Array.isArray(task.attemptLog) ? task.attemptLog : []
    task.attemptLog.push({ at: Date.now(), stage: 'generate', attempt })
    writeBoard(board)

    if (task.children?.length) {
      const childrenOk = await this._runChildren(board, task, ctx)
      if (!childrenOk) {
        task.status = 'failed'
        task.error = task.error || '子任务没有全部通过审查'
        writeBoard(board)
        return { ok: false, stage: 'children', error: task.error }
      }
      const childTasks = task.children.map((id) => board.tasks[id]).filter(Boolean)
      const run = await this._agent(ctx, {
        label: `team-aggregate-${task.id}-a${attempt}`,
        purpose: 'team-aggregate',
        prompt: aggregatorPrompt({ parentTask: task, children: childTasks, feedback, previous: previous || task.output || '' }),
      })
      if (!run.ok || !String(run.text || '').trim()) {
        task.error = run.error || `汇总子代理没有产出（${run.stopReason || 'unknown'}）`
        task.status = 'needs_revision'
        task.attemptLog[task.attemptLog.length - 1].ok = false
        task.attemptLog[task.attemptLog.length - 1].error = task.error
        writeBoard(board)
        return { ok: false, stage: 'aggregate', error: task.error }
      }
      task.output = String(run.text).trim()
      task.error = ''
      task.status = 'review_ready'
      task.attemptLog[task.attemptLog.length - 1].ok = true
      task.attemptLog[task.attemptLog.length - 1].elapsedMs = run.elapsedMs || 0
      task.lastSessionId = run.sessionId || task.lastSessionId || ''
      writeBoard(board)
      return { ok: true, text: task.output }
    }

    const run = await this._agent(ctx, {
      label: `team-worker-${task.id}-a${attempt}`,
      purpose: 'team-worker',
      prompt: workerPrompt({
        boardId: board.id,
        task,
        attempt,
        previous: previous || task.output || '',
        feedback,
        sharedWorkspace: ctx.workspace,
      }),
    })
    if (!run.ok || !String(run.text || '').trim()) {
      task.error = run.error || `工作子代理没有产出（${run.stopReason || 'unknown'}）`
      task.status = 'needs_revision'
      task.attemptLog[task.attemptLog.length - 1].ok = false
      task.attemptLog[task.attemptLog.length - 1].error = task.error
      writeBoard(board)
      return { ok: false, stage: 'worker', error: task.error }
    }
    task.output = String(run.text).trim()
    task.error = ''
    task.status = 'review_ready'
    task.attemptLog[task.attemptLog.length - 1].ok = true
    task.attemptLog[task.attemptLog.length - 1].elapsedMs = run.elapsedMs || 0
    task.lastSessionId = run.sessionId || task.lastSessionId || ''
    writeBoard(board)
    return { ok: true, text: task.output }
  }

  async _reviewChild(board, parentTask, childTask, ctx) {
    let lastError = ''
    for (let attempt = 1; attempt <= 2; attempt++) {
      const run = await this._agent(ctx, {
        label: `team-review-${childTask.id}-r${childTask.attempts || 1}-${attempt}`,
        purpose: 'team-review',
        prompt: reviewerPrompt({
          boardId: board.id,
          parentTask,
          childTask,
          output: childTask.output || '',
          attempt: childTask.attempts || 1,
          workspace: ctx.workspace,
        }),
      })
      if (!run.ok) {
        lastError = run.error || `审查子代理失败（${run.stopReason || 'unknown'}）`
        continue
      }
      const parsed = parseModelJson(run.text)
      const verdict = parsed?.verdict
      if (verdict === 'pass' || verdict === 'needs_revision') {
        return {
          ok: true,
          verdict,
          feedback: String(parsed.feedback || ''),
          summary: String(parsed.summary || ''),
          run,
        }
      }
      lastError = '审查子代理没有返回合法的 verdict JSON'
    }
    return { ok: false, error: lastError }
  }

  async _runChildWithReview(board, parentTask, childTask, ctx) {
    const maxRetries = Math.max(0, Number(board.config.maxReviewRetries) || 0)
    let feedback = ''
    let previous = childTask.output || ''
    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      const gen = await this._generateNode(board, childTask, ctx, { feedback, previous })
      if (!gen.ok) {
        if (gen.stage === 'children') {
          childTask.status = 'failed'
          childTask.error = childTask.error || gen.error || '子任务失败'
          childTask.finishedAt = Date.now()
          writeBoard(board)
          return false
        }
        childTask.status = 'needs_revision'
        feedback = `上一次执行失败：${childTask.error || gen.error || '未知错误'}`
        previous = childTask.output || ''
        if (attempt <= maxRetries) {
          writeBoard(board)
          continue
        }
        childTask.status = 'failed'
        childTask.error = childTask.error || gen.error || '执行失败'
        childTask.finishedAt = Date.now()
        writeBoard(board)
        return false
      }
      childTask.status = 'reviewing'
      writeBoard(board)
      const review = await this._reviewChild(board, parentTask, childTask, ctx)
      if (!review.ok) {
        childTask.status = 'failed'
        childTask.error = `审查失败：${review.error || '未知错误'}`
        childTask.finishedAt = Date.now()
        writeBoard(board)
        return false
      }
      childTask.reviews = Array.isArray(childTask.reviews) ? childTask.reviews : []
      childTask.reviews.push({
        attempt,
        verdict: review.verdict,
        feedback: review.feedback,
        summary: review.summary,
        at: Date.now(),
      })
      if (review.verdict === 'pass') {
        childTask.status = 'completed'
        childTask.error = ''
        childTask.finishedAt = Date.now()
        writeBoard(board)
        return true
      }
      feedback = review.feedback || review.summary || '请按验收标准改进'
      previous = childTask.output || ''
      childTask.status = 'needs_revision'
      writeBoard(board)
      if (attempt > maxRetries) {
        childTask.status = 'failed'
        childTask.error = `审查返工次数用尽（maxReviewRetries=${maxRetries}）：${feedback}`
        childTask.finishedAt = Date.now()
        writeBoard(board)
        return false
      }
    }
    childTask.status = 'failed'
    childTask.error = childTask.error || '审查返工失败'
    writeBoard(board)
    return false
  }

  async _runChildren(board, parentTask, ctx) {
    const ids = (parentTask.children || []).filter((id) => board.tasks[id])
    const pending = new Set(ids.filter((id) => board.tasks[id].status !== 'completed'))
    if (!pending.size) return true
    const running = new Map()
    let failed = false
    const concurrency = Math.max(1, Math.min(6, Number(ctx.config.concurrency) || 2))

    const launch = (child) => {
      const p = this._runChildWithReview(board, parentTask, child, ctx)
        .then((ok) => {
          running.delete(child.id)
          if (!ok) failed = true
          return ok
        })
        .catch((error) => {
          running.delete(child.id)
          failed = true
          child.status = 'failed'
          child.error = error instanceof Error ? error.message : String(error)
          writeBoard(board)
          return false
        })
      running.set(child.id, p)
    }

    while (pending.size || running.size) {
      let launched = false
      if (!failed) {
        for (const id of [...pending]) {
          if (running.size >= concurrency) break
          const child = board.tasks[id]
          if (!child) {
            pending.delete(id)
            continue
          }
          const deps = child.dependsOn || []
          if (deps.some((d) => ['failed', 'blocked'].includes(board.tasks[d]?.status))) {
            child.status = 'blocked'
            child.error = '依赖任务失败'
            child.finishedAt = Date.now()
            pending.delete(id)
            failed = true
            writeBoard(board)
            continue
          }
          if (deps.every((d) => board.tasks[d]?.status === 'completed')) {
            pending.delete(id)
            launch(child)
            launched = true
          }
        }
      }
      if (!running.size) {
        if (!launched && pending.size) {
          for (const id of pending) {
            const child = board.tasks[id]
            if (child) {
              child.status = 'blocked'
              child.error = child.error || '依赖无法满足或依赖成环'
              child.finishedAt = Date.now()
            }
          }
          writeBoard(board)
          return false
        }
        if (!pending.size) break
        continue
      }
      await Promise.race([...running.values()])
    }
    return !failed
  }

  async _runRoot(board, ctx) {
    const root = board.tasks[board.rootId]
    if (!root) return false
    const maxAttempts = Math.max(1, (Number(board.config.maxReviewRetries) || 0) + 1)
    let feedback = ''
    let previous = root.output || ''
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const gen = await this._generateNode(board, root, ctx, { feedback, previous })
      if (gen.ok) {
        root.status = 'completed'
        root.finishedAt = Date.now()
        writeBoard(board)
        return true
      }
      if (gen.stage === 'children') {
        root.status = 'failed'
        root.finishedAt = Date.now()
        writeBoard(board)
        return false
      }
      feedback = `上一次执行失败：${root.error || gen.error || '未知错误'}`
      previous = root.output || ''
    }
    root.status = 'failed'
    root.error = root.error || '根任务执行失败'
    root.finishedAt = Date.now()
    writeBoard(board)
    return false
  }

  async executeBoard(board, ctx) {
    if (!board.rootId || !board.tasks[board.rootId]) {
      board.status = 'failed'
      board.error = '任务树缺少根任务'
      board.finishedAt = Date.now()
      writeBoard(board)
      return board
    }
    board.status = 'running'
    board.startedAt = board.startedAt || Date.now()
    writeBoard(board)
    const ok = await this._runRoot(board, ctx)
    const root = board.tasks[board.rootId]
    if (ok) {
      board.status = 'completed'
      board.result = root.output || ''
      board.error = ''
    } else {
      board.status = 'failed'
      board.error = root.error || board.error || '团队任务失败'
    }
    board.finishedAt = Date.now()
    writeBoard(board)
    this._recordSpecResult(board)
    return board
  }

  async _runFull(board, ctx) {
    try {
      if (!board.rootId) await this.planBoard(board, ctx)
      board.status = 'running'
      board.startedAt = board.startedAt || Date.now()
      writeBoard(board)
      return await this.executeBoard(board, ctx)
    } catch (error) {
      board.status = 'failed'
      board.error = error instanceof Error ? error.message : String(error)
      board.finishedAt = Date.now()
      writeBoard(board)
      this._recordSpecResult(board)
      return board
    }
  }

  _notify(parentAgent, board) {
    if (!parentAgent || typeof parentAgent.followup !== 'function') return
    try {
      parentAgent.followup(teamResultMessage(board))
    } catch {
      // notification is best-effort
    }
  }

  _startBackground(board, ctx) {
    const job = {
      boardId: board.id,
      status: 'running',
      startedAt: Date.now(),
      finishedAt: 0,
      result: '',
      error: '',
      promise: null,
    }
    this.jobs.set(board.id, job)
    pruneJobs(this.jobs)
    const promise = this._runFull(board, ctx)
      .then((finalBoard) => {
        job.status = finalBoard.status === 'completed' ? 'completed' : 'failed'
        job.result = finalBoard.result || ''
        job.error = finalBoard.error || ''
        job.finishedAt = Date.now()
        this._notify(ctx.parentAgent, finalBoard)
        return finalBoard
      })
      .catch((error) => {
        job.status = 'failed'
        job.error = error instanceof Error ? error.message : String(error)
        job.finishedAt = Date.now()
        return board
      })
    job.promise = promise
    return job
  }

  async start({
    objective = '',
    specId = '',
    sessionId = '',
    cwd = '',
    overrides = {},
    parentAgent = null,
    signal = null,
    wait = false,
    planOnly = false,
    runner = null,
    log = null,
  } = {}) {
    const state = loadState()
    const cfg = teamConfig({ ...(state.team?.config || {}), ...(overrides || {}) })
    if (cfg.enabled === false) throw new Error('团队任务功能已关闭')
    const specs = listSpecs()
    const spec = specId
      ? (loadSpec(specId) || specs.find((s) => s.id === specId) || null)
      : (latestActiveSpec(specs, sessionId) || latestSpecForSession(specs, sessionId))
    const text = String(objective || spec?.anchor || spec?.title || '').trim()
    if (!text) throw new Error('需要 objective，或当前会话里已有一个任务契约')
    let workdir = cwd || sessionCwd(parentAgent) || ''
    if (!workdir && spec?.id) {
      try {
        workdir = loadTaskPackage(spec.id)?.cwd || ''
      } catch {
        // task package is optional
      }
    }
    if (!workdir) workdir = process.cwd()
    const board = createBoard({
      objective: text,
      specId: spec?.id || specId || '',
      sessionId,
      cwd: workdir,
      config: cfg,
      planOnly: planOnly === true || cfg.requirePlanApproval === true,
    })
    board.planOnly = planOnly === true || cfg.requirePlanApproval === true
    writeBoard(board)
    this._linkSpec(board, spec)

    const rt = this.getRunner(cfg, runner)
    const ctx = this._ctx({ board, parentAgent, signal, runner: rt, cfg, log })

    if (board.planOnly) {
      await this.planBoard(board, ctx)
      board.status = 'staged'
      writeBoard(board)
      return { boardId: board.id, board, staged: true, awaited: true }
    }
    if (wait) {
      const finalBoard = await this._runFull(board, ctx)
      return { boardId: board.id, board: finalBoard, awaited: true, background: false }
    }
    const job = this._startBackground(board, ctx)
    return { boardId: board.id, board, awaited: false, background: true, job }
  }

  async approve({ boardId, parentAgent = null, signal = null, wait = false, runner = null, log = null } = {}) {
    const board = readBoard(boardId)
    if (!board) throw new Error(`找不到任务板 ${boardId}`)
    if (board.status !== 'staged') throw new Error(`任务板 ${boardId} 当前状态是 ${board.status}，只有 staged 才能确认启动`)
    const state = loadState()
    const cfg = teamConfig({ ...(state.team?.config || {}), ...(board.config || {}) })
    board.config = cfg
    const rt = this.getRunner(cfg, runner)
    const ctx = this._ctx({ board, parentAgent, signal, runner: rt, cfg, log })
    if (wait) {
      const finalBoard = await this._runFull(board, ctx)
      return { boardId: board.id, board: finalBoard, awaited: true, background: false }
    }
    const job = this._startBackground(board, ctx)
    return { boardId: board.id, board, awaited: false, background: true, job }
  }
}

export function boardStatusText(board, { taskId = '', maxResult = 4000, zh = true } = {}) {
  if (!board) return zh ? '找不到任务板。' : 'Team board not found.'
  const lines = zh
    ? [
      `任务板：${board.id}`,
      `状态：${board.status}；目标：${clip(board.objective, 240)}`,
      `配置：maxReviewRetries=${board.config?.maxReviewRetries}，maxDepth=${board.config?.maxDepth}，maxTasksPerRun=${board.config?.maxTasksPerRun}`,
    ]
    : [
      `Board: ${board.id}`,
      `Status: ${board.status}; objective: ${clip(board.objective, 240)}`,
      `Config: maxReviewRetries=${board.config?.maxReviewRetries}, maxDepth=${board.config?.maxDepth}, maxTasksPerRun=${board.config?.maxTasksPerRun}`,
    ]
  if (board.specId) lines.push(zh ? `关联任务：${board.specId}` : `Linked task: ${board.specId}`)
  if (board.plan?.fallback) {
    lines.push(zh
      ? `规划退化原因：${clip(board.plan.reason || '', 300)}`
      : `Planning fallback reason: ${clip(board.plan.reason || '', 300)}`)
  }
  if (taskId) {
    const task = board.tasks?.[taskId] || Object.values(board.tasks || {}).find((t) => t.key === taskId)
    if (!task) return `${lines.join('\n')}\n${zh ? `（找不到子任务 ${taskId}）` : `(subtask ${taskId} not found)`}`
    lines.push('', zh ? `子任务：${task.id}《${task.title}》` : `Subtask: ${task.id} "${task.title}"`)
    lines.push(zh
      ? `状态：${task.status}；角色：${task.role || '执行者'}；尝试：${task.attempts}；父任务：${task.parentId || '无'}`
      : `Status: ${task.status}; role: ${task.role || 'worker'}; attempts: ${task.attempts}; parent: ${task.parentId || 'none'}`)
    if (task.dependsOn?.length) lines.push(zh ? `依赖：${task.dependsOn.join(', ')}` : `Depends on: ${task.dependsOn.join(', ')}`)
    if (task.acceptance?.length) lines.push(zh ? `验收：${task.acceptance.join('；')}` : `Acceptance: ${task.acceptance.join('; ')}`)
    if (task.description) lines.push(zh ? `说明：${clip(task.description, 1000)}` : `Description: ${clip(task.description, 1000)}`)
    if (task.output) lines.push('', zh ? '产出：' : 'Output:', clip(task.output, maxResult))
    if (task.error) lines.push('', zh ? `错误：${clip(task.error, 800)}` : `Error: ${clip(task.error, 800)}`)
    if (task.reviews?.length) {
      lines.push(zh
        ? `审查记录：${task.reviews.map((r) => `${r.attempt}:${r.verdict}`).join('，')}`
        : `Reviews: ${task.reviews.map((r) => `${r.attempt}:${r.verdict}`).join(', ')}`)
    }
    return lines.join('\n')
  }
  lines.push('', zh ? '任务树：' : 'Task tree:')
  lines.push(...boardSummaryLines(board, { zh }))
  if (board.result) lines.push('', zh ? '最终结果：' : 'Final result:', clip(board.result, maxResult))
  if (board.error) lines.push('', zh ? `错误：${clip(board.error, 1000)}` : `Error: ${clip(board.error, 1000)}`)
  return lines.join('\n')
}
