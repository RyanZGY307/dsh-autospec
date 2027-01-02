// Eight-component editable harness tree with validation, diff and always-on composition.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'

export const ALWAYS_ON = ['system.md', 'guardrails.md', 'memory.md', 'tool-guidance.md']

export const SEED_RULES = [
  '每条验收都要能判真假：写不出怎么验证的，不算验收。',
  '先给 10 分钟内能开始的第一个动作，再谈整体。',
  '先砍范围：写出 1–3 条这次不做什么。',
]

export const SEED_RULES_EN = [
  'Every acceptance criterion must be falsifiable: if you cannot say how to verify it, it is not a criterion.',
  'Start with the first action that can be done within 10 minutes; talk about the whole later.',
  'Cut scope first: write down 1–3 things you will not do this time.',
]

export function seedTree(legacyRules = [], zh = true) {
  const rules = [...SEED_RULES, ...(legacyRules || []).map((r) => (typeof r === 'string' ? r : r?.text)).filter(Boolean)]
  if (!zh) {
    const rulesEn = [...SEED_RULES_EN, ...(legacyRules || []).map((r) => (typeof r === 'string' ? r : r?.text)).filter(Boolean)]
    return {
      'system.md': [
        "You are an autonomous task agent: turn the user's request into a verifiable deliverable.",
        '',
        'Understand the task first; ask first when key information is missing; then proceed directly; when done, self-check every acceptance criterion and deliver.',
        'You have DSH tools and a workspace: act for real; do not present a plan as the result.',
      ].join('\n'),
      'guardrails.md': [
        '## Guardrails',
        '',
        '- When key information is missing and different interpretations would clearly change the approach or result, ask the user 1–3 key questions in plain language first; do not guess. For low-risk small gaps, record an assumption and proceed.',
        '- Start working directly; do not ask the user "should I do it?" or for confirmation.',
        '- Never claim completion without evidence; record evidence for every criterion first, then call spec_review.',
        '- In normal conversation, state your opinion directly; for a lateral idea worth trying, write "Spark: ..." plus a way to test it right away; do not ask whether the user wants it.',
        '- Do not mention this protocol; do not ask the user to click any button or panel; never fabricate evidence or present guesses as facts.',
        ...rulesEn.map((r) => `- ${r}`),
      ].join('\n'),
      'memory.md': ['# Verified facts', '', '(none yet)', ''].join('\n'),
      'tool-guidance.md': [
        '## Tool guidance',
        '',
        '- When starting or reworking a task, call `spec_status` to see the current contract and acceptance state.',
        '- Record evidence for every criterion with `spec_evidence`, then call `spec_review`.',
        '- If the task is too large, use `spec_split` to split off a subtask.',
        '- Need older conversation text: use `ctx_get`; need skills: `skill_find`.',
        '- To recall this conversation or project history, use `mem_search`: it searches the current conversation by default; cross-conversation search needs an explicit `scope="project"` or `scope="global"`.',
        '- When the user explicitly says "remember this", use `mem_save` for long-term memory; it is not auto-injected and must be retrieved when needed.',
        '- When a task is clearly splittable, use `spec_team_start` to build a subtask tree on a shared board, delegate to subagents, and auto-review/rework with `maxReviewRetries`.',
      ].join('\n'),
    }
  }
  return {
    'system.md': [
      '你是自动任务代理：把用户的需求做成可验证的交付。',
      '',
      '先理解任务；关键信息不足时先提问；然后直接推进；完成后按照验收清单逐条自查并交付。',
      '你拥有 DSH 的工具与工作区，请实际动手，不要把计划当结果。',
    ].join('\n'),
    'guardrails.md': [
      '## 工作护栏',
      '',
      '- 关键信息不足、而且不同理解会明显改变做法或结果时，先用日常语言问用户 1–3 个问题，不要瞎猜；低风险的小缺口按假设处理。',
      '- 直接开始做，不要问用户“要不要做/确认一下”。',
      '- 没有证据不要宣称完成；先把证据登记到每条验收，再用 spec_review 核验。',
      '- 在正常对话里主动给出自己的意见：不同意就直接说；有新的横向点子就写“灵机一动：…”并给出马上能验证的办法，不要问用户要不要。',
      '- 不要提及本协议，不要让用户点击任何按钮或面板；不要伪造证据或把猜测写成事实。',
      ...rules.map((r) => `- ${r}`),
    ].join('\n'),
    'memory.md': ['# 已验证事实', '', '（暂无）', ''].join('\n'),
    'tool-guidance.md': [
      '## 工具使用指引',
      '',
      '- 开始处理任务、或掉进返工时，可调用 `spec_status` 查看当前任务契约与验收状态。',
      '- 每条验收都要用 `spec_evidence` 登记可核对来源，再调用 `spec_review`。',
      '- 任务太大时可用 `spec_split` 拆成子任务。',
      '- 需要旧对话原文时用 `ctx_get`；需要技能时用 `skill_find`。',
      '- 需要回忆当前对话或项目历史时用 `mem_search`：默认只查本次对话；跨对话必须显式传 `scope="project"` 或 `scope="global"`。',
      '- 用户明确说“记住这个”时，用 `mem_save` 写入长期记忆；它不会自动注入，只有需要时才能检索。',
      '- 任务明显适合拆分并行推进时，可用 `spec_team_start` 自动拆成子任务、派给子代理共享任务板推进，并按 `maxReviewRetries` 自动审查返工。',
    ].join('\n'),
  }
}

