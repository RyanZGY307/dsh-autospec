// Evidence-tree builder for Harness² roles. Rubrics/verdicts never enter proposer context.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeTree } from './surface.js'
import { copyLibraryForContext } from './library.js'
import { listSpecs } from '../store.js'
import { buildProposalMemory } from '../memory/card.js'

function clip(s, n) {
  const t = String(s ?? '')
  return t.length > n ? t.slice(0, n) + `\n… [截断 ${t.length - n} 字符]` : t
}

export function runMarkdown(run) {
  const lines = [
    `# 试跑 ${run.label || ''}`,
    '',
    `- 状态：${run.ok === false ? '失败/未完成' : '完成'}`,
    `- 交付：${run.delivered === false ? '无可用交付' : '有'}`,
    run.error ? `- 错误：${clip(run.error, 500)}` : '',
    run.stopReason ? `- 停止原因：${String(run.stopReason)}` : '',
    '',
    '## 最终回答',
    '',
    String(run.text || '（无）').trim() || '（无）',
    '',
    '## 完整轨迹',
    '',
    String(run.trajectory || '（无轨迹）').trim() || '（无轨迹）',
    '',
    '## 文件改动',
    '',
  ].filter(Boolean)
  for (const file of run.changedFiles || []) {
    lines.push(`### ${file.change || 'modified'} ${file.path}`, '', clip(file.text || '', 3000), '')
  }
  return lines.join('\n') + '\n'
}

export function writeRolloutFiles(contextRoot, run) {
  const rollouts = join(contextRoot, 'context', 'rollouts')
  const deliverables = join(contextRoot, 'context', 'deliverables')
  mkdirSync(rollouts, { recursive: true })
  mkdirSync(deliverables, { recursive: true })
  const name = String(run.label || 'run').replace(/[^A-Za-z0-9_.-]+/g, '-')
  writeFileSync(join(rollouts, `${name}.md`), runMarkdown(run), 'utf8')
  const deliverable = [
    `# 交付物 ${run.label || ''}`,
    '',
    String(run.text || '（无最终回答）').trim() || '（无最终回答）',
    '',
    ...(run.changedFiles || []).flatMap((f) => [`## ${f.change || 'modified'} ${f.path}`, '', clip(f.text || '', 6000), '']),
  ].join('\n')
  writeFileSync(join(deliverables, `${name}.md`), deliverable + '\n', 'utf8')
}

export function copyTaskSource(task, dest) {
  if (!task.sourceDir || !existsSync(task.sourceDir)) return
  rmSync(dest, { recursive: true, force: true })
  cpSync(task.sourceDir, dest, {
    recursive: true,
    filter: (src) => !String(src).split(/[\\/]/).includes('rubric.json'),
  })
}

export function assertNoLeak(root) {
  const bad = []
  const walk = (dir) => {
    let list = []
    try {
      list = readdirSync(dir)
    } catch {
      return
    }
    for (const name of list) {
      const path = join(dir, name)
      if (/rubric|grader|judge[-_.]?verdict|scoring/i.test(name)) bad.push(path)
      try {
        if (statSync(path).isDirectory()) walk(path)
      } catch {
        // ignore
      }
    }
  }
  walk(root)
  if (bad.length) throw new Error(`证据上下文泄漏了评分信息：${bad.join(', ')}`)
}

