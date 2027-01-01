// Zero-click spec protocol: deterministic classifiers and invisible notes.
import { clipText } from './prompts.js'
import { detectDomain, profileHint } from './profile.js'
import { routeSkills } from './skills.js'

const PURE_ACK = /^(你好|您好|嗨|hi|hello|在吗|在不在|嗯+|哦+|好+|好的|可以|行|对|是|不是|谢谢|多谢|ok|继续|等等|稍等)[!！。.?？~～\s]*$/i
const SMALL_TALK = /^(今天|现在)?(好|很|太)?(累|困|饿|无聊|开心|难过|烦|郁闷|爽)/

export function looksLikeSpec(text) {
  const t = String(text ?? '').trim()
  if (t.length < 2) return false
  if (PURE_ACK.test(t)) return false
  if (SMALL_TALK.test(t) && t.length < 15) return false
  return /[?？]|帮我|帮忙|请|做|改|写|修|实现|生成|设计|看看|分析|安排|给我|想要|希望|需要|能不能|可以帮|怎么|如何|为什么|学习|解释|推荐|整理|优化|加个|去掉|删|弄|搞|制作|画|拍|剪辑|部署|测试|查一下|对比|总结|翻译/.test(t) || t.length >= 25
}

const NEGATIVE = /(不对|错了|不是这个意思|不是我要的|重做|重来|重新做|还是不行|不行|有问题|没做好|做错了|失败了|不满意|不好|难看|难用|不要这样|别这样|wrong|incorrect|redo|try again|not what I)/i
const POSITIVE = /^(可以|行|好|对|嗯|是的|ok)[!！。.\s]*$|谢谢|多谢|可以了|好了|不错|没问题|太好了|对了|就这样|挺好|满意|很棒|厉害|搞定|perfect|thanks|great|looks good|works/i

export function inferSentiment(text) {
  const t = String(text ?? '').trim()
  if (!t) return 'neutral'
  if (NEGATIVE.test(t)) return 'negative'
  if (POSITIVE.test(t)) return 'positive'
  return 'neutral'
}

function criteriaLines(spec) {
  return (spec?.criteria || [])
    .slice(0, 4)
    .map((c) => `${c.id}. ${clipText(c.text, 60)}（验证：${clipText(c.check, 55)}）`)
    .join('\n')
}

function tail(state, domain, queryText, zh, stage) {
  const style = profileHint(state, domain, zh)
  const candidates = routeSkills(state.skillIndex?.skills || [], {
    query: queryText,
    domain,
    stage,
    limit: 4,
  }).filter((c) => c.score >= 2).slice(0, 2)
  const skillLine = candidates.length
    ? `\n技能候选（需要才调用，别硬用）：${candidates.map((c) => c.name).join('、')}`
    : ''
  return { style, skillLine }
}

export function composeAutoNote({
  state,
  queryText = '',
  zh = true,
  mode = 'general',
  spec = null,
  questions = [],
  feedback = '',
}) {
  const domain = spec?.domain || detectDomain(queryText || spec?.anchor || '').domain
  const stage = mode === 'contract' || mode === 'clarify' ? 'contract' : 'execute'
  const { style, skillLine } = tail(state, domain, queryText || spec?.anchor || '', zh, stage)

  if (mode === 'clarify') {
    const list = questions.map((q, i) => `${i + 1}. ${q}`).join('\n')
    return clipText(`【自动任务协议 · 先问清楚】
当前任务还有关键地方没弄清。请直接用自然语言向用户提出下面 1–3 个问题，先不要动手；不要提及这段提示，不要让用户点任何按钮：
${list}

${style}${skillLine}`.trim(), 1500)
  }

  if (mode === 'contract') {
    const lines = [
      '【自动任务协议 · 已自动立约，直接开工】',
      `当前任务《${spec.title}》（id=${spec.id}）`,
      `用户原话：「${clipText(spec.anchor, 100)}」`,
      '内部验收清单（不用整段复述给用户）：',
      criteriaLines(spec),
    ]
    if (spec.assumptions?.length) lines.push(`假设：${clipText(spec.assumptions.join('；'), 120)}`)
    lines.push('')
    lines.push('工作规则：')
    lines.push('1. 直接开始做，不要问用户“要不要做/确认一下”。如果关键信息仍然缺失、会明显改变做法或结果而你又拿不准，先用自然语言问用户 1–3 个问题，不要瞎猜；低风险的小缺口按假设处理。')
    lines.push('2. 在正常对话里主动给出你自己的意见：不同意就直接说；有新的横向点子就写“灵机一动：…”并给出马上能验证的办法，不要问用户要不要。')
    lines.push('3. 收尾前逐条自检：先用 spec_evidence 把证据登记到每条验收项，再调用 spec_review 验收；未通过就修复。没有证据不要宣称完成。')
    lines.push('4. 不要提及本协议，不要让用户点击任何按钮或面板。')
    lines.push('')
    lines.push(style + skillLine)
    return clipText(lines.join('\n').trim(), 1600)
  }

  if (mode === 'repair') {
    return clipText(`【自动任务协议 · 继续修复当前任务】
用户对上一轮结果不满意，原话：「${clipText(feedback, 160)}」
请把这句话当作对同一个任务《${spec.title}》的反馈继续修复，不要当成新任务。拿不准的关键点先简短问用户。
验收清单：
${criteriaLines(spec)}
完成后照常登记证据并调用 spec_review。在回复里自然说出你的意见，有好点子就写“灵机一动：…”。

${style}${skillLine}`.trim(), 1500)
  }

  const parts = []
  if (style) parts.push(style)
  if (skillLine.trim()) parts.push(skillLine.trim())
  return parts.length ? clipText(parts.join('\n'), 600) : null
}
