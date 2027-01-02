// Model-visible tools for starting/inspecting Harness² RSI runs. No UI buttons.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { loadState, saveState } from '../store.js'
import { RsiRuntime } from './runtime.js'
import { listTaskPackages, latestCapturedTask, loadTaskPackage } from './tasks.js'
import { harnessDir, libraryDomainDir, runDir, ensureRsiDirs, rsiRoot } from './store.js'
import { listLibraryEntries, librarySummary } from './library.js'
import { harnessVersionFor } from './store.js'
import { generateJson } from '../llm.js'
import { parseModelJson } from '../prompts.js'
import { judgeMission } from './prompts.js'
import { isInternalAgentSession } from '../internal.js'
import { pruneJobs } from '../jobs.js'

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

function isInternalSession(exec) {
  const sid = exec?.agent?.session?.id
  return isInternalAgentSession(sid)
}

function summaryText(sum) {
  if (!sum) return '（无结果）'
  if (sum.status === 'failed') return `RSI 运行失败：${sum.error || '未知错误'}`
  return [
    `RSI 运行完成：${sum.runId}`,
    `- 任务：${sum.taskId}；领域：${sum.domain}；模式：${sum.mode}；k=${sum.k}`,
    `- 选中：${sum.selected}${sum.chosenIsBase ? '（与 base 相同，无改动）' : ''}`,
    `- 账本：试跑 ${sum.ledger?.R} / 会话 ${sum.ledger?.P}；回退阶段：${(sum.stages || []).filter((s) => s.fellBack).length}`,
    sum.experience?.lesson ? `- 教训：${sum.experience.lesson}` : `- 未产出有效教训${sum.reflectionError ? '：' + sum.reflectionError : ''}`,
    `- 运行目录：${sum.runDir || ''}`,
  ].join('\n')
}

