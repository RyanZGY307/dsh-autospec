// Tools exposed to the main agent. Definitions are hand-written (no DSH imports).
import {
  findSpecForSession,
  listSpecs,
  loadState,
  reportDegraded,
  saveSpec,
  childrenOf,
} from './store.js'
import {
  addEvidence,
  reviewSpec,
  splitSpec,
} from './kernel.js'
import { searchContext } from './context.js'
import { fetchSkills, routeSkills } from './skills.js'
import { detectDomain } from './profile.js'
import { prefersZh } from './lang.js'

const KIND_ENUM = ['command', 'file', 'observed', 'spec']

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
  return exec?.agent?.session?.id ?? exec?.agent?.id
}

function specZh(spec) {
  if (spec?.lang === 'zh') return true
  if (spec?.lang === 'en') return false
  return prefersZh(spec?.anchor || spec?.title || '')
}

function describeSpec(spec, all, zh = true) {
  const lines = []
  lines.push(zh
    ? `《${spec.title}》 status=${spec.status} policy=v${spec.policyVersion} id=${spec.id}`
    : `"${spec.title}" status=${spec.status} policy=v${spec.policyVersion} id=${spec.id}`)
  if (spec.teamBoardId) {
    lines.push(zh
      ? `团队任务板：${spec.teamBoardId}（用 spec_team_status 查看）`
      : `Team board: ${spec.teamBoardId} (use spec_team_status to inspect)`)
  }
  if (spec.interpretation) lines.push(zh ? `理解：${spec.interpretation}` : `Interpretation: ${spec.interpretation}`)
  if (spec.deliverable) lines.push(zh ? `目标：${spec.deliverable}` : `Deliverable: ${spec.deliverable}`)
  if (spec.criteria?.length) {
    lines.push(zh ? '验收：' : 'Acceptance:')
    for (const c of spec.criteria) {
      lines.push(zh
        ? `${c.id}. [${c.status}] ${c.text} — 验证：${c.check}（证据 ${c.evidenceIds?.length || 0} 条）`
        : `${c.id}. [${c.status}] ${c.text} — check: ${c.check} (evidence: ${c.evidenceIds?.length || 0})`)
    }
  }
  if (spec.assumptions?.length) {
    lines.push(zh ? `假设：${spec.assumptions.join('；')}` : `Assumptions: ${spec.assumptions.join('; ')}`)
  }
  if (spec.children?.length) {
    const kids = childrenOf(all, spec.id)
    lines.push(zh
      ? `子任务：${kids.map((k) => `${k.id}《${k.title}》${k.status}`).join('；')}`
      : `Subtasks: ${kids.map((k) => `${k.id} "${k.title}" ${k.status}`).join('; ')}`)
  }
  if (spec.attempts?.length) {
    const last = spec.attempts[spec.attempts.length - 1]
    const outcome = last.allPass === undefined ? '' : (last.allPass ? (zh ? '全部通过' : 'all passed') : (zh ? '未通过' : 'not passed'))
    lines.push(zh
      ? `最近尝试：${last.kind} ${last.at ? new Date(last.at).toLocaleString() : ''} ${outcome}`
      : `Last attempt: ${last.kind} ${last.at ? new Date(last.at).toLocaleString() : ''} ${outcome}`)
  }
  return lines.join('\n')
}