export function buildProposalContext({
  root,
  prompt,
  task,
  harness,
  runs = [],
  domain = '',
  config = {},
  pool = [],
  decisions = '',
  includeSource = true,
  includeLibrary = true,
}) {
  rmSync(root, { recursive: true, force: true })
  const ctx = join(root, 'context')
  mkdirSync(ctx, { recursive: true })
  writeFileSync(join(root, 'MISSION.md'), String(prompt || ''), 'utf8')
  writeFileSync(join(ctx, 'task.md'), String(task.taskText || '').trim() + '\n', 'utf8')
  if (task.sessionId) {
    const taskMemory = buildProposalMemory({ sessionId: task.sessionId, specs: listSpecs(), taskId: task.taskId || task.specId || '' })
    if (taskMemory) writeFileSync(join(ctx, 'task_memory.md'), taskMemory + '\n', 'utf8')
  }
  writeTree(join(ctx, 'harness'), harness)
  for (const run of runs) writeRolloutFiles(root, run)
  if (decisions) writeFileSync(join(ctx, 'decisions.md'), String(decisions), 'utf8')
  if (includeLibrary) copyLibraryForContext(domain || task.domain || 'general', join(ctx, 'library'), config.libraryEntries || 8)
  if (includeSource) copyTaskSource(task, join(ctx, 'source'))
  for (const item of pool) {
    if (!item?.label || !item?.tree) continue
    const name = String(item.label).replace(/[^A-Za-z0-9_.-]+/g, '-')
    const dir = join(ctx, 'pool', name)
    writeTree(join(dir, 'harness'), item.tree)
    if (item.run) {
      writeFileSync(join(dir, 'rollout.md'), runMarkdown(item.run), 'utf8')
      writeFileSync(join(dir, 'deliverable.md'), [
        `# 交付物 ${item.label}`,
        '',
        String(item.run.text || '（无最终回答）').trim() || '（无最终回答）',
        '',
        ...(item.run.changedFiles || []).flatMap((f) => [`## ${f.change || 'modified'} ${f.path}`, '', clip(f.text || '', 4000), '']),
      ].join('\n') + '\n', 'utf8')
    }
  }
  assertNoLeak(root)
  return root
}

export function buildReflectionContext({ root, prompt, task, baseTree, adoptedTree, candidates, runs = [], decisions = '' }) {
  rmSync(root, { recursive: true, force: true })
  const ctx = join(root, 'context')
  mkdirSync(ctx, { recursive: true })
  writeFileSync(join(root, 'MISSION.md'), String(prompt || ''), 'utf8')
  writeFileSync(join(ctx, 'task.md'), String(task.taskText || '').trim() + '\n', 'utf8')
  if (task.sessionId) {
    const taskMemory = buildProposalMemory({ sessionId: task.sessionId, specs: listSpecs(), taskId: task.taskId || task.specId || '' })
    if (taskMemory) writeFileSync(join(ctx, 'task_memory.md'), taskMemory + '\n', 'utf8')
  }
  writeTree(join(ctx, 'base_harness'), baseTree)
  writeTree(join(ctx, 'adopted_harness'), adoptedTree)
  if (decisions) writeFileSync(join(ctx, 'notes.md'), String(decisions), 'utf8')
  for (const entry of candidates || []) {
    const name = String(entry.label || 'candidate').replace(/[^A-Za-z0-9_.-]+/g, '-')
    const dir = join(ctx, 'candidates', name)
    mkdirSync(dir, { recursive: true })
    if (entry.tree) writeTree(join(dir, 'harness'), entry.tree)
    if (entry.run) {
      writeFileSync(join(dir, 'rollout.md'), runMarkdown(entry.run), 'utf8')
      writeFileSync(join(dir, 'deliverable.md'), [
        `# 交付物 ${entry.label}`,
        '',
        String(entry.run.text || '').trim(),
      ].join('\n') + '\n', 'utf8')
    }
  }
  for (const run of runs) writeRolloutFiles(root, run)
  copyTaskSource(task, join(ctx, 'source'))
  assertNoLeak(root)
  return root
}

export function buildSelectorContext({ root, prompt, task, candidates }) {
  rmSync(root, { recursive: true, force: true })
  const ctx = join(root, 'context')
  mkdirSync(join(ctx, 'candidates'), { recursive: true })
  writeFileSync(join(root, 'MISSION.md'), String(prompt || ''), 'utf8')
  writeFileSync(join(ctx, 'task.md'), String(task.taskText || '').trim() + '\n', 'utf8')
  copyTaskSource(task, join(ctx, 'source'))
  for (const c of candidates) {
    writeFileSync(join(ctx, 'candidates', `${c.id}.md`), [
      `# 候选 ${c.id}`,
      '',
      String(c.run.text || '（无最终回答）').trim() || '（无最终回答）',
      '',
      ...(c.run.changedFiles || []).flatMap((f) => [`## ${f.change || 'modified'} ${f.path}`, '', clip(f.text || '', 4000), '']),
    ].join('\n') + '\n', 'utf8')
  }
  assertNoLeak(root)
  return root
}