export function createRsiToolDefinitions(shared) {
  if (!shared.rsiJobs) shared.rsiJobs = new Map()

  const refine = makeTool({
    name: 'spec_rsi_refine',
    description:
      '对 DSH 本地任务包运行完整的 Harness² 改进流程（基础试跑、INV/DOM 提案、候选探测、组合、盲选、反思、采纳）。会启动多个真实子代理，消耗较多模型调用；只在确实需要时使用。默认后台运行，可用 spec_rsi_status 查看进度。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskIds: { type: 'array', items: { type: 'string' }, description: '要使用的本地任务包 id；省略则取最近一个可用的任务包。' },
        taskId: { type: 'string', description: '单个任务包 id；与 taskIds 二选一。' },
        k: { type: 'number', description: '递归预算 1–3；默认 1。' },
        mode: { type: 'string', enum: ['sequential', 'parallel'], description: '串行更深，或并行更宽。' },
        domain: { type: 'string', description: '领域；省略时用任务包自己的领域。' },
        wait: { type: 'boolean', description: 'true 时等待完成并返回结果；默认 false（后台运行）。' },
      },
    },
    async run(args, exec) {
      if (isInternalSession(exec)) return { text: '内部 Harness² 子代理不能再次启动 RSI 改进。' }
      if (!shared.engine) return { text: '当前没有可用的 DSH 引擎，无法运行 Harness²。' }
      const existing = [...shared.rsiJobs.values()].find((j) => j.status === 'running')
      if (existing) return { text: `已有一个 Harness² 运行正在进行（${existing.jobId}），请稍后再看 spec_rsi_status。` }
      const ids = []
      if (Array.isArray(args.taskIds)) ids.push(...args.taskIds.filter((x) => typeof x === 'string' && x.trim()))
      if (typeof args.taskId === 'string' && args.taskId.trim()) ids.push(args.taskId.trim())
      if (ids.length === 0) {
        const latest = latestCapturedTask({ domain: args.domain || '' })
        if (latest) ids.push(latest.taskId)
      }
      if (ids.length === 0) return { text: '没有可用的 DSH 本地任务包。先正常完成一个带工作区快照的任务。' }
      const jobId = `rsi-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`
      const job = { jobId, status: 'running', taskIds: ids, startedAt: Date.now(), summaries: [], error: '' }
      shared.rsiJobs.set(jobId, job)
      pruneJobs(shared.rsiJobs)
      const runtime = new RsiRuntime({ engine: shared.engine, log: (m) => shared.rsiLog?.(m) })
      const runAll = async () => {
        try {
          for (const taskId of ids) {
            const task = loadTaskPackage(taskId)
            if (!task) {
              job.summaries.push({ taskId, status: 'failed', error: '任务包不存在' })
              continue
            }
            const sum = await runtime.refineTask({
              taskId,
              k: args.k,
              mode: args.mode,
              parentAgent: exec.agent,
            })
            job.summaries.push(sum)
            job.lastSummary = sum
          }
          job.status = 'completed'
        } catch (error) {
          job.status = 'failed'
          job.error = error instanceof Error ? error.message : String(error)
        } finally {
          job.finishedAt = Date.now()
        }
      }
      const promise = runAll()
      job.promise = promise
      if (args.wait) {
        await promise
        return { text: job.summaries.map(summaryText).join('\n\n') || `RSI 失败：${job.error}` }
      }
      return {
        text: `已启动 Harness² 运行 ${jobId}（${ids.join(', ')}）。它将在后台运行，可用 spec_rsi_status 查看结果。`,
      }
    },
  })

  const status = makeTool({
    name: 'spec_rsi_status',
    description: '查看 Harness² RSI 状态：当前各领域采纳 harness 版本、经验库、最近运行、可用任务包和后台运行。',
    parameters: { type: 'object', additionalProperties: true, properties: {} },
    async run() {
      const state = loadState()
      const lines = []
      lines.push(`RSI 状态：version=${state.rsi?.version || 1}；最近运行=${state.rsi?.lastRunId || '无'}`)
      const adopted = state.rsi?.adopted || {}
      const domains = Object.keys(adopted)
      if (domains.length) {
        for (const d of domains) {
          const meta = adopted[d]
          lines.push(`- 领域 ${d}：采纳 v${meta.version}，运行 ${meta.runId || '无'}，时间 ${meta.at ? new Date(meta.at).toLocaleString() : '未知'}`)
          const lib = librarySummary(d, 3)
          if (lib.length) lines.push(`  最近教训：${lib.map((x) => x.cue || x.lesson).filter(Boolean).join('；')}`)
        }
      } else {
        lines.push('- 还没有采纳任何 harness。')
      }
      const tasks = listTaskPackages({ limit: 5 })
      if (tasks.length) {
        lines.push('', '可用任务包（最近）：')
        for (const t of tasks) lines.push(`- ${t.taskId}《${t.title}》来源快照=${t.sourceAvailable ? '有' : '无'} 领域=${t.domain}`)
      }
      const running = [...(shared.rsiJobs?.values() || [])].filter((j) => j.status === 'running')
      if (running.length) {
        lines.push('', `后台运行：${running.map((j) => `${j.jobId}（${j.taskIds.join(',')}）`).join('；')}`)
      } else if (shared.rsiJobs?.size) {
        const last = [...shared.rsiJobs.values()].slice(-1)[0]
        lines.push('', `最近后台运行：${last.jobId} 状态=${last.status}`)
        if (last.lastSummary) lines.push(summaryText(last.lastSummary))
        if (last.error) lines.push(`错误：${last.error}`)
      }
      return { text: lines.join('\n') }
    },
  })

  const reset = makeTool({
    name: 'spec_rsi_reset',
    description: '归档当前采纳的 Harness² harness 并恢复 seed。必须传 confirm: true。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        domain: { type: 'string', description: '要重置的领域；省略则重置全部领域。' },
        confirm: { type: 'boolean', description: '必须为 true 才会执行。' },
      },
      required: ['confirm'],
    },
    async run(args) {
      if (args.confirm !== true) return { text: '需要 confirm: true 才能重置。' }
      ensureRsiDirs()
      const state = loadState()
      const domains = args.domain ? [args.domain] : Object.keys(state.rsi?.adopted || {})
      if (!domains.length) return { text: '当前没有已采纳的 harness。' }
      for (const d of domains) {
        const dir = harnessDir(d)
        if (existsSync(dir)) {
          const archive = join(runsRootForArchive(), `archive-${d}-${Date.now()}`)
          mkdirSync(archive, { recursive: true })
          try {
            renameSync(dir, join(archive, 'harness'))
          } catch {
            rmSync(dir, { recursive: true, force: true })
          }
        }
        if (state.rsi?.adopted) delete state.rsi.adopted[d]
      }
      saveState(state)
      return { text: `已归档并重置领域：${domains.join('、')}；后续任务使用 seed harness。` }
    },
  })

  const judge = makeTool({
    name: 'spec_rsi_judge',
    description:
      '用任务包里隐藏的验收标准（rubric），对最近一次或指定 Harness² 运行的最终交付物做独立判分。只读查看，不修改 harness。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: '要判分的运行 id；省略时使用最近一次运行。' },
      },
    },
    async run(args, exec) {
      if (!shared.engine?.llm) return { text: '当前没有可用的模型服务，无法判分。' }
      let state = loadState()
      const runId = args.runId || state.rsi?.lastRunId
      if (!runId) return { text: '还没有可判分的 Harness² 运行。' }
      const dir = runDir(runId)
      if (!existsSync(join(dir, 'summary.json')) || !existsSync(join(dir, 'selected.json'))) {
        return { text: `找不到运行 ${runId} 的交付物记录。` }
      }
      const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'))
      const task = loadTaskPackage(summary.taskId)
      const criteria = task?.rubric?.criteria || []
      if (!criteria.length) return { text: '该任务包没有验收标准（rubric），无法判分。' }
      const selected = JSON.parse(readFileSync(join(dir, 'selected.json'), 'utf8'))
      const criteriaText = criteria.map((c) => `- ${c.id}. ${c.text}${c.check ? `（检查：${c.check}）` : ''}`).join('\n')
      const deliverable = [
        String(selected.text || '（无最终回答）').slice(0, 12000),
        ...(selected.changedFiles || []).slice(0, 20).map((f) => `## ${f.change || 'modified'} ${f.path}\n${String(f.text || '').slice(0, 3000)}`),
      ].join('\n\n')
      const user = [
        '验收标准：',
        criteriaText,
        '',
        '交付物：',
        deliverable,
      ].join('\n')
      let raw
      try {
        raw = await generateJson({
          llm: shared.engine.llm,
          agents: shared.engine.agents,
          sessionId: exec?.agent?.session?.id,
          system: judgeMission({ k: summary.k || 1, mode: summary.mode || 'sequential' }),
          user,
          signal: exec?.signal,
          maxTokens: 700,
          timeoutMs: 60_000,
        })
      } catch (error) {
        if (state.rsi?.lastRoute?.provider && state.rsi?.lastRoute?.model) {
          try {
            raw = await generateJson({
              llm: shared.engine.llm,
              agents: shared.engine.agents,
              route: state.rsi.lastRoute,
              system: judgeMission({ k: summary.k || 1, mode: summary.mode || 'sequential' }),
              user,
              signal: exec?.signal,
              maxTokens: 700,
              timeoutMs: 60_000,
            })
          } catch (error2) {
            return { text: `判分调用失败：${error2 instanceof Error ? error2.message : String(error2)}` }
          }
        } else {
          return { text: `判分调用失败：${error instanceof Error ? error.message : String(error)}` }
        }
      }
      const parsed = parseModelJson(raw)
      if (!parsed || !Array.isArray(parsed.criteria)) {
        return { text: '判分模型没有返回有效的 JSON 验收结果。' }
      }
      const judged = { runId, judgedAt: new Date().toISOString(), result: parsed }
      writeFileSync(join(dir, 'judged.json'), JSON.stringify(judged, null, 2) + '\n', 'utf8')
      const allPass = parsed.criteria.length > 0 && parsed.criteria.every((c) => c.status === 'pass')
      const lines = [
        `判分完成：${runId}；${allPass ? '全部通过' : '有未通过项'}`,
        ...parsed.criteria.map((c) => `- ${c.id}: ${c.status}${c.note ? ` — ${c.note}` : ''}`),
        parsed.summary ? `总结：${parsed.summary}` : '',
      ].filter(Boolean)
      return { text: lines.join('\n') }
    },
  })

  const report = makeTool({
    name: 'spec_rsi_report',
    description: '生成最近一次或指定 Harness² 运行的文字报告（不要按钮）。会写入运行目录的 report.md。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: { type: 'string', description: '要报告的运行 id；省略时使用最近一次运行。' },
      },
    },
    async run(args) {
      const state = loadState()
      const runId = args.runId || state.rsi?.lastRunId
      if (!runId) return { text: '还没有 Harness² 运行记录。' }
      const dir = runDir(runId)
      if (!existsSync(join(dir, 'summary.json'))) return { text: `找不到运行 ${runId} 的记录。` }
      const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'))
      let judged = null
      try {
        judged = JSON.parse(readFileSync(join(dir, 'judged.json'), 'utf8'))
      } catch {
        // judge is optional
      }
      const lines = [
        `# Harness² 运行报告：${summary.runId}`,
        '',
        `- 任务：${summary.taskId}`,
        `- 领域：${summary.domain}`,
        `- 模式：${summary.mode}；k=${summary.k}`,
        `- 状态：${summary.status}`,
        `- 选中候选：${summary.selected}${summary.chosenIsBase ? '（无改动，保留 base）' : ''}`,
        `- 账本：试跑 ${summary.ledger?.R} 次，会话 ${summary.ledger?.P} 次`,
        `- 运行目录：${summary.runDir}`,
        '',
        '## 选择理由',
        summary.selection?.why || '（无）',
        '',
        '## 经验',
        summary.experience?.lesson ? `${summary.experience.cue || ''} → ${summary.experience.lesson}` : (summary.reflectionError || '（未产出有效经验）'),
      ]
      if (judged) {
        lines.push('', '## 独立判分')
        for (const c of judged.result?.criteria || []) lines.push(`- ${c.id}: ${c.status}${c.note ? ` — ${c.note}` : ''}`)
        if (judged.result?.summary) lines.push(judged.result.summary)
      }
      const text = lines.join('\n')
      try {
        writeFileSync(join(dir, 'report.md'), text + '\n', 'utf8')
      } catch {
        // ignore
      }
      return { text }
    },
  })

  return [refine, status, reset, judge, report]
}

function runsRootForArchive() {
  return join(rsiRoot(), 'archive')
}
