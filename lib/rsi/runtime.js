// Harness² orchestration on DSH child agents: base rollouts → propose → probe → compose → select → reflect.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { loadState, saveState } from '../store.js'
import {
  baseHarness,
  configOf,
  harnessVersionFor,
  rememberAdopted,
  runDir,
  seedDir,
  storeAdoptedTree,
  ensureRsiDirs,
  pendingRoot,
} from './store.js'
import { seedTree, readTree, writeTree, validateTree, diffTrees } from './surface.js'
import { loadTaskPackage, latestCapturedTask } from './tasks.js'
import { Ledger } from './ledger.js'
import { DshChildRunner } from './runner.js'
import { buildProposalContext } from './context.js'
import { solverPrompt, proposeMission, composeMission } from './prompts.js'
import { selectFinal, reflectAdoption } from './selection.js'
import { addToLibrary, hasExperience } from './library.js'
import { copyWorkspace, materializeHarness, diffWorkspace } from './workspace.js'
import { captureRsiExperience } from '../kb/capture.js'
import { appendLog } from '../store.js'

function safeName(value, fallback = 'item') {
  return String(value ?? fallback).replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || fallback
}

function parseTag(text, tag) {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(String(text || ''))
  return m ? m[1].trim() : ''
}

function decisionsText(stages) {
  return (stages || [])
    .map((s) => `## ${s.label}${s.dim ? ` (${s.dim})` : ''}\n${s.notes || s.error || '(无说明)'}`)
    .join('\n\n')
}

function logLine(dir, message) {
  try {
    appendFileSync(join(dir, 'progress.log'), `[${new Date().toISOString()}] ${message}\n`, 'utf8')
  } catch {
    // ignore
  }
  try {
    appendLog('rsi.log', `[${new Date().toISOString()}] ${message}`)
  } catch {
    // ignore
  }
}

function pendingNotesText() {
  try {
    const dir = pendingRoot()
    if (!existsSync(dir)) return ''
    const files = readdirSync(dir).filter((f) => f.startsWith('light-') && f.endsWith('.json')).sort().slice(-2)
    const lines = []
    for (const f of files) {
      try {
        const obj = JSON.parse(readFileSync(join(dir, f), 'utf8'))
        if (obj?.proposal) lines.push(`- 后台轻量建议（${new Date(obj.at).toLocaleString()}）：${obj.proposal}`)
      } catch {
        // ignore malformed pending item
      }
    }
    return lines.length ? `# 后台轻量反思（仅作参考，未经探测）\n${lines.join('\n')}` : ''
  } catch {
    return ''
  }
}

export class RsiRuntime {
  constructor({ engine = null, runner = null, config = null, log = () => {} } = {}) {
    this.engine = engine
    this.runner = runner
    this.configOverride = config || {}
    this.log = log
  }

  getRunner(cfg, explicit = null) {
    if (explicit) return explicit
    if (this.runner) return this.runner
    if (!this.engine) throw new Error('没有可用的 DSH 运行时，无法运行 Harness²')
    return new DshChildRunner({ engine: this.engine, config: cfg, log: this.log })
  }

  makeRunId(taskId, mode, k) {
    return `${new Date().toISOString().replace(/[:.]/g, '-')}-${safeName(taskId, 'task').slice(0, 20)}-${mode}-k${k}-${randomBytes(2).toString('hex')}`
  }

  async runSolver({ runner, task, tree, label, dir, parentAgent, signal, cfg, log }) {
    const ws = join(dir, 'workspaces', safeName(label))
    copyWorkspace(task.sourceDir, ws)
    const resourcesDir = materializeHarness(ws, tree)
    let res
    try {
      res = await runner.run({
        label,
        purpose: 'solver',
        prompt: solverPrompt(task.taskText),
        workspace: ws,
        harness: tree,
        parentAgent,
        signal,
        timeoutMs: (cfg.childTimeoutMinutes || 20) * 60_000,
        resourcesDir,
      })
    } catch (error) {
      res = {
        label,
        ok: false,
        text: '',
        trajectory: '',
        stopReason: 'error',
        error: error instanceof Error ? error.message : String(error),
      }
    }
    const diff = diffWorkspace(task.sourceDir, ws)
    const text = String(res.text || '')
    const delivered = Boolean(res.ok && (text.trim().length > 0 || diff.files.length > 0))
    const run = {
      ...res,
      label,
      changedFiles: diff.files,
      deleted: diff.deleted,
      delivered,
    }
    log(`rollout ${label}: ${run.ok ? 'ok' : 'failed'} delivered=${delivered} changes=${diff.files.length}`)
    return run
  }

