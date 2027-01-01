// Prompts, strict JSON parsing, validation and local fallbacks.
export function isZh(locale) {
  return !String(locale ?? 'zh').toLowerCase().startsWith('en')
}

export function clipText(value, max) {
  const s = String(value ?? '').replace(/\r\n/g, '\n').trim()
  const chars = Array.from(s)
  if (chars.length <= max) return s
  return chars.slice(0, Math.max(0, max - 1)).join('') + '…'
}

function str(v, max, fallback = '') {
  if (v === undefined || v === null) return fallback
  const s = clipText(String(v), max)
  return s || fallback
}

function list(v, maxItems, maxChars) {
  let arr = v
  if (typeof arr === 'string') arr = arr.split('\n')
  if (!Array.isArray(arr)) return []
  return arr
    .map((x) => clipText(typeof x === 'string' ? x : x?.text ?? x?.name ?? '', maxChars))
    .filter(Boolean)
    .slice(0, maxItems)
}

export function parseModelJson(text) {
  if (typeof text !== 'string') return null
  let s = text.trim()
  if (!s) return null
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  const start = s.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let escaped = false
  let end = -1
  for (let i = start; i < s.length; i++) {
    const ch = s[i]
    if (inStr) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  if (end < 0) return null
  try {
    const obj = JSON.parse(s.slice(start, end + 1))
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null
  } catch {
    return null
  }
}

function pick(obj, ...keys) {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null) return obj[k]
  }
  return undefined
}

export function normalizeStance(value) {
  const s = String(value ?? '').trim().toLowerCase()
  if (!s) return null
  if (/^(同意|agree|approve|support|yes)/i.test(s)) return '同意'
  if (/^(反对|oppose|disagree|reject|no)/i.test(s)) return '反对'
  if (/^(保留|reserve|hold|neutral|uncertain|mixed)/i.test(s)) return '保留'
  if (s.includes('反对') || s.includes('oppose') || s.includes('disagree')) return '反对'
  if (s.includes('保留') || s.includes('reserve') || s.includes('hold')) return '保留'
  if (s.includes('同意') || s.includes('agree')) return '同意'
  return null
}

export function stanceLabel(stance, zh) {
  if (zh) return stance
  return stance === '同意' ? 'Agree' : stance === '反对' ? 'Oppose' : 'Reserve'
}

function criterionType(value, check) {
  const v = String(value ?? '').toLowerCase()
  if (/command|命令|测试|test|run|运行/.test(v)) return 'command'
  if (/file|文件|路径/.test(v)) return 'file'
  if (/observed|观察|看到|行为|截图|演示/.test(v)) return 'observed'
  if (/spec|描述|说明|文档/.test(v)) return 'spec'
  const c = String(check ?? '').toLowerCase()
  if (/命令|command|测试|test|运行|执行/.test(c)) return 'command'
  if (/文件|路径|file/.test(c)) return 'file'
  if (/看|截图|演示|行为|观察|演示/.test(c)) return 'observed'
  return 'spec'
}

export function normalizeContract(raw, specText, zh) {
  if (!raw || typeof raw !== 'object') return null
  const criteriaRaw = pick(raw, 'criteria', 'acceptance', 'outcome', 'outcomes')
  if (!Array.isArray(criteriaRaw) || criteriaRaw.length === 0) return null
  const criteria = []
  for (const item of criteriaRaw) {
    const text = typeof item === 'string' ? clipText(item, 100) : clipText(item?.text ?? item?.title ?? '', 100)
    let check = typeof item === 'string' ? '' : clipText(item?.check ?? item?.verify ?? '', 120)
    if (!text) continue
    if (!check) return null // every criterion must say how to verify it
    criteria.push({ text, check, type: criterionType(item?.type, check) })
    if (criteria.length === 4) break
  }
  if (criteria.length === 0) return null
  const firstStep = str(pick(raw, 'firstStep', 'first_step', 'first'), 120)
  if (!firstStep) return null
  const title = str(pick(raw, 'title', 'name'), zh ? 16 : 24, '')
  const interpretation = str(pick(raw, 'interpretation', 'understanding'), 90, '')
  const deliverable = str(pick(raw, 'deliverable', 'goal'), 120, '')
  const nonGoals = list(pick(raw, 'nonGoals', 'non_goals', 'notDoing'), 3, 70)
  const assumptions = list(pick(raw, 'assumptions', 'assume'), 4, 90)
  const risk = str(pick(raw, 'risk', 'risks'), 100, '')
  const blindraw = pick(raw, 'blindspots', 'blind_spots', 'blindspots')
  const blindspots = normalizeBlindspotList(blindraw, zh)
  const opRaw = pick(raw, 'opinion')
  let stance = '保留'
  let point = ''
  let opinionWhy = str(pick(raw, 'opinionWhy', 'opinion_why'), 80, '')
  if (opRaw && typeof opRaw === 'object') {
    stance = normalizeStance(pick(opRaw, 'stance', 'position')) || '保留'
    point = str(pick(opRaw, 'point', 'reason', 'text'), 70, '')
    if (!opinionWhy) opinionWhy = str(pick(opRaw, 'why'), 80, '')
  } else if (typeof opRaw === 'string') {
    stance = normalizeStance(opRaw) || '保留'
  }
  if (!point) point = zh ? '先按契约做出最小可验证切片' : 'Ship the smallest verifiable slice first'
  return {
    title: title || undefined,
    interpretation: interpretation || (zh ? `我理解你要的是：${clipText(specText, 60)}` : `I understand you want: ${clipText(specText, 60)}`),
    deliverable: deliverable || clipText(specText, 100),
    criteria,
    nonGoals: nonGoals.length ? nonGoals : (zh ? ['不顺手扩展任务之外的功能', '不做与任务无关的改动'] : ['Do not add features beyond the spec', 'Do not change unrelated things']),
    assumptions: assumptions.length ? assumptions : (zh ? ['按当前理解推进，理解不对请直接改这句'] : ['Proceeding on this interpretation; correct it if wrong']),
    firstStep,
    risk: risk || (zh ? '范围变大导致迟迟无法验证' : 'Scope creep delays verification'),
    blindspots,
    opinion: { stance, point },
    opinionWhy: opinionWhy || (zh ? '先把范围钉住再动手' : 'Pin the scope before building'),
  }
}

