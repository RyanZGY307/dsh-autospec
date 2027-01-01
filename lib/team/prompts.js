// Prompts for the task-tree planner, worker, reviewer and aggregator roles.
export function plannerPrompt({ objective, context = '', config = {}, workspace = '' }) {
  return [
    '你是任务树规划者。请把下面的目标拆成可执行的子任务树；只输出一个 JSON 对象，不要解释，不要调用工具。',
    '',
    `目标：${objective}`,
    context ? `\n补充上下文：\n${context}` : '',
    `\n工作区：${workspace || '当前共享工作区'}`,
    '',
    '规则：',
    `- 如果任务已经足够小、可以一个子代理完成，返回 children: []。`,
    `- 否则拆成 ${config.minSubtasks || 2}–${config.maxSubtasks || 4} 个同级子任务，必要时递归拆分。`,
    `- 最大深度：${config.maxDepth === 0 ? '不限（受总任务数限制）' : config.maxDepth}；整棵树最多 ${config.maxTasksPerRun || 12} 个节点（含根）。`,
    '- 每个节点必须有清晰的 title、description、可检查的 acceptance（1–3 条），并给出 role 名称。',
    '- 平级子任务可以用 dependsOn 声明依赖（写对方同级子任务的 key）；不要跨父节点依赖，不要形成环。',
    '- 子任务尽量写不同的文件和目录；在 writeScope 里列出预计写入的相对路径（只作约束提示）。',
    '- 子任务应该边界清楚、能独立验收；不要让两个子任务做同一件事。',
    '',
    'JSON 形状：',
    '{"title":"根任务标题","description":"根任务说明","acceptance":["验收1"],"role":"协调者","writeScope":[],"children":[{"key":"a","title":"子任务","description":"...","acceptance":["验收1"],"role":"实现者","writeScope":["src/a.js"],"dependsOn":[],"children":[]}]}',
  ].filter(Boolean).join('\n')
}

export function workerPrompt({ boardId, task, attempt = 1, previous = null, feedback = '', sharedWorkspace = '' }) {
  const lines = [
    `你是协作子代理，角色：${task.role || '执行者'}。请完成共享任务板上的一个子任务。`,
    `任务板：${boardId}；任务 id：${task.id}；标题：《${task.title}》`,
    task.description ? `\n任务说明：\n${task.description}` : '',
    task.acceptance?.length ? `\n验收标准：\n${task.acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n')}` : '',
    task.writeScope?.length ? `\n预计写入范围（请尽量只改这些路径）：\n${task.writeScope.map((x) => `- ${x}`).join('\n')}` : '',
    sharedWorkspace ? `\n共享工作区：${sharedWorkspace}（所有成员共享，请避免破坏其他任务的文件）。` : '',
    '',
    '可以使用你的工具（读写文件、命令等）；不要调用 spec_team_start 创建新的团队任务，不要修改任务板状态（调度器会自动记录）。',
    '如果需要看其他任务，调用 spec_team_status（传入 boardId）即可。',
    '完成后在最后给出：做了什么、改了哪些文件、如何验证/证据。',
  ]
  if (previous) lines.push('', `这是第 ${attempt} 次尝试。上一次提交：\n${clip(previous, 4000)}`)
  if (feedback) lines.push('', `审查反馈（请逐条处理后重新提交）：\n${clip(feedback, 2000)}`)
  return lines.filter(Boolean).join('\n')
}

export function reviewerPrompt({ boardId, parentTask, childTask, output, attempt = 1, workspace = '' }) {
  return [
    '你是父节点的审查子代理。请审查一个子任务的交付物；只输出 JSON，不要修改文件，不要调用文件写入工具。',
    `任务板：${boardId}`,
    `父任务：《${parentTask.title}》\n${clip(parentTask.description, 1200)}`,
    `子任务：${childTask.id}《${childTask.title}》\n${clip(childTask.description, 1600)}`,
    childTask.acceptance?.length ? `子任务验收标准：\n${childTask.acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n')}` : '子任务验收标准：（未提供，按任务说明与结果完整性判断）',
    workspace ? `共享工作区：${workspace}（必要时可只读检查相关文件）。` : '',
    `交付物（第 ${attempt} 次尝试）：\n${clip(output, 6000) || '（空）'}`,
    '',
    '判定必须严格但合理：如果交付物满足子任务说明和验收标准，verdict="pass"；如果缺少关键结果、没有验证、与说明不符或无法检查，verdict="needs_revision" 并给出具体、可执行的反馈。',
    '只输出：{"verdict":"pass|needs_revision","feedback":"给子任务执行者的具体反馈（通过时可写空字符串）","summary":"给父任务记录的一句审查摘要"}',
  ].filter(Boolean).join('\n')
}

export function aggregatorPrompt({ parentTask, children = [], feedback = '', previous = '' }) {
  const lines = [
    '你是父节点的汇总子代理。所有子任务都已通过审查；请把它们的成果整合成满足父任务的完整结果。',
    `父任务：《${parentTask.title}》\n${clip(parentTask.description, 2000)}`,
    parentTask.acceptance?.length ? `父任务验收标准：\n${parentTask.acceptance.map((a, i) => `${i + 1}. ${a}`).join('\n')}` : '',
    '',
    '子任务结果：',
    ...children.map((c, i) => `\n[${i + 1}] ${c.id}《${c.title}》\n${clip(c.output || '', 5000)}`),
    '',
    '请输出一份整合后的最终交付物（不要只做机械拼接；保留关键细节和可验证结果）。',
  ]
  if (previous) lines.push('', `上一次汇总：\n${clip(previous, 3000)}`)
  if (feedback) lines.push('', `上级审查反馈（请修订后重新汇总）：\n${clip(feedback, 2000)}`)
  return lines.filter(Boolean).join('\n')
}

function clip(s, n) {
  const t = String(s ?? '').replace(/\r/g, '').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