  async runProposal({
    runner, task, currentTree, evidenceRuns, historyPool, decisions, dim, label, k, round, dir, parentAgent, signal, cfg, log,
  }) {
    let lastErrors = ''
    let lastRun = null
    for (let attempt = 1; attempt <= 2; attempt++) {
      const root = join(dir, 'contexts', `${safeName(label)}-a${attempt}`)
      const prompt = proposeMission({ dim, k, index: round || 1, round })
      const fullPrompt = lastErrors ? `${prompt}\n\n上一次提案无效，原因：${lastErrors}\n请重新编辑 context/harness，确保文件在允许范围内且通过校验。` : prompt
      try {
        buildProposalContext({
          root,
          prompt: fullPrompt,
          task,
          harness: currentTree,
          runs: evidenceRuns || [],
          domain: task.domain,
          config: cfg,
          pool: historyPool || [],
          decisions: decisions || '',
        })
        let res
        try {
          res = await runner.run({
            label: `${label}-a${attempt}`,
            purpose: `propose-${dim}`,
            prompt: fullPrompt,
            workspace: root,
            harness: null,
            parentAgent,
            signal,
            timeoutMs: (cfg.childTimeoutMinutes || 20) * 60_000,
          })
        } catch (error) {
          lastErrors = `agent 调用失败：${error instanceof Error ? error.message : error}`
          log(`proposal ${label} attempt ${attempt}: ${lastErrors}`)
          continue
        }
        lastRun = res
        const { tree, rejected } = readTree(join(root, 'context', 'harness'))
        const valid = validateTree(tree, { maxAlwaysOnChars: cfg.maxAlwaysOnChars, checkScripts: Boolean(cfg.enableScripts) })
        const errors = [
          ...rejected.map((rel) => `不在允许范围内的文件：${rel}`),
          ...valid.errors,
        ]
        if (errors.length === 0) {
          const diff = diffTrees(currentTree, tree)
          log(`proposal ${label} attempt ${attempt}: ${diff.isEmpty ? 'KEEP_BASE' : `${diff.count} files changed`}`)
          return {
            label,
            dim,
            tree,
            notes: parseTag(res.text, 'notes') || String(res.text || '').slice(0, 500),
            run: res,
            attempts: attempt,
            fellBack: diff.isEmpty,
            error: '',
            diff,
          }
        }
        lastErrors = errors.join('；')
        log(`proposal ${label} attempt ${attempt}: invalid (${lastErrors.slice(0, 200)})`)
      } catch (error) {
        lastErrors = error instanceof Error ? error.message : String(error)
        log(`proposal ${label} attempt ${attempt}: context error: ${lastErrors}`)
        break
      }
    }
    log(`proposal ${label}: KEEP_BASE after fallback`)
    return {
      label,
      dim,
      tree: currentTree,
      notes: `无效提案，保留当前 harness：${lastErrors}`,
      run: lastRun,
      attempts: 2,
      fellBack: true,
      error: lastErrors,
      diff: diffTrees(currentTree, currentTree),
    }
  }