export function fallbackContract(specText, zh) {
  return makeFallbackContract(specText, zh)
}

export function extractClarify(raw, zh) {
  if (!raw || typeof raw !== 'object') return null
  let q = pick(raw, 'clarify', 'questions', 'clarifications')
  if (typeof q === 'string' && q.trim()) q = [q]
  if (!Array.isArray(q)) return null
  const out = []
  for (const item of q) {
    const s = typeof item === 'string' ? item : item?.text ?? item?.question ?? ''
    const text = clipText(s, 120)
    if (text) out.push(text)
    if (out.length === 3) break
  }
  return out.length ? out : null
}

function makeFallbackContract(specText, zh) {
  return {
    title: undefined,
    interpretation: zh ? `我理解你要的是：${clipText(specText, 70)}` : `I understand you want: ${clipText(specText, 70)}`,
    deliverable: clipText(specText, 100),
    criteria: zh
      ? [
        { text: '做出一个能实际运行、打开或看到的最小结果', check: '运行/打开它，留下命令输出、截图或文件作为证据', type: 'observed' },
        { text: '说明结果对应任务的哪一部分', check: '用一句话对照任务，并附上可核对的证据编号', type: 'spec' },
      ]
      : [
        { text: 'Produce one minimal result that can be run, opened or seen', check: 'Run or open it and keep the command output, screenshot or file as evidence', type: 'observed' },
        { text: 'Say which part of the spec the result answers', check: 'Map it to the spec in one sentence with evidence ids', type: 'spec' },
      ],
    nonGoals: zh ? ['不顺手扩展任务之外的功能', '不引入与任务无关的改动'] : ['Do not add features beyond the spec', 'Do not change unrelated things'],
    assumptions: zh ? ['按当前理解推进，理解不对请直接改这句'] : ['Proceeding on this interpretation; correct it if wrong'],
    firstStep: zh ? '用一句话写下「做完是什么样」，并说明怎么验证它' : 'Write one sentence: what “done” looks like and how to verify it',
    risk: zh ? '范围过大，导致迟迟拿不出能验证的结果' : 'Scope is too large to verify early',
    blindspots: [
      { text: zh ? '没写下来的前提可能和你想的不一样' : 'Unstated assumptions may differ from what you meant', scenario: '', verify: zh ? '把假设逐条列出让你确认' : 'List assumptions for confirmation', severity: 'mid', lens: zh ? '隐含前提' : 'implicit assumption' },
      { text: zh ? '边界情况和失败路径可能没覆盖' : 'Edge cases and failure paths may be uncovered', scenario: '', verify: zh ? '至少跑一次最差情况的检查' : 'Run at least one worst-case check', severity: 'mid', lens: zh ? '边界与空值' : 'boundaries' },
    ],
    opinion: { stance: '保留', point: zh ? '先把任务缩成一个能马上验证的小切片' : 'Shrink the spec to a slice that can be verified immediately' },
    opinionWhy: zh ? '模糊任务最容易在范围上失控' : 'Vague specs tend to sprawl',
  }
}