export function createToolDefinitions(shared) {
  const specStatus = makeTool({
    name: 'spec_status',
    description: '查看当前会话的任务契约、验收状态、证据数量与子任务树。开始处理一个任务前可先调用。',
    parameters: {
      type: 'object',
      properties: {
        specId: { type: 'string', description: '任务 id；省略则取当前会话最近的进行中任务。' },
      },
      additionalProperties: false,
    },
    async run(args, exec) {
      const all = listSpecs()
      const spec = findSpecForSession(all, sessionOf(exec), args.specId)
      if (!spec) {
        return { text: prefersZh(args.specId || '') ? '当前没有进行中的任务。' : 'No active task in this session.' }
      }
      return { text: describeSpec(spec, all, specZh(spec)) }
    },
  })

  const specEvidence = makeTool({
    name: 'spec_evidence',
    description: '为任务的某条验收标准登记证据。每条证据必须有可核对来源或摘要；没有证据的验收不能判通过。证据登记后再调用 spec_review。',
    parameters: {
      type: 'object',
      properties: {
        specId: { type: 'string', description: '任务 id；省略取当前会话最近的任务。' },
        criterionId: { type: 'string', description: '验收编号，如 C1。' },
        kind: { type: 'string', enum: KIND_ENUM, description: '证据类型：command/file/observed/spec。' },
        source: { type: 'string', description: '来源：命令、文件路径、工具调用或消息位置。' },
        summary: { type: 'string', description: '这条证据证明了什么（一句话）。' },
        quote: { type: 'string', description: '可核对的原文片段、输出或结果（可选）。' },
      },
      required: ['criterionId', 'summary'],
      additionalProperties: false,
    },
    async run(args, exec) {
      const all = listSpecs()
      const spec = findSpecForSession(all, sessionOf(exec), args.specId)
      if (!spec) {
        return { text: prefersZh(args.summary || args.source || '') ? '没有可登记证据的任务。' : 'No task available to attach evidence to.' }
      }
      const zh = specZh(spec)
      const res = addEvidence(spec, {
        criterionId: args.criterionId,
        kind: args.kind || 'observed',
        source: args.source || '',
        summary: args.summary || '',
        quote: args.quote || '',
      })
      if (!res.ok) {
        const ids = (spec.criteria || []).map((c) => c.id).join(', ')
        return { text: zh ? `找不到验收项 ${args.criterionId}。现有：${ids}` : `Criterion ${args.criterionId} not found. Existing: ${ids}` }
      }
      saveSpec(spec)
      return {
        text: zh
          ? `已登记证据 ${res.evidence.id} 到 ${res.criterion.id}。现在可以调用 spec_review 核验。`
          : `Evidence ${res.evidence.id} recorded for ${res.criterion.id}. You can call spec_review now.`,
      }
    },
  })

  const specReview = makeTool({
    name: 'spec_review',
    description: '按验收标准逐条核验当前任务：先看证据账本，无证据的条目不能通过；通过需要可核对证据。仅在确实完成并登记证据后调用。',
    parameters: {
      type: 'object',
      properties: {
        specId: { type: 'string', description: '任务 id；省略取当前会话最近的任务。' },
      },
      additionalProperties: false,
    },
    async run(args, exec) {
      const all = listSpecs()
      const spec = findSpecForSession(all, sessionOf(exec), args.specId)
      if (!spec) {
        return { text: prefersZh(args.specId || '') ? '当前没有可验收的任务。' : 'No task available for review.' }
      }
      const zh = specZh(spec)
      const state = loadState()
      const result = await reviewSpec({
        spec,
        zh,
        state,
        engine: shared.engine,
        sessionId: sessionOf(exec),
        signal: exec?.signal,
      })
      const lines = [zh
        ? `验收结果：${result.allPass ? '全部通过 ✓' : '未通过'}（模式：${result.pattern || 'unknown'}）`
        : `Review: ${result.allPass ? 'all passed ✓' : 'not passed'} (pattern: ${result.pattern || 'unknown'})`]
      for (const r of result.results) lines.push(`${r.id} [${r.status}] ${r.text} — ${r.note}`)
      if (result.allPass) {
        lines.push(zh ? '任务状态：accepted。可以收尾并汇报。' : 'Task status: accepted. You can wrap up and report.')
      } else {
        let hint
        if (result.pattern === 'no-evidence') {
          hint = zh ? '缺证据：去做验证并把结果登记为证据，不要编造。' : 'Missing evidence: run the verification and record the result as evidence; never invent it.'
        } else if (result.pattern === 'scope') {
          hint = zh ? '范围过大：先用 spec_split 拆出子任务，或砍掉一半范围。' : 'Scope too large: split off subtasks with spec_split first, or cut the scope in half.'
        } else if (result.pattern === 'wrong-method') {
          hint = zh ? '方法不对：换一种做法再试；同一验收连续失败两次必须换法。' : 'Wrong approach: try a different method; after two consecutive failures on the same criterion, change the method.'
        } else {
          hint = zh ? '请按未通过项继续修补。' : 'Keep fixing the failed criteria.'
        }
        lines.push(zh ? `任务状态：reopened。${hint}修好后再调用 spec_review。` : `Task status: reopened. ${hint} Call spec_review again after fixing.`)
      }
      return { text: lines.join('\n') }
    },
  })

  const specSplit = makeTool({
    name: 'spec_split',
    description: '把当前任务拆出一个子任务。子任务有自己的契约和验收，父任务验收时会检查子任务是否已通过。仅在范围过大时使用。',
    parameters: {
      type: 'object',
      properties: {
        parentSpecId: { type: 'string', description: '父任务 id；省略取当前会话最近的任务。' },
        childSpec: { type: 'string', description: '子任务的一句话描述。' },
      },
      required: ['childSpec'],
      additionalProperties: false,
    },
    async run(args, exec) {
      const state = loadState()
      const zh = prefersZh(args.childSpec || '')
      const res = await splitSpec({
        parentId: args.parentSpecId,
        sessionId: sessionOf(exec),
        text: args.childSpec,
        zh,
        state,
        engine: shared.engine,
        signal: exec?.signal,
      })
      if (!res.ok) return { text: zh ? '没有可拆分的父任务。' : 'No parent task available to split.' }
      const criteria = (res.child.criteria || []).map((c) => zh
        ? `${c.id} ${c.text}（${c.check}）`
        : `${c.id} ${c.text} (${c.check})`).join(zh ? '；' : '; ')
      return {
        text: zh
          ? `已创建子任务《${res.child.title}》id=${res.child.id}，状态 ${res.child.status}。\n验收：${criteria}`
          : `Created subtask "${res.child.title}" id=${res.child.id}, status ${res.child.status}.\nAcceptance: ${criteria}`,
      }
    },
  })

  const ctxGet = makeTool({
    name: 'ctx_get',
    description: '从本机上下文明细库里按关键词取回原文（只在需要核对被压缩/较早的细节时使用，不要在普通回答里反复调用）。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词；省略返回最近条目。' },
        limit: { type: 'integer', description: '最多返回几条，1–5。' },
      },
      additionalProperties: false,
    },
    async run(args, exec) {
      const zh = prefersZh(args.query || '')
      const limit = Math.max(1, Math.min(5, Number.isInteger(args.limit) ? args.limit : 3))
      const hits = searchContext(sessionOf(exec), args.query || '', limit)
      if (!hits.length) return { text: zh ? '明细库里没有找到匹配内容。' : 'No matching entries in the context vault.' }
      return {
        text: hits.map((h, i) => `${i + 1}. [${h.type}#${h.seq}] ${h.text}`).join('\n'),
      }
    },
  })

  const skillFind = makeTool({
    name: 'skill_find',
    description: '根据当前任务与阶段查找可用的技能候选（最多 3 个，只读元数据，不会加载技能正文）。是否调用技能由你决定。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '任务描述或关键词。' },
        stage: { type: 'string', enum: ['contract', 'execute', 'review', 'spark'], description: '当前阶段。' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async run(args, exec) {
      let skills = null
      try {
        skills = await fetchSkills(shared.engine?.ctx)
      } catch (error) {
        reportDegraded('tools-fetch-skills', error)
        skills = null
      }
      if (!skills) {
        const state = loadState()
        skills = state.skillIndex?.skills || []
      }
      const sessionId = sessionOf(exec)
      const spec = findSpecForSession(listSpecs(), sessionId)
      const domain = spec?.domain || detectDomain(args.query).domain
      const zh = spec ? specZh(spec) : prefersZh(args.query || '')
      const list = routeSkills(skills, { query: args.query, domain, stage: args.stage || '', limit: 3, zh })
      if (!list.length) return { text: zh ? '没有匹配的技能候选。' : 'No matching skill candidates.' }
      return {
        text: list.map((s, i) => `${i + 1}. ${s.name}（${s.why}）\n   ${s.description}`).join('\n'),
      }
    },
  })

  return [specStatus, specEvidence, specReview, specSplit, ctxGet, skillFind]
}