  async runCompose({
    runner, task, currentTree, evidenceRuns, pool, decisions, label, k, mode, dir, parentAgent, signal, cfg, log,
  }) {
    const root = join(dir, 'contexts', `${safeName(label)}-compose`)
    const prompt = composeMission({ mode, k })
    try {
      buildProposalContext({
        root,
        prompt,
        task,
        harness: currentTree,
        runs: evidenceRuns || [],
        domain: task.domain,
        config: cfg,
        pool: pool || [],
        decisions: decisions || '',
      })
      let res
      try {
        res = await runner.run({
          label,
          purpose: 'compose',
          prompt,
          workspace: root,
          harness: null,
          parentAgent,
          signal,
          timeoutMs: (cfg.childTimeoutMinutes || 20) * 60_000,
        })
      } catch (error) {
        throw error
      }
      const { tree, rejected } = readTree(join(root, 'context', 'harness'))
      const valid = validateTree(tree, { maxAlwaysOnChars: cfg.maxAlwaysOnChars, checkScripts: Boolean(cfg.enableScripts) })
      const errors = [...rejected.map((rel) => `不允许的文件：${rel}`), ...valid.errors]
      if (errors.length) {
        log(`compose ${label}: invalid (${errors.join('; ').slice(0, 200)})`)
        return {
          label,
          tree: currentTree,
          notes: `组合无效，保留当前 harness：${errors.join('；')}`,
          run: res,
          fellBack: true,
          error: errors.join('；'),
        }
      }
      const diff = diffTrees(currentTree, tree)
      log(`compose ${label}: ${diff.isEmpty ? 'KEEP_BASE' : `${diff.count} files changed`}`)
      return {
        label,
        tree,
        notes: parseTag(res.text, 'notes') || String(res.text || '').slice(0, 500),
        run: res,
        fellBack: diff.isEmpty,
        error: '',
      }
    } catch (error) {
      return {
        label,
        tree: currentTree,
        notes: `组合失败，保留当前 harness：${error instanceof Error ? error.message : error}`,
        run: null,
        fellBack: true,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async refineTask({ taskId, mode = '', k = null, parentAgent = null, signal = null, runner = null, log = null } = {}) {
    ensureRsiDirs()
    const state = loadState()
    const cfg = configOf(state)
    const chosenMode = mode === 'parallel' ? 'parallel' : (mode === 'sequential' ? 'sequential' : cfg.mode)
    const budget = Math.max(1, Math.min(Number(cfg.maxK) || 3, Number(k ?? cfg.k) || 1))
    const task = taskId ? loadTaskPackage(taskId) : latestCapturedTask()
    if (!task) throw new Error('找不到可用的 DSH 本地任务包')
    if (!task.sourceAvailable) throw new Error(`任务包 ${task.taskId} 没有可用的工作区快照`)
    const domain = task.domain || 'general'
    const baseTree = baseHarness(state, domain)
    const runId = this.makeRunId(task.taskId, chosenMode, budget)
    const dir = runDir(runId)
    mkdirSync(dir, { recursive: true })
    const logger = log || this.log
    const rt = this.getRunner(cfg, runner)
    const ledger = new Ledger({ mode: chosenMode === 'parallel' ? 'agg' : 'seq', taskId: task.taskId, k: budget })
    const recordLog = (msg) => {
      logLine(dir, msg)
      try {
        logger(`[rsi ${runId}] ${msg}`)
      } catch {
        // ignore
      }
    }
    const allStages = []
    const lightNotes = pendingNotesText()
    let baseRuns = []
    try {
      for (let i = 1; i <= budget; i++) {
        const label = `base${i}`
        const run = await this.runSolver({ runner: rt, task, tree: baseTree, label, dir, parentAgent, signal, cfg, log: recordLog })
        ledger.rollout(label)
        baseRuns.push(run)
      }
      if (!baseRuns.some((r) => r.ok && r.delivered)) throw new Error('基础试跑全部失败，无法进行 Harness² 改进')
      const finals = []
      if (chosenMode === 'parallel') {
        for (let i = 1; i <= budget; i++) {
          for (const dim of ['INV', 'DOM']) {
            const label = `${dim.toLowerCase()}${i}`
            const stage = await this.runProposal({
              runner: rt, task, currentTree: baseTree, evidenceRuns: baseRuns, historyPool: [], decisions: lightNotes,
              dim, label, k: budget, round: i, dir, parentAgent, signal, cfg, log: recordLog,
            })
            ledger.session(label)
            allStages.push(stage)
          }
        }
        for (const stage of allStages) {
          const run = await this.runSolver({ runner: rt, task, tree: stage.tree, label: stage.label, dir, parentAgent, signal, cfg, log: recordLog })
          ledger.rollout(stage.label)
          stage.run = run
        }
        for (let i = 1; i <= budget; i++) {
          const label = `agg${i}`
          const stage = await this.runCompose({
            runner: rt, task, currentTree: baseTree, evidenceRuns: baseRuns, pool: allStages, decisions: [lightNotes, decisionsText(allStages)].filter(Boolean).join('\n\n'),
            label, k: budget, mode: chosenMode, dir, parentAgent, signal, cfg, log: recordLog,
          })
          ledger.session(label)
          allStages.push(stage)
          const run = await this.runSolver({ runner: rt, task, tree: stage.tree, label, dir, parentAgent, signal, cfg, log: recordLog })
          ledger.rollout(label)
          stage.run = run
          finals.push({ ...stage, mode: chosenMode })
        }
      } else {
        let currentTree = baseTree
        const history = []
        for (let t = 1; t <= budget; t++) {
          const evidenceRuns = [...baseRuns, ...history.map((h) => h.run).filter(Boolean)]
          const roundProposals = []
          for (const dim of ['INV', 'DOM']) {
            const label = `${dim.toLowerCase()}${t}`
            const stage = await this.runProposal({
              runner: rt, task, currentTree, evidenceRuns, historyPool: history, decisions: [lightNotes, decisionsText(allStages)].filter(Boolean).join('\n\n'),
              dim, label, k: budget, round: t, dir, parentAgent, signal, cfg, log: recordLog,
            })
            ledger.session(label)
            allStages.push(stage)
            roundProposals.push(stage)
          }
          for (const stage of roundProposals) {
            const run = await this.runSolver({ runner: rt, task, tree: stage.tree, label: stage.label, dir, parentAgent, signal, cfg, log: recordLog })
            ledger.rollout(stage.label)
            stage.run = run
            history.push(stage)
          }
          const label = `c${t}`
          const composed = await this.runCompose({
            runner: rt, task, currentTree, evidenceRuns: [...baseRuns, ...history.map((h) => h.run).filter(Boolean)],
            pool: [...history], decisions: [lightNotes, decisionsText(allStages)].filter(Boolean).join('\n\n'), label, k: budget, mode: chosenMode,
            dir, parentAgent, signal, cfg, log: recordLog,
          })
          ledger.session(label)
          allStages.push(composed)
          const run = await this.runSolver({ runner: rt, task, tree: composed.tree, label, dir, parentAgent, signal, cfg, log: recordLog })
          ledger.rollout(label)
          composed.run = run
          currentTree = composed.tree
          history.push(composed)
          finals.push({ ...composed, mode: chosenMode })
        }
      }
      ledger.assertIdentity()
      const selection = await selectFinal({ runner: rt, task, finals, parentAgent, signal, runDir: dir, config: cfg, log: recordLog })
      const chosen = selection.chosen
      const adoptedTree = chosen.tree
      const noOp = diffTrees(baseTree, adoptedTree).isEmpty
      recordLog(`selected ${chosen.label}${selection.fallback ? ' (fallback)' : ''}; noOp=${noOp}`)
      const reflection = await reflectAdoption({
        runner: rt,
        task,
        selection,
        finals,
        candidates: allStages.filter((s) => s.run),
        baseTree,
        adoptedTree,
        decisions: decisionsText(allStages),
        parentAgent,
        signal,
        runDir: dir,
        config: cfg,
      })
      try {
        writeTree(join(dir, 'harness', 'adopted'), adoptedTree)
        writeFileSync(join(dir, 'selected.json'), JSON.stringify({
          label: chosen.label,
          why: selection.why,
          text: chosen.run?.text || '',
          changedFiles: chosen.run?.changedFiles || [],
          deleted: chosen.run?.deleted || [],
          selectedAt: new Date().toISOString(),
        }, null, 2) + '\n', 'utf8')
      } catch {
        // selected result file is for judge/report; never blocks adoption
      }
      const fresh = loadState()
      const version = (Number(fresh.rsi?.version) || 1) + 1
      storeAdoptedTree(domain, adoptedTree)
      rememberAdopted(fresh, domain, { version, runId })
      fresh.rsi.lastRunId = runId
      fresh.rsi.stats = fresh.rsi.stats || { runs: 0, adopted: 0, failedRuns: 0 }
      fresh.rsi.stats.runs = (fresh.rsi.stats.runs || 0) + 1
      saveState(fresh)
      if (hasExperience(reflection.experience)) {
        try {
          addToLibrary({ domain, taskId: task.taskId, tree: adoptedTree, why: selection.why, label: chosen.label, runId, experience: reflection.experience })
        } catch (error) {
          recordLog(`library add failed: ${error instanceof Error ? error.message : error}`)
        }
        try {
          captureRsiExperience({
            domain,
            taskId: task.taskId,
            runId,
            experience: { ...reflection.experience, edits: reflection.experience.edits || '' },
          })
        } catch (error) {
          recordLog(`kb capture failed: ${error instanceof Error ? error.message : error}`)
        }
      }
      const summary = {
        runId,
        taskId: task.taskId,
        domain,
        mode: chosenMode,
        k: budget,
        status: 'completed',
        selected: chosen.label,
        selection: {
          idMap: selection.idMap,
          why: selection.why,
          fallback: Boolean(selection.fallback),
          trivial: Boolean(selection.trivial),
        },
        chosenIsBase: noOp,
        ledger: ledger.toJSON(),
        stages: allStages.map((s) => ({
          label: s.label,
          dim: s.dim || '',
          fellBack: Boolean(s.fellBack),
          error: s.error || '',
          notes: s.notes || '',
          delivered: s.run?.delivered ?? null,
          ok: s.run?.ok ?? null,
        })),
        finals: finals.map((f) => ({ label: f.label, delivered: f.run?.delivered ?? null, ok: f.run?.ok ?? null })),
        experience: reflection.experience || null,
        reflectionError: reflection.reason || '',
        adoptedVersion: version,
        runDir: dir,
      }
      writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ runId, taskId: task.taskId, domain, mode: chosenMode, k: budget, status: 'completed', startedAt: Date.now() }, null, 2) + '\n', 'utf8')
      return summary
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      recordLog(`failed: ${message}`)
      try {
        const fresh = loadState()
        fresh.rsi.stats = fresh.rsi.stats || { runs: 0, adopted: 0, failedRuns: 0 }
        fresh.rsi.stats.failedRuns = (fresh.rsi.stats.failedRuns || 0) + 1
        saveState(fresh)
      } catch {
        // ignore
      }
      const summary = {
        runId,
        taskId: task.taskId,
        domain,
        mode: chosenMode,
        k: budget,
        status: 'failed',
        error: message,
        ledger: ledger.toJSON(),
        runDir: dir,
      }
      try {
        writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
      } catch {
        // ignore
      }
      return summary
    }
  }
}