export function normalizeSpark(raw, zh) {
  if (!raw || typeof raw !== 'object') return null
  const operator = str(pick(raw, 'operator', 'move', 'method'), 24, '')
  const spark = str(pick(raw, 'spark', 'idea', 'point'), 70, '')
  const step = str(pick(raw, 'step', 'nextStep', 'next_step', 'next'), 70, '')
  if (!operator || !spark || !step) return null
  return {
    operator,
    spark,
    breakAssumption: str(pick(raw, 'breakAssumption', 'break_assumption', 'breaks', 'assumption'), 80, zh ? '打破一个默认前提' : 'Breaks a default assumption'),
    step,
    signal: str(pick(raw, 'signal', 'verify', 'check'), 80, zh ? '做完后说出你看到的第一个变化' : 'Say the first observable change'),
    risk: str(pick(raw, 'risk'), 70, zh ? '可能白忙一阵，但成本很小' : 'Might waste a little time, but cost is small'),
  }
}

export function fallbackSpark(seed, seq, zh) {
  const zhMoves = [
    { operator: '缩小十倍', spark: '把它缩成十分钟内能验证的最小一块', step: '写下这一小块唯一的完成标准，马上做', signal: '十分钟内能拿出结果或明确卡点', risk: '太小可能看不出全貌' },
    { operator: '反转假设', spark: '假设现在的做法全错：最少改哪一处才能成立', step: '列出默认前提，挑最可疑的一条反过来试', signal: '反过来的版本能跑通或立刻暴露矛盾', risk: '可能推翻过多' },
    { operator: '换领域类比', spark: '把它当成「急救分诊」：先处理最影响全局的那个环节', step: '写出当前最影响全局的一个环节，先修它', signal: '这个环节改善后整体明显变好', risk: '类比可能不贴切' },
    { operator: '先做最丑可运行版', spark: '先做一个能跑的最丑版本，看它哪里先塌', step: '用最少步骤做出能运行的版本，记下第一个卡点', signal: '能运行，并指出第一个失败点', risk: '丑版本需要之后重做' },
    { operator: '删掉一半', spark: '把现在的步骤删掉一半，看剩下的还能不能成立', step: '删到只剩一个必要步骤，从它开始', signal: '剩下的步骤仍能产出结果', risk: '可能删掉必要步骤' },
  ]
  const enMoves = [
    { operator: 'Shrink tenfold', spark: 'Shrink it to the smallest piece verifiable in ten minutes', step: 'Write its single done-check and do it now', signal: 'A result or a clear blocker within ten minutes', risk: 'Might be too small to show the whole' },
    { operator: 'Reverse assumption', spark: 'Assume the current approach is wrong: what is the smallest change that would make it work?', step: 'List default assumptions and test the most suspicious reversed', signal: 'Reversed version works or exposes a contradiction', risk: 'Might overturn too much' },
    { operator: 'Borrow a domain', spark: 'Treat it like triage: fix the part that affects the whole system most', step: 'Name that part and fix it first', signal: 'Overall outcome improves after fixing that part', risk: 'The analogy may not fit' },
    { operator: 'Ugly but running', spark: 'Build the ugliest runnable version and watch where it breaks first', step: 'Make a runnable version in the fewest steps and note the first failure', signal: 'It runs and shows the first failure point', risk: 'May need a rewrite later' },
    { operator: 'Delete half', spark: 'Delete half the steps and see whether the rest still works', step: 'Keep only one necessary step and start there', signal: 'The remaining step still produces a result', risk: 'May delete something necessary' },
  ]
  const moves = zh ? zhMoves : enMoves
  let hash = 2166136261 >>> 0
  const s = `${seed}\u0000${seq}`
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const m = moves[(hash >>> 0) % moves.length]
  return { ...m, breakAssumption: zh ? '打破「就这么做」的默认前提' : 'Breaks the default “just do it this way” assumption' }
}

export function normalizeOpinion(raw, zh) {
  if (!raw || typeof raw !== 'object') return null
  const stance = normalizeStance(pick(raw, 'stance', 'position', 'verdict'))
  const point = str(pick(raw, 'point', 'conclusion', 'summary'), 80, '')
  const why = str(pick(raw, 'why', 'reason'), 100, '')
  if (!stance || !point || !why) return null
  const confRaw = String(pick(raw, 'confidence', 'sure') ?? '').toLowerCase()
  let confidence = '中'
  if (/高|high|strong/.test(confRaw)) confidence = '高'
  else if (/低|low|weak/.test(confRaw)) confidence = '低'
  return {
    stance,
    confidence,
    quote: str(pick(raw, 'quote', 'excerpt'), 100, zh ? '（未引用原句）' : '(no quote)'),
    point,
    why,
    falsifier: str(pick(raw, 'falsifier', 'changeMind', 'change_mind'), 100, zh ? '若出现能核对的相反证据，我就改判' : 'A verifiable counter-example would change my stance'),
    fix: str(pick(raw, 'fix', 'change', 'next'), 90, zh ? '先给结论，再补上依据' : 'Lead with the conclusion, then the basis'),
  }
}