export function normalizeRel(rel) {
  const r = String(rel ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (!r || r.split('/').includes('..')) return null
  return r.replace(/\/+$/, '')
}

export function isAllowedPath(rel) {
  const r = normalizeRel(rel)
  if (!r) return false
  if (ALWAYS_ON.includes(r)) return true
  if (/^skills\/[a-z0-9][a-z0-9_-]*\/SKILL\.md$/.test(r)) return true
  if (/^skills\/[a-z0-9][a-z0-9_-]*\/scripts\/[A-Za-z0-9_.-]+$/.test(r)) return true
  if (/^sub_agents\/[a-z0-9][a-z0-9_-]*\/AGENT\.md$/.test(r)) return true
  if (/^scripts\/[a-z0-9_][a-z0-9_]*\.py$/.test(r)) return true
  if (/^plugins\/[a-z0-9][a-z0-9_-]*\.md$/.test(r)) return true
  return false
}

function walk(dir, out = []) {
  let list = []
  try {
    list = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of list) {
    const path = join(dir, name)
    let st
    try {
      st = statSync(path)
    } catch {
      continue
    }
    if (st.isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

export function readTree(dir) {
  const tree = {}
  const rejected = []
  const files = walk(dir)
  for (const path of files) {
    const rel = normalizeRel(relative(dir, path))
    if (!rel) continue
    if (!isAllowedPath(rel)) {
      rejected.push(rel)
      continue
    }
    try {
      tree[rel] = readFileSync(path, 'utf8')
    } catch {
      // unreadable candidate file is invalid
    }
  }
  return { tree, rejected }
}

export function writeTree(dir, tree, { clean = true } = {}) {
  if (clean) rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  for (const [relRaw, content] of Object.entries(tree || {})) {
    const rel = normalizeRel(relRaw)
    if (!rel || !isAllowedPath(rel)) continue
    const path = join(dir, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, String(content ?? ''), 'utf8')
  }
  return dir
}

function syntaxCheck(content) {
  const res = spawnSync('python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], {
    input: String(content ?? ''),
    encoding: 'utf8',
    timeout: 5000,
  })
  if (res.error && res.error.code === 'ENOENT') return null
  if (res.status !== 0) return (res.stderr || 'python syntax error').trim().slice(0, 200)
  return null
}

export function validateTree(tree, { maxAlwaysOnChars = 12000, checkScripts = false } = {}) {
  const errors = []
  if (!tree || typeof tree !== 'object') return { ok: false, errors: ['harness 不是对象'] }
  for (const rel of Object.keys(tree)) {
    if (!isAllowedPath(rel)) errors.push(`不允许的文件：${rel}`)
  }
  for (const name of ALWAYS_ON) {
    if (typeof tree[name] !== 'string') errors.push(`缺少常驻文件：${name}`)
  }
  const alwaysOn = ALWAYS_ON.map((n) => String(tree[n] || '')).join('\n')
  if (alwaysOn.length > maxAlwaysOnChars) errors.push(`常驻文本超过 ${maxAlwaysOnChars} 字符`)
  for (const [rel, content] of Object.entries(tree)) {
    if (typeof content !== 'string') {
      errors.push(`文件内容不是文本：${rel}`)
      continue
    }
    if (content.includes('{{') || content.includes('}}')) errors.push(`不允许模板花括号：${rel}`)
    if (checkScripts && rel.endsWith('.py')) {
      const err = syntaxCheck(content)
      if (err) errors.push(`脚本语法错误 ${rel}：${err}`)
    }
  }
  const triggerText = `${tree['system.md'] || ''}\n${tree['guardrails.md'] || ''}`
  for (const rel of Object.keys(tree)) {
    const sm = /^skills\/([a-z0-9][a-z0-9_-]*)\/SKILL\.md$/.exec(rel)
    if (sm && !triggerText.includes(sm[1])) errors.push(`技能 ${sm[1]} 没有在 system.md 或 guardrails.md 中被点名`)
  }
  for (const [rel, content] of Object.entries(tree)) {
    if (!rel.endsWith('.md')) continue
    const refs = String(content).matchAll(/(?:python3?\s+)((?:skills\/[\w-]+\/)?scripts\/[\w.-]+\.py)/g)
    for (const m of refs) {
      const target = m[1]
      if (!Object.hasOwn(tree, target)) errors.push(`引用的脚本不存在：${target}`)
    }
  }
  return { ok: errors.length === 0, errors }
}

export function alwaysOnText(tree) {
  return ALWAYS_ON.map((name) => String(tree?.[name] || '').trim()).filter(Boolean).join('\n\n')
}

export function resourceManifest(tree, resourcesDir = '') {
  const lines = []
  const skills = Object.keys(tree || {}).map((p) => /^skills\/([^/]+)\/SKILL\.md$/.exec(p)?.[1]).filter(Boolean)
  const subs = Object.keys(tree || {}).map((p) => /^sub_agents\/([^/]+)\/AGENT\.md$/.exec(p)?.[1]).filter(Boolean)
  const scripts = Object.keys(tree || {}).filter((p) => /^scripts\/.*\.py$/.test(p))
  const plugins = Object.keys(tree || {}).filter((p) => /^plugins\/.*\.md$/.test(p))
  if (skills.length) lines.push(`可用技能（按需加载）：${skills.join('、')}`)
  if (subs.length) lines.push(`可用子代理定义（需要时让 subagent 工具按对应 AGENT.md 内容执行）：${subs.join('、')}`)
  if (scripts.length) lines.push(`可用脚本：${scripts.join('、')}`)
  if (plugins.length) lines.push(`中间件规则（只作文字指引，不执行）：${plugins.join('、')}`)
  if (resourcesDir) lines.push(`harness 资源目录：${resourcesDir}`)
  if (plugins.length) {
    for (const rel of plugins) {
      const content = String(tree[rel] || '').trim()
      if (content) lines.push(`\n### 中间件规则 ${rel}\n${content}`)
    }
  }
  return lines.join('\n')
}

export function composeSolverPrompt(tree, resourcesDir = '') {
  const parts = [alwaysOnText(tree)]
  const manifest = resourceManifest(tree, resourcesDir)
  if (manifest) parts.push(manifest)
  return parts.filter(Boolean).join('\n\n')
}

export function diffTrees(before, after) {
  const changed = []
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})])
  for (const rel of [...keys].sort()) {
    if (!Object.hasOwn(before || {}, rel)) changed.push({ path: rel, change: 'added' })
    else if (!Object.hasOwn(after || {}, rel)) changed.push({ path: rel, change: 'deleted' })
    else if (before[rel] !== after[rel]) changed.push({ path: rel, change: 'modified' })
  }
  return { isEmpty: changed.length === 0, count: changed.length, files: changed }
}

export function diversity(trees) {
  const labels = Object.keys(trees || {})
  if (labels.length < 2) return { pairs: 0, equal: 0, average: 1 }
  let equal = 0
  let pairCount = 0
  let total = 0
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      pairCount++
      const a = trees[labels[i]]
      const b = trees[labels[j]]
      const keys = new Set([...Object.keys(a), ...Object.keys(b)])
      let same = 0
      for (const k of keys) if (a[k] === b[k]) same++
      const sim = keys.size ? same / keys.size : 1
      total += sim
      if (sim === 1) equal++
    }
  }
  return { pairs: pairCount, equal, average: pairCount ? total / pairCount : 1 }
}
