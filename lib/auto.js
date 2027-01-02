// Zero-click spec protocol: deterministic classifiers and invisible notes.
import { clipText } from './prompts.js'
import { detectDomain, profileHint } from './profile.js'
import { routeSkills } from './skills.js'
import { alwaysOnText, seedTree } from './rsi/surface.js'

const PURE_ACK = /^(你好|您好|嗨|hi|hello|在吗|在不在|嗯+|哦+|好+|好的|可以|行|对|是|不是|谢谢|多谢|ok|继续|等等|稍等)[!！。.?？~～\s]*$/i
const SMALL_TALK = /^(今天|现在)?(好|很|太)?(累|困|饿|无聊|开心|难过|烦|郁闷|爽)/
const REQUEST_INTENT = /(帮我|帮忙|麻烦|请(?:你)?(?:帮|看|查|解释|分析|整理|写|做|改|修|给|生成|设计|实现|优化|对比|总结|翻译|创建|搭建|制作|安装|配置|部署|测试|修复|检查)|能不能帮|可以帮|给我|替我|我想让|想要你|需要你|我希望)/
const TASK_VERB = /(做|写|改|修|实现|生成|设计|整理|优化|部署|测试|分析|对比|总结|翻译|重构|检查|创建|搭建|制作|安装|配置|删除|加上|去掉|拆分|合并|调研|研究|排查|修复|编写|开发|添加|移除|替换|升级|迁移|导出|导入|清理|画|拍|剪辑|解释|推荐|查|看)/
const TASK_OBJECT = /(工具|功能|脚本|页面|组件|程序|项目|应用|系统|插件|代码|文件|方案|计划|文档|报告|接口|服务|机器人|爬虫|模块|函数|测试|配置|界面|设计|任务|流程|清单|作业|笔记|视频|图片|照片|相册|海报|文案|文章|表格|数据|网站|后端|前端|客户端|数据库|仓库|游戏|技能|命令|指令|环境|部署|目录|记录本|笔记本|登录页|注册页)/
const DIRECT_START = /^(?:请|帮我|帮忙|麻烦|做|写|改|修|实现|生成|设计|整理|优化|部署|测试|分析|对比|总结|翻译|重构|检查|创建|搭建|制作|安装|配置|删除|加上|去掉|拆分|合并|调研|研究|排查|修复|编写|开发|添加|移除|替换|升级|迁移|导出|导入|清理|画|拍|剪辑)/
const TOPIC_SWITCH = /(?:^|[，。！？,.!?\s])(?:算了|换个话题|换个任务|换一个|新任务|另一个任务|重新开始|放弃这个|不做了|不说这个了)(?=$|[，。！？,.!?\s])|(?:^|[，。！？,.!?\s])另外[，,：:\s]*(?:帮我|请|做|写|实现|生成|设计|开发|新建)/i
const EN_REQUEST_INTENT = /\b(?:please|can you|could you|would you|will you|help me|i want(?: you)? to|i need(?: you)? to|i'd like|i would like|give me)\b/i
const EN_TASK_VERB = /\b(?:build|make|create|write|fix|repair|implement|generate|design|organize|organise|optimize|optimise|deploy|test|analyze|analyse|compare|summarize|summarise|translate|refactor|check|set up|setup|install|configure|delete|remove|add|update|replace|upgrade|migrate|export|import|clean|clean up|draw|edit|explain|recommend|research|investigate|debug|split|merge|rewrite|develop|improve|review|audit|draft|compose|prepare|convert|parse|scrape|crawl|monitor|automate|document|benchmark)\b/i
const EN_TASK_OBJECT = /\b(?:app|application|tool|script|page|webpage|homepage|component|program|project|system|plugin|code|file|plan|report|api|service|bot|crawler|module|function|test|tests|config|configuration|interface|design|task|tasks|workflow|checklist|note|notes|video|image|images|photo|photos|album|poster|article|table|data|website|site|frontend|backend|client|server|database|repo|repository|game|skill|command|environment|directory|folder|bug|bugs|error|errors|issue|issues|feature|features|dashboard|endpoint|query|login|signup|library|package|document|doc|readme|pipeline|ui|cli|sdk)\b/i
const EN_DIRECT_START = /^(?:please\s+|can you\s+|could you\s+|would you\s+|help me\s+|i want you to\s+|i need you to\s+|i'd like to\s+|i would like to\s+)?(?:build|make|create|write|fix|repair|implement|generate|design|organize|organise|optimize|optimise|deploy|test|analyze|analyse|compare|summarize|summarise|translate|refactor|check|set up|setup|install|configure|delete|remove|add|update|replace|upgrade|migrate|export|import|clean|clean up|draw|edit|explain|recommend|research|investigate|debug|split|merge|rewrite|develop|improve|review|audit|draft|compose|prepare|convert|parse|scrape|crawl|monitor|automate|document|benchmark)\b/i
const EN_SMALL_TALK = /^(?:hi|hello|hey|thanks|thank you|good morning|good night|good evening|how are you|i'm (?:fine|ok|okay|good)|it's (?:great|nice|fine))\b/i

export function looksLikeSpec(text) {
  const t = String(text ?? '').trim()
  if (t.length < 2) return false
  if (PURE_ACK.test(t)) return false
  if (SMALL_TALK.test(t) && t.length < 15) return false
  if (EN_SMALL_TALK.test(t) && t.length < 25) return false
  const hasIntent = REQUEST_INTENT.test(t) || EN_REQUEST_INTENT.test(t)
  const hasVerb = TASK_VERB.test(t) || EN_TASK_VERB.test(t)
  const hasObject = TASK_OBJECT.test(t) || EN_TASK_OBJECT.test(t)
  if (hasIntent && hasVerb && hasObject) return true
  if ((DIRECT_START.test(t) || EN_DIRECT_START.test(t)) && hasVerb && hasObject) return true
  return false
}

const NEGATIVE = /(不对|错了|不是这个意思|不是我要的|重做|重来|重新做|还是不行|不行|有问题|没做好|做错了|失败了|不满意|不好用|没用|不好|难看|难用|不要这样|别这样|\bwrong\b|\bincorrect\b|\bredo\b|\btry again\b|\bnot what i\b|\bnot great\b|\bnot good\b|\bdoesn'?t work\b|\bdoes not work\b|\bbroken\b|\bnot working\b)/i
const POSITIVE = /(?:^|[^A-Za-z])(?:works|thanks|great|perfect|looks good)(?![A-Za-z])|谢谢|多谢|可以了|好了|不错|没问题|太好了|对了|就这样|挺好|满意|很棒|厉害|搞定|^(?:可以|行|好|对|嗯|是的|ok|okay)[!！。.,，\s]*$/i

export function isTopicSwitch(text) {
  return TOPIC_SWITCH.test(String(text ?? '').trim())
}

export function isClarifyExit(text) {
  return isTopicSwitch(text)
}

export function inferSentiment(text) {
  const t = String(text ?? '').trim()
  if (!t) return 'neutral'
  if (NEGATIVE.test(t)) return 'negative'
  if (POSITIVE.test(t)) return 'positive'
  return 'neutral'
}

function criteriaLines(spec, zh = true) {
  return (spec?.criteria || [])
    .slice(0, 4)
    .map((c) => zh
      ? `${c.id}. ${clipText(c.text, 60)}（验证：${clipText(c.check, 55)}）`
      : `${c.id}. ${clipText(c.text, 60)} (verify: ${clipText(c.check, 55)})`)
    .join('\n')
}

function tail(state, domain, queryText, zh, stage) {
  const style = profileHint(state, domain, zh)
  const candidates = routeSkills(state.skillIndex?.skills || [], {
    query: queryText,
    domain,
    stage,
    limit: 4,
    zh,
  }).filter((c) => c.score >= 2).slice(0, 2)
  const skillLine = candidates.length
    ? (zh
      ? `\n技能候选（需要才调用，别硬用）：${candidates.map((c) => c.name).join('、')}`
      : `\nSkill candidates (use only if needed; do not force): ${candidates.map((c) => c.name).join(', ')}`)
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
  harnessText = '',
}) {
  const domain = spec?.domain || detectDomain(queryText || spec?.anchor || '').domain
  const stage = mode === 'contract' || mode === 'clarify' ? 'contract' : 'execute'
  const { style, skillLine } = tail(state, domain, queryText || spec?.anchor || '', zh, stage)
  const harness = String(harnessText || alwaysOnText(seedTree([], zh))).trim()

  if (mode === 'clarify') {
    const list = questions.map((q, i) => `${i + 1}. ${q}`).join('\n')
    if (!zh) {
      return clipText(`[AutoSpec · Ask first]
Some key details of the current task are still unclear. Ask the user the 1–3 questions below in plain language first; do not start working yet. Do not mention this note, and do not ask the user to click any buttons:
${list}

${style}${skillLine}`.trim(), 1500)
    }
    return clipText(`【自动任务协议 · 先问清楚】
当前任务还有关键地方没弄清。请直接用自然语言向用户提出下面 1–3 个问题，先不要动手；不要提及这段提示，不要让用户点任何按钮：
${list}

${style}${skillLine}`.trim(), 1500)
  }

  if (mode === 'contract') {
    if (!zh) {
      const lines = [
        '[AutoSpec · Contract active — start working]',
        `Current task: "${spec.title}" (id=${spec.id})`,
        `User's request: "${clipText(spec.anchor, 100)}"`,
        'Internal acceptance criteria (do not repeat the whole list to the user):',
        criteriaLines(spec, false),
      ]
      if (spec.assumptions?.length) lines.push(`Assumptions: ${clipText(spec.assumptions.join('; '), 120)}`)
      lines.push('')
      lines.push('Working rules (current harness, domain-adopted):')
      lines.push(harness)
      lines.push('')
      lines.push(style + skillLine)
      return clipText(lines.join('\n').trim(), 6000)
    }
    const lines = [
      '【自动任务协议 · 已自动立约，直接开工】',
      `当前任务《${spec.title}》（id=${spec.id}）`,
      `用户原话：「${clipText(spec.anchor, 100)}」`,
      '内部验收清单（不用整段复述给用户）：',
      criteriaLines(spec, true),
    ]
    if (spec.assumptions?.length) lines.push(`假设：${clipText(spec.assumptions.join('；'), 120)}`)
    lines.push('')
    lines.push('工作规则（当前 Harness，已经过领域采纳）：')
    lines.push(harness)
    lines.push('')
    lines.push(style + skillLine)
    return clipText(lines.join('\n').trim(), 6000)
  }

  if (mode === 'repair') {
    if (!zh) {
      return clipText(`[AutoSpec · Continue fixing the current task]
The user is not satisfied with the last result. Original message: "${clipText(feedback, 160)}"
Treat this as feedback on the same task "${spec.title}": fix it, do not start a new task. Ask briefly if a key point is unclear.
Acceptance criteria:
${criteriaLines(spec, false)}

Working rules (current harness):
${harness}

${style}${skillLine}`.trim(), 6000)
    }
    return clipText(`【自动任务协议 · 继续修复当前任务】
用户对上一轮结果不满意，原话：「${clipText(feedback, 160)}」
请把这句话当作对同一个任务《${spec.title}》的反馈继续修复，不要当成新任务。拿不准的关键点先简短问用户。
验收清单：
${criteriaLines(spec, true)}

工作规则（当前 Harness）：
${harness}

${style}${skillLine}`.trim(), 6000)
  }

  const parts = []
  if (style) parts.push(style)
  if (skillLine.trim()) parts.push(skillLine.trim())
  return parts.length ? clipText(parts.join('\n'), 600) : null
}