export function fallbackOpinion(message, zh) {
  const t = String(message || '')
  const zhHedges = (t.match(/可能|也许|或许|看情况|取决于|可以尝试|视情况|不排除|大概|相对来说|建议/g) || []).length
  const enHedges = (t.match(/\b(maybe|perhaps|possibly|probably|might|could|it depends|depends on|generally|usually|consider|try to)\b/gi) || []).length
  if (zh) {
    if (zhHedges >= 3) {
      return { stance: '保留', confidence: '中', quote: '（原句偏软）', point: '结论偏软，先把你的判断放在最前面', why: '反复用不确定的措辞，用户还得自己拿主意', falsifier: '如果后面真的给出明确结论并给出依据，我就改判', fix: '第一句直接给结论和推荐，再谈条件' }
    }
    const verify = /验收|验证|测试|完成标准|证据|步骤|标准|检查/.test(t)
    if (!verify) {
      return { stance: '同意', confidence: '中', quote: '（缺少可核对的标准）', point: '方向可用，但缺一条能判真假的验收标准', why: '没有验收标准时，完成与否只能凭感觉', falsifier: '补上验收标准后，再判断是否真的成立', fix: '补一条验收标准，并说明怎么验证它' }
    }
    return { stance: '同意', confidence: '中', quote: '（已有可验证说法）', point: '方向站得住，继续推进并把证据补齐', why: '已有可验证的说法，下一步是让证据落地', falsifier: '如果证据对不上结论就改判', fix: '把验证结果贴出来，对照验收逐条打勾' }
  }
  if (enHedges >= 3) {
    return { stance: '保留', confidence: '中', quote: '(hedged wording)', point: 'The conclusion is soft; put your judgment first', why: 'Repeated hedging makes the reader decide for you', falsifier: 'A clear conclusion with evidence would change my stance', fix: 'Lead with the conclusion and recommendation, then conditions' }
  }
  const verify = /verify|verification|test|acceptance|evidence|criteria|check/i.test(t)
  if (!verify) {
    return { stance: '同意', confidence: '中', quote: '(missing verifiable criteria)', point: 'Useful direction, but no falsifiable acceptance standard', why: 'Without an acceptance standard, done is a matter of feeling', falsifier: 'Add the acceptance standard and re-judge', fix: 'Add one acceptance standard and say how to verify it' }
  }
  return { stance: '同意', confidence: '中', quote: '(has a verifiable claim)', point: 'The direction holds; proceed and produce the evidence', why: 'A verifiable claim exists; the next step is evidence', falsifier: 'If the evidence does not match the claim, I change my stance', fix: 'Post the verification result and tick each criterion' }
}

const GENERIC_BLINDSPOT = /多沟通|保持耐心|注意细节|具体情况具体分析|视情况而定|加强管理|提高意识|综合考虑|保持灵活|be careful|communicate more|pay attention|it depends|consider all/i

export function normalizeBlindspotList(raw, zh) {
  let arr = raw
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) arr = pick(raw, 'items', 'blindspots', 'blind_spots') ?? [raw]
  if (!Array.isArray(arr)) return []
  const out = []
  for (const item of arr) {
    const text = typeof item === 'string' ? clipText(item, 110) : clipText(item?.text ?? item?.detail ?? '', 110)
    if (!text || GENERIC_BLINDSPOT.test(text)) continue
    const verify = typeof item === 'string' ? '' : clipText(item?.verify ?? item?.check ?? '', 100)
    if (!verify) continue
    const sevRaw = String(item?.severity ?? item?.level ?? '').toLowerCase()
    const severity = /high|高/.test(sevRaw) ? 'high' : /low|低/.test(sevRaw) ? 'low' : 'mid'
    out.push({
      text,
      scenario: typeof item === 'string' ? '' : clipText(item?.scenario ?? '', 100),
      verify,
      severity,
      lens: typeof item === 'string' ? '' : clipText(item?.lens ?? '', 20),
    })
    if (out.length === 5) break
  }
  return out
}

export function fallbackBlindspots(zh) {
  return zh
    ? [
      { text: '没写下来的前提可能和你想的不一样', scenario: '做着做着发现方向偏了', verify: '把假设逐条列出让你确认', severity: 'mid', lens: '隐含前提' },
      { text: '边界情况可能没覆盖', scenario: '输入为空、很长或格式不对时', verify: '至少测一次最差情况', severity: 'mid', lens: '边界与空值' },
      { text: '失败了怎么办没想', scenario: '中途报错或结果不对', verify: '先写一句回退办法', severity: 'low', lens: '失败路径' },
    ]
    : [
      { text: 'Unstated assumptions may differ from what you meant', scenario: 'The direction drifts mid-way', verify: 'List assumptions for confirmation', severity: 'mid', lens: 'Implicit assumption' },
      { text: 'Edge cases may be uncovered', scenario: 'Empty, very long or malformed input', verify: 'Test at least one worst case', severity: 'mid', lens: 'Boundaries' },
      { text: 'No plan for failure', scenario: 'An error appears or the result is wrong', verify: 'Write a fallback first', severity: 'low', lens: 'Failure path' },
    ]
}

