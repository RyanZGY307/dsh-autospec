// Tools exposed to the main agent. Definitions are hand-written (no DSH imports).
import {
  findWishForSession,
  listWishes,
  loadState,
  saveWish,
  childrenOf,
} from './store.js'
import {
  addEvidence,
  reviewWish,
  splitWish,
} from './kernel.js'
import { searchContext } from './context.js'
import { fetchSkills, routeSkills } from './skills.js'
import { detectDomain } from './profile.js'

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

function describeWish(wish, all) {
  const lines = []
  lines.push(`《${wish.title}》 status=${wish.status} policy=v${wish.policyVersion} id=${wish.id}`)
  if (wish.interpretation) lines.push(`理解：${wish.interpretation}`)
  if (wish.deliverable) lines.push(`目标：${wish.deliverable}`)
  if (wish.criteria?.length) {
    lines.push('验收：')
    for (const c of wish.criteria) {
      lines.push(`${c.id}. [${c.status}] ${c.text} — 验证：${c.check}（证据 ${c.evidenceIds?.length || 0} 条）`)
    }
  }
  if (wish.assumptions?.length) lines.push(`假设：${wish.assumptions.join('；')}`)
  if (wish.children?.length) {
    const kids = childrenOf(all, wish.id)
    lines.push(`子愿望：${kids.map((k) => `${k.id}《${k.title}》${k.status}`).join('；')}`)
  }
  if (wish.attempts?.length) {
    const last = wish.attempts[wish.attempts.length - 1]
    lines.push(`最近尝试：${last.kind} ${last.at ? new Date(last.at).toLocaleString() : ''} ${last.allPass === undefined ? '' : last.allPass ? '全部通过' : '未通过'}`)
  }
  return lines.join('\n')
}

export function createToolDefinitions(shared) {
  const zh = true

  const wishStatus = makeTool({
    name: 'wish_status',
    description: '查看当前会话的愿望契约、验收状态、证据数量与子愿望树。开始处理一个已织成的愿望前可先调用。',
    parameters: {
      type: 'object',
      properties: {
        wishId: { type: 'string', description: '愿望 id；省略则取当前会话最近的进行中愿望。' },
      },
      additionalProperties: false,
    },
    async run(args, exec) {
      const all = listWishes()
      const wish = findWishForSession(all, sessionOf(exec), args.wishId)
      if (!wish) return { text: '当前没有进行中的愿望。用户可以在输入框点「织愿」创建。' }
      return { text: describeWish(wish, all) }
    },
  })

  const wishEvidence = makeTool({
    name: 'wish_evidence',
    description: '为愿望的某条验收标准登记证据。每条证据必须有可核对来源或摘要；没有证据的验收不能判通过。证据登记后再调用 wish_review。',
    parameters: {
      type: 'object',
      properties: {
        wishId: { type: 'string', description: '愿望 id；省略取当前会话最近的愿望。' },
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
      const all = listWishes()
      const wish = findWishForSession(all, sessionOf(exec), args.wishId)
      if (!wish) return { text: '没有可登记证据的愿望。' }
      const res = addEvidence(wish, {
        criterionId: args.criterionId,
        kind: args.kind || 'observed',
        source: args.source || '',
        summary: args.summary || '',
        quote: args.quote || '',
      })
      if (!res.ok) {
        return { text: `找不到验收项 ${args.criterionId}。现有：${(wish.criteria || []).map((c) => c.id).join(', ')}` }
      }
      saveWish(wish)
      return { text: `已登记证据 ${res.evidence.id} 到 ${res.criterion.id}。现在可以调用 wish_review 核验。` }
    },
  })

  const wishReview = makeTool({
    name: 'wish_review',
    description: '按验收标准逐条核验当前愿望：先看证据账本，无证据的条目不能通过；通过需要可核对证据。仅在确实完成并登记证据后调用。',
    parameters: {
      type: 'object',
      properties: {
        wishId: { type: 'string', description: '愿望 id；省略取当前会话最近的愿望。' },
      },
      additionalProperties: false,
    },
    async run(args, exec) {
      const all = listWishes()
      const wish = findWishForSession(all, sessionOf(exec), args.wishId)
      if (!wish) return { text: '当前没有可验收的愿望。' }
      const state = loadState()
      const result = await reviewWish({
        wish,
        zh,
        state,
        engine: shared.engine,
        sessionId: sessionOf(exec),
        signal: exec?.signal,
      })
      const lines = [`验收结果：${result.allPass ? '全部通过 ✓' : '未通过'}（模式：${result.pattern || 'unknown'}）`]
      for (const r of result.results) lines.push(`${r.id} [${r.status}] ${r.text} — ${r.note}`)
      if (result.allPass) lines.push('愿望状态：accepted。可以收尾并汇报。')
      else {
        const hint = result.pattern === 'no-evidence'
          ? '缺证据：去做验证并把结果登记为证据，不要编造。'
          : result.pattern === 'scope'
            ? '范围过大：先用 wish_split 拆出子愿望，或砍掉一半范围。'
            : result.pattern === 'wrong-method'
              ? '方法不对：换一种做法再试；同一验收连续失败两次必须换法。'
              : '请按未通过项继续修补。'
        lines.push(`愿望状态：reopened。${hint}修好后再调用 wish_review。`)
      }
      return { text: lines.join('\n') }
    },
  })

  const wishSplit = makeTool({
    name: 'wish_split',
    description: '把当前愿望拆出一个子愿望。子愿望有自己的契约和验收，父愿望验收时会检查子愿望是否已通过。仅在范围过大时使用。',
    parameters: {
      type: 'object',
      properties: {
        parentWishId: { type: 'string', description: '父愿望 id；省略取当前会话最近的愿望。' },
        childWish: { type: 'string', description: '子愿望的一句话描述。' },
      },
      required: ['childWish'],
      additionalProperties: false,
    },
    async run(args, exec) {
      const state = loadState()
      const res = await splitWish({
        parentId: args.parentWishId,
        sessionId: sessionOf(exec),
        text: args.childWish,
        zh,
        state,
        engine: shared.engine,
        signal: exec?.signal,
      })
      if (!res.ok) return { text: '没有可拆分的父愿望。' }
      return {
        text: `已创建子愿望《${res.child.title}》id=${res.child.id}，状态 ${res.child.status}。\n验收：${(res.child.criteria || []).map((c) => `${c.id} ${c.text}（${c.check}）`).join('；')}`,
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
      const limit = Math.max(1, Math.min(5, Number.isInteger(args.limit) ? args.limit : 3))
      const hits = searchContext(sessionOf(exec), args.query || '', limit)
      if (!hits.length) return { text: '明细库里没有找到匹配内容。' }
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
      } catch {
        skills = null
      }
      if (!skills) {
        const state = loadState()
        skills = state.skillIndex?.skills || []
      }
      const sessionId = sessionOf(exec)
      const wish = findWishForSession(listWishes(), sessionId)
      const domain = wish?.domain || detectDomain(args.query).domain
      const list = routeSkills(skills, { query: args.query, domain, stage: args.stage || '', limit: 3 })
      if (!list.length) return { text: '没有匹配的技能候选。' }
      return {
        text: list.map((s, i) => `${i + 1}. ${s.name}（${s.why}）\n   ${s.description}`).join('\n'),
      }
    },
  })

  return [wishStatus, wishEvidence, wishReview, wishSplit, ctxGet, skillFind]
}
