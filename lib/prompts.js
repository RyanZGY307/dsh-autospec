// Prompts, strict JSON parsing, validation and local fallbacks.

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

function normalizeStance(value) {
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
  const blindraw = pick(raw, 'blindspots', 'blind_spots', 'blind_spot')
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

const GENERIC_BLINDSPOT = /多沟通|保持耐心|注意细节|具体情况具体分析|视情况而定|加强管理|提高意识|综合考虑|保持灵活|be careful|communicate more|pay attention|it depends|consider all/i

function normalizeBlindspotList(raw, zh) {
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

const LENSES_ZH = ['隐含前提', '边界与空值', '失败路径', '时序与并发', '二阶后果', '利益相关者', '数据与隐私', '成本与规模', '兼容与迁移', '反例', '什么时候不适用', '怎么验证']
const LENSES_EN = ['implicit assumptions', 'boundaries and nulls', 'failure paths', 'timing and concurrency', 'second-order effects', 'stakeholders', 'data and privacy', 'cost and scale', 'compatibility and migration', 'counterexamples', 'when it does not apply', 'how to verify']

function rulesBlock(rulesText, zh) {
  return rulesText ? (zh ? `\n\n必须遵守的偏好规则（由反馈进化而来）：\n${rulesText}` : `\n\nPreference rules that must be followed (evolved from feedback):\n${rulesText}`) : ''
}

function styleBlock(styleHint, zh) {
  return styleHint ? (zh ? `\n\n${styleHint}` : `\n\n${styleHint}`) : ''
}

export function specSystem(zh, rulesText, styleHint) {
  const lens = zh ? LENSES_ZH.join('、') : LENSES_EN.join(', ')
  return zh
    ? `你是「自动规格器」：把用户模糊的需求编译成一份可执行、可验收的任务契约。**如果关键信息明显不足，或者不同理解会导致截然不同的做法或结果，先不要出契约**：只输出 {"clarify":["问题1","问题2"]}（1 到 3 个最关键的问题；不要为客气、确认或低风险的小缺口而问）。信息足够时再出契约；低风险的小缺口写进 assumptions 并直接推进，不要拿来烦用户。${rulesBlock(rulesText, true)}${styleBlock(styleHint, true)}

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
- Write all JSON string values in the same language as the user's request.`
}

export function specUser(zh, text) {
  return zh
    ? `用户的需求原文（可能有模糊表述）：\n"""\n${clipText(text, 800)}\n"""\n\n请编译成任务契约。`
    : `The user's spec (may be vague):\n"""\n${clipText(text, 800)}\n"""\n\nCompile it into a spec contract.`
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
- Write notes in the same language as the task and evidence.`
}

export function reviewUser(zh, payload) {
  return zh
    ? `任务：${clipText(payload.title, 60)}\n验收标准：\n${payload.criteria}\n\n证据列表：\n${payload.evidence || '（无证据）'}\n\n子任务状态：${payload.children || '（无）'}\n\n请逐条判定。`
    : `Spec: ${clipText(payload.title, 60)}\nCriteria:\n${payload.criteria}\n\nEvidence:\n${payload.evidence || '(none)'}\n\nChild specs: ${payload.children || '(none)'}\n\nJudge each criterion.`
}