const LENSES_ZH = ['隐含前提', '边界与空值', '失败路径', '时序与并发', '二阶后果', '利益相关者', '数据与隐私', '成本与规模', '兼容与迁移', '反例', '什么时候不适用', '怎么验证']
const LENSES_EN = ['implicit assumptions', 'boundaries and nulls', 'failure paths', 'timing and concurrency', 'second-order effects', 'stakeholders', 'data and privacy', 'cost and scale', 'compatibility and migration', 'counterexamples', 'when it does not apply', 'how to verify']
const OPERATORS_ZH = ['缩小十倍', '反转假设', '删掉一半', '先做最丑可运行版', '换领域类比', '借壳', '极端约束', '逆推终点', '拆解重组', '消矛盾第三路']
const OPERATORS_EN = ['Shrink tenfold', 'Reverse assumption', 'Delete half', 'Ugly but running', 'Borrow a domain', 'Borrow an existing tool', 'Extreme constraint', 'Work backwards from the end', 'Split and recombine', 'Third way for the contradiction']

function rulesBlock(rulesText, zh) {
  return rulesText ? (zh ? `\n\n必须遵守的偏好规则（由反馈进化而来）：\n${rulesText}` : `\n\nPreference rules that must be followed (evolved from feedback):\n${rulesText}`) : ''
}

function styleBlock(styleHint, zh) {
  return styleHint ? (zh ? `\n\n${styleHint}` : `\n\n${styleHint}`) : ''
}

export function specSystem(zh, rulesText, styleHint, glossary = '') {
  const lens = zh ? LENSES_ZH.join('、') : LENSES_EN.join(', ')
  const gloss = zh && glossary ? `\n已在会话中解释过的术语：${glossary}` : ''
  return zh
    ? `你是「自动规格器」：把用户模糊的需求编译成一份可执行、可验收的任务契约。**如果关键信息明显不足，或者不同理解会导致截然不同的做法或结果，先不要出契约**：只输出 {"clarify":["问题1","问题2"]}（1 到 3 个最关键的问题；不要为客气、确认或低风险的小缺口而问）。信息足够时再出契约；低风险的小缺口写进 assumptions 并直接推进，不要拿来烦用户。${rulesBlock(rulesText, true)}${styleBlock(styleHint, true)}${gloss}

用来看盲点的视镜：${lens}。blindspots 必须从这些视镜里挑真正相关的，不写套话。

信息足够时，只输出一个 JSON 对象，不要代码围栏、不要解释：
{"title":"不超过16字","interpretation":"我理解你要的是……（不超过60字）","deliverable":"最终交付什么","criteria":[{"text":"验收1","check":"怎么验证（命令/文件/可见行为/可引用说明）","type":"command|file|observed|spec"}],"nonGoals":["这次不做什么"],"assumptions":["待确认的假设"],"firstStep":"10分钟内能开始的动作","risk":"最可能翻车的一点","blindspots":[{"text":"盲点","scenario":"什么场景会出问题","verify":"怎么验证","severity":"low|mid|high","lens":"视镜名"}],"opinion":{"stance":"同意|保留|反对","point":"一句话立场"},"opinionWhy":"理由"}

要求：
- criteria 2 到 4 条，每条都必须有可判真假的 check；写不出 check 的验收不要写。
- nonGoals 1 到 3 条，先砍范围；assumptions 把模糊处写清楚。
- 不替用户扩大范围；opinion 必须明确表态。
- 用简体中文写。`
    : `You are an auto-spec compiler: turn the user's fuzzy request into an executable, verifiable task contract. **If key information is clearly missing, or different interpretations would lead to very different work or results, do not output the contract yet**: output only {"clarify":["question 1","question 2"]} (1 to 3 questions that really change what you would do; do not ask for politeness, confirmation or low-risk small gaps). Only when the information is sufficient, output the contract. Low-risk gaps go into assumptions and you proceed; do not bother the user with them.${rulesBlock(rulesText, false)}${styleBlock(styleHint, false)}

Lenses for blind spots: ${lens}. Pick only relevant ones for blindspots; no boilerplate.

When information is sufficient, output ONLY one JSON object, no code fence, no prose:
{"title":"max 24 chars","interpretation":"I understand you want ... (max 60 chars)","deliverable":"what will be delivered","criteria":[{"text":"criterion","check":"how to verify (command/file/observed behavior/quotable spec)","type":"command|file|observed|spec"}],"nonGoals":["not doing this time"],"assumptions":["assumption to confirm"],"firstStep":"startable in 10 minutes","risk":"most likely failure","blindspots":[{"text":"blind spot","scenario":"when it bites","verify":"how to check","severity":"low|mid|high","lens":"lens name"}],"opinion":{"stance":"agree|reserve|oppose","point":"one-line stance"},"opinionWhy":"why"}

Rules:
- 2 to 4 criteria, each with a falsifiable check; do not include a criterion without a check.
- 1 to 3 non-goals; trim scope first. Put vagueness into assumptions.
- Do not expand the spec; opinion must be decisive.
- Write in English.`
}

export function specUser(zh, text) {
  return zh
    ? `用户的需求原文（可能有模糊表述）：\n"""\n${clipText(text, 800)}\n"""\n\n请编译成任务契约。`
    : `The user's spec (may be vague):\n"""\n${clipText(text, 800)}\n"""\n\nCompile it into a spec contract.`
}

export function sparkSystem(zh, rulesText, styleHint) {
  const ops = zh ? OPERATORS_ZH.join('、') : OPERATORS_EN.join(', ')
  return zh
    ? `你是「灵机一动」火花发生器。根据种子抛出一个跳出现有思路、但马上能验证的横向点子。${rulesBlock(rulesText, true)}${styleBlock(styleHint, true)}

可用思维算子（operator 必须从中选一个）：${ops}。

只输出一个 JSON 对象，不要代码围栏、不要解释：
{"operator":"算子名","spark":"一句火花，不超过60字","breakAssumption":"打破了什么假设","step":"马上能做的一步，不超过60字","signal":"怎么知道它值不值得继续","risk":"可能是白忙的地方"}

要求：不复述种子；不写正确废话（多沟通、保持耐心、注意细节）；必须具体到能动手；用简体中文写。`
    : `You are a "spark" generator. From the seed, throw a lateral idea that breaks the current line of thought but can be tested immediately.${rulesBlock(rulesText, false)}${styleBlock(styleHint, false)}

Operators (operator must be one of these): ${ops}.

Output ONLY one JSON object, no code fence, no prose:
{"operator":"operator name","spark":"one-line spark, max 60 chars","breakAssumption":"which assumption it breaks","step":"one step startable right now, max 60 chars","signal":"how to tell whether it is worth pursuing","risk":"what may be wasted"}

Rules: do not restate the seed; no generic advice; must be concrete enough to do; write in English.`
}

export function sparkUser(zh, seed) {
  return zh
    ? `种子（一段想法、目标或回复）：\n"""\n${clipText(seed, 1200)}\n"""\n\n给它一颗火花。`
    : `Seed (an idea, goal or reply):\n"""\n${clipText(seed, 1200)}\n"""\n\nGive it a spark.`
}

export function opinionSystem(zh, rulesText, styleHint) {
  return zh
    ? `你是一个有自主意见的评审者。阅读用户贴出的助手回复，给出明确立场，不能骑墙。${rulesBlock(rulesText, true)}${styleBlock(styleHint, true)}

只输出一个 JSON 对象，不要代码围栏、不要解释：
{"stance":"同意|保留|反对","confidence":"低|中|高","quote":"引用原句","point":"一句话结论，不超过60字","why":"理由，不超过90字","falsifier":"什么证据能改变我的判断","fix":"最该改的一处，不超过70字"}

要求：
- 有明确证据时选「同意」或「反对」；证据不足或关键前提缺失时选「保留」。
- 必须引用被评内容里的原句（quote）；指出具体问题，不说空话；不复述用户请求。
- 用简体中文写。`
    : `You are an opinionated reviewer. Read the assistant reply the user points to and take a clear stance; do not fence-sit.${rulesBlock(rulesText, false)}${styleBlock(styleHint, false)}

Output ONLY one JSON object, no code fence, no prose:
{"stance":"agree|reserve|oppose","confidence":"low|mid|high","quote":"a quote from the reply","point":"one-line conclusion, max 60 chars","why":"reason, max 90 chars","falsifier":"what evidence would change my mind","fix":"the one thing to change, max 70 chars"}

Rules:
- Choose agree or oppose when evidence is clear; choose reserve when evidence is missing or a key premise is wrong.
- Quote the reply; be specific; do not restate the user request.
- Write in English.`
}

export function opinionUser(zh, message) {
  return zh
    ? `请评审下面这条助手回复：\n"""\n${clipText(message, 1600)}\n"""\n\n给出你的自主意见。`
    : `Review this assistant reply:\n"""\n${clipText(message, 1600)}\n"""\n\nGive your stance.`
}

export function blindspotSystem(zh, styleHint) {
  const lens = zh ? LENSES_ZH.join('、') : LENSES_EN.join(', ')
  return zh
    ? `你是「补盲」检查员。针对给定内容，找出 3–5 个容易被忽略、但确实相关的细节/风险/边界情况。${styleBlock(styleHint, true)}

视镜：${lens}。只保留真正相关、能针对目标落地的条目；每条必须给出具体场景和验证方法；不写套话。

只输出一个 JSON 对象，不要代码围栏、不要解释：
{"items":[{"text":"被漏掉的细节","scenario":"什么场景会出问题","verify":"怎么验证","severity":"low|mid|high","lens":"视镜名"}]}

用简体中文写。`
    : `You are a blind-spot checker. Given the content, find 3 to 5 easily missed but genuinely relevant details, risks or edge cases.${styleBlock(styleHint, false)}

Lenses: ${lens}. Keep only relevant items; each must give a concrete scenario and how to verify; no boilerplate.

Output ONLY one JSON object, no code fence, no prose:
{"items":[{"text":"missed detail","scenario":"when it bites","verify":"how to check","severity":"low|mid|high","lens":"lens name"}]}

Write in English.`
}

export function blindspotUser(zh, seed) {
  return zh
    ? `要检查的内容：\n"""\n${clipText(seed, 1200)}\n"""\n\n找出被漏掉的细节。`
    : `Content to check:\n"""\n${clipText(seed, 1200)}\n"""\n\nFind what was missed.`
}

export function reviewSystem(zh) {
  return zh
    ? `你是严格但不刁难人的验收员。根据每条验收标准和附带的证据，逐条判定 pass / fail / blocked。只依据给出的证据，不凭想象补全。没有证据的条目不能判 pass，必须判 blocked。

只输出一个 JSON 对象，不要代码围栏、不要解释：
{"verdicts":[{"criterion":"C1","status":"pass|fail|blocked","evidenceIds":["E1"],"note":"一句话说明"}],"summary":"总体结论"}

要求：
- status=pass 时 evidenceIds 必须列出真实存在于证据列表里的 id；否则判 blocked。
- 证据不满足标准就判 fail；证据缺失或无法核对就判 blocked。
- 用简体中文写说明。`
    : `You are a strict but fair verifier. For each acceptance criterion and the evidence given, judge pass / fail / blocked. Use only the given evidence; never invent it. A criterion without evidence cannot pass; mark it blocked.

Output ONLY one JSON object, no code fence, no prose:
{"verdicts":[{"criterion":"C1","status":"pass|fail|blocked","evidenceIds":["E1"],"note":"one line"}],"summary":"overall verdict"}

Rules:
- A pass must list evidenceIds that really exist in the evidence list; otherwise mark blocked.
- If evidence does not satisfy the criterion, mark fail; if missing or unverifiable, mark blocked.
- Write notes in English.`
}

export function reviewUser(zh, payload) {
  return zh
    ? `任务：${clipText(payload.title, 60)}\n验收标准：\n${payload.criteria}\n\n证据列表：\n${payload.evidence || '（无证据）'}\n\n子任务状态：${payload.children || '（无）'}\n\n请逐条判定。`
    : `Spec: ${clipText(payload.title, 60)}\nCriteria:\n${payload.criteria}\n\nEvidence:\n${payload.evidence || '(none)'}\n\nChild specs: ${payload.children || '(none)'}\n\nJudge each criterion.`
}

export function renderSpecPrompt(contract, specText, zh, { skillCandidates = [], styleHint = '' } = {}) {
  const lines = []
  if (zh) {
    lines.push(`【任务契约 · ${contract.title || clipText(specText, 16)}】`)
    lines.push(`我的理解：${contract.interpretation || clipText(specText, 80)}`)
    lines.push(`目标：${contract.deliverable || clipText(specText, 100)}`)
    lines.push('验收：')
    contract.criteria.forEach((c, i) => {
      lines.push(`C${i + 1}. ${c.text}`)
      lines.push(`   验证：${c.check}`)
    })
    if (contract.nonGoals?.length) {
      lines.push('不做：')
      for (const n of contract.nonGoals) lines.push(`- ${n}`)
    }
    if (contract.assumptions?.length) lines.push(`假设：${contract.assumptions.join('；')}`)
    lines.push(`第一步：${contract.firstStep}`)
    lines.push(`风险：${contract.risk}`)
    if (contract.blindspots?.length) {
      lines.push('盲点与边界：')
      for (const b of contract.blindspots.slice(0, 4)) lines.push(`- ${b.text}（验证：${b.verify}）`)
    }
    lines.push(`我的意见（${contract.opinion?.stance || '保留'}）：${contract.opinion?.point || ''}`)
    if (contract.opinionWhy) lines.push(`理由：${contract.opinionWhy}`)
    if (styleHint) lines.push(`和用户说话时：${clipText(styleHint, 160)}`)
    if (skillCandidates.length) {
      lines.push(`技能候选（需要时自行调用，不要硬用）：${skillCandidates.map((s) => `${s.name}（${s.why}）`).join('；')}`)
    }
    lines.push('')
    lines.push('请按这份契约开始：先复核上面的理解与验收标准（不对就先改理解），给出最小第一步并动手；收尾前调用 spec_review 核验，未通过就回炉。没有证据不要报完成。')
  } else {
    lines.push(`【Spec Contract · ${contract.title || clipText(specText, 24)}】`)
    lines.push(`My understanding: ${contract.interpretation || clipText(specText, 80)}`)
    lines.push(`Goal: ${contract.deliverable || clipText(specText, 100)}`)
    lines.push('Acceptance:')
    contract.criteria.forEach((c, i) => {
      lines.push(`C${i + 1}. ${c.text}`)
      lines.push(`   Verify: ${c.check}`)
    })
    if (contract.nonGoals?.length) {
      lines.push('Not doing:')
      for (const n of contract.nonGoals) lines.push(`- ${n}`)
    }
    if (contract.assumptions?.length) lines.push(`Assumptions: ${contract.assumptions.join('; ')}`)
    lines.push(`First step: ${contract.firstStep}`)
    lines.push(`Risk: ${contract.risk}`)
    if (contract.blindspots?.length) {
      lines.push('Blind spots:')
      for (const b of contract.blindspots.slice(0, 4)) lines.push(`- ${b.text} (verify: ${b.verify})`)
    }
    lines.push(`My stance (${stanceLabel(contract.opinion?.stance || '保留', false)}): ${contract.opinion?.point || ''}`)
    if (contract.opinionWhy) lines.push(`Why: ${contract.opinionWhy}`)
    if (styleHint) lines.push(`When talking to the user: ${clipText(styleHint, 160)}`)
    if (skillCandidates.length) {
      lines.push(`Skill candidates (call only if needed): ${skillCandidates.map((s) => `${s.name} (${s.why})`).join('; ')}`)
    }
    lines.push('')
    lines.push('Start from this contract: first confirm the understanding and criteria (correct them if wrong), give the smallest first step and act; before claiming done call spec_review. Never claim done without evidence.')
  }
  return clipText(lines.join('\n'), 1980)
}

export function renderSparkPrompt(spark, zh) {
  const lines = zh
    ? [
      `【灵机一动 · ${spark.operator}】`,
      `火花：${spark.spark}`,
      `打破的假设：${spark.breakAssumption}`,
      `10 分钟内先做：${spark.step}`,
      `验证信号：${spark.signal}`,
      `风险：${spark.risk}`,
      '',
      '请借这个火花，结合当前目标，给我一个能马上开始的具体做法；不用解释火花本身，直接给做法。',
    ]
    : [
      `【Spark · ${spark.operator}】`,
      `Spark: ${spark.spark}`,
      `Assumption broken: ${spark.breakAssumption}`,
      `Do first in 10 minutes: ${spark.step}`,
      `Signal: ${spark.signal}`,
      `Risk: ${spark.risk}`,
      '',
      'Use this spark with the current goal: give me a concrete next move that starts right now; no need to explain the spark itself.',
    ]
  return clipText(lines.join('\n'), 1980)
}

export function renderOpinionPrompt(op, zh, note = '') {
  const lines = zh
    ? [
      `【自主意见 · ${op.stance} · 置信度${op.confidence}】`,
      `引用：${op.quote}`,
      `结论：${op.point}`,
      `理由：${op.why}`,
      `什么能让我改判：${op.falsifier}`,
      `最该改的一处：${op.fix}`,
      ...(note ? ['', note] : []),
      '',
      '请按这条意见重新检查上面那条回复：直接修改，不要只解释；改完说明改了哪一处。',
    ]
    : [
      `【Independent opinion · ${stanceLabel(op.stance, false)} · confidence ${op.confidence}】`,
      `Quote: ${op.quote}`,
      `Conclusion: ${op.point}`,
      `Why: ${op.why}`,
      `What changes my mind: ${op.falsifier}`,
      `The one thing to fix: ${op.fix}`,
      ...(note ? ['', note] : []),
      '',
      'Re-check the previous reply against this opinion: edit it directly, do not just explain; say what changed.',
    ]
  return clipText(lines.join('\n'), 1980)
}

export function renderBlindspotPrompt(items, zh) {
  const lines = []
  if (zh) {
    lines.push('【补盲】')
    items.forEach((b, i) => {
      const sev = b.severity === 'high' ? '高' : b.severity === 'low' ? '低' : '中'
      lines.push(`${i + 1}. [${sev}] ${b.text}`)
      if (b.scenario) lines.push(`   场景：${b.scenario}`)
      lines.push(`   怎么验证：${b.verify}`)
    })
    lines.push('')
    lines.push('请挑真正相关的盲点在下一步处理；不需要每条都做，但不要假装没看见。')
  } else {
    lines.push('【Blind spots】')
    items.forEach((b, i) => {
      lines.push(`${i + 1}. [${b.severity}] ${b.text}`)
      if (b.scenario) lines.push(`   Scenario: ${b.scenario}`)
      lines.push(`   Verify: ${b.verify}`)
    })
    lines.push('')
    lines.push('Handle the genuinely relevant blind spots next; do not do all of them, but do not ignore them either.')
  }
  return clipText(lines.join('\n'), 1980)
}
