// Domain knowledge profile. Unknown domains default to novice (level 0).
export const LEVELS = ['新手', '入门', '熟悉', '熟练', '专家']
export const LEVELS_EN = ['Novice', 'Beginner', 'Familiar', 'Proficient', 'Expert']
export const DEFAULT_DOMAIN = '通用'

export function defaultProfile() {
  return { domains: {}, glossary: [] }
}

export function levelName(level, zh) {
  const i = Math.max(0, Math.min(4, Math.trunc(Number(level) || 0)))
  return zh ? LEVELS[i] : LEVELS_EN[i]
}

export function domainParts(domain) {
  return String(domain || '').split('/').filter(Boolean)
}

export function getLevelEntry(state, domain) {
  const domains = state?.profile?.domains || {}
  const parts = domainParts(domain)
  for (let i = parts.length; i >= 1; i--) {
    const key = parts.slice(0, i).join('/')
    if (domains[key]) return domains[key]
  }
  return null
}

export function getLevel(state, domain) {
  const entry = getLevelEntry(state, domain)
  return entry ? entry.level : 0
}

export function levelForDomain(state, domain) {
  const entry = getLevelEntry(state, domain)
  return { level: entry ? entry.level : 0, matchedDomain: entry?.domain || null }
}

const DOMAIN_KEYWORDS = {
  '编程': ['代码', '编程', '函数', '报错', 'bug', 'api', '接口', '编译', '脚本', '程序'],
  '编程/前端': ['前端', 'html', 'css', 'javascript', 'typescript', 'react', 'vue', '页面', '样式', 'dom', '浏览器'],
  '编程/后端': ['后端', '服务器', '数据库', '微服务', 'sql', 'redis', 'nginx', '部署', 'docker', '接口'],
  '编程/Android': ['android', '安卓', 'apk', 'kotlin', 'gradle', 'adb', '手机应用', 'android studio'],
  '编程/Python': ['python', 'pip', 'pandas', 'numpy', 'django', 'flask', 'py'],
  'AI/机器学习': ['ai', '模型', '机器学习', '深度学习', '神经网络', 'llm', 'token', '训练', '微调', '提示词', 'agent'],
  '设计': ['设计', '配色', '排版', 'ui', 'ux', '图标', '界面', '视觉', '字体', 'logo'],
  '写作': ['写作', '文案', '文章', '小说', '标题', '段落', '润色', '校对'],
  '视频剪辑': ['剪辑', '视频', '字幕', '转场', '剪映', 'ffmpeg', '特效', '配音'],
  '摄影': ['摄影', '相机', '光圈', '快门', 'iso', '构图', '曝光', '镜头'],
  '游戏开发': ['游戏', 'godot', 'unity', '关卡', '玩家', '帧率', '物理引擎'],
  '金融': ['股票', '基金', '理财', '利率', '汇率', '投资', '贷款', '财报', '估值', '加密'],
  '医疗': ['症状', '医生', '药物', '剂量', '诊断', '治疗', '疾病', '医院', '用药'],
  '法律': ['合同', '法律', '法规', '诉讼', '律师', '条款', '侵权', '版权'],
  '健身': ['健身', '训练', '肌肉', '有氧', '蛋白质', '体脂', '拉伸', '深蹲'],
  '厨艺': ['菜谱', '烹饪', '食材', '调味', '火候', '炒菜', '烤箱'],
  '教育': ['学习', '课程', '考试', '教学', '练习', '知识点', '作业'],
  '硬件/电子': ['电路', '芯片', '单片机', '电压', '电流', '焊接', 'pcb', 'arduino', '传感器'],
  '系统/运维': ['linux', 'shell', '服务', '日志', '进程', '权限', 'systemd', '服务器'],
  '科学': ['物理', '化学', '生物', '数学', '实验', '公式', '定理', '量子'],
}

export function detectDomain(text) {
  const s = String(text || '').toLowerCase()
  let best = { domain: DEFAULT_DOMAIN, score: 0 }
  for (const [domain, words] of Object.entries(DOMAIN_KEYWORDS)) {
    let score = 0
    for (const w of words) if (s.includes(w.toLowerCase())) score += 1
    if (score === 0) continue
    if (score > best.score || (score === best.score && domain.length > best.domain.length)) {
      best = { domain, score }
    }
  }
  return best
}

const ADV_TERMS = {
  '编程': ['闭包', '异步', '并发', '序列化', '类型系统', '依赖注入', '内存泄漏', '事务', '索引', '中间件', '幂等', '死锁', '递归', '垃圾回收', '多线程', '协程'],
  '编程/Android': ['binder', 'zygote', 'kotlin', 'gradle', 'intent', 'activity', 'lifecycle', 'adb'],
  '编程/前端': ['虚拟dom', '响应式', '状态管理', 'ssr', 'tree shaking', 'css变量'],
  '编程/后端': ['幂等', '事务', '消息队列', '缓存穿透', '负载均衡', '分库分表', '一致性', 'rpc'],
  '编程/Python': ['生成器', '装饰器', 'gil', '虚拟环境', '类型注解', '迭代器'],
  'AI/机器学习': ['梯度', '反向传播', '过拟合', 'transformer', '注意力机制', '量化', '微调', 'lora', '上下文窗口'],
  '金融': ['市盈率', '久期', '对冲', '套利', '杠杆', '做空', '流动性'],
  '医疗': ['适应证', '半衰期', '负荷剂量', '禁忌证'],
  '设计': ['栅格系统', '对比度', '字重', '留白', '视觉层级'],
}

function termsFor(domain) {
  const parts = domainParts(domain)
  const keys = Object.keys(ADV_TERMS)
  const list = []
  for (let i = parts.length; i >= 1; i--) {
    const key = parts.slice(0, i).join('/')
    if (ADV_TERMS[key]) list.push(...ADV_TERMS[key])
    else if (keys.includes(key)) list.push(...ADV_TERMS[key])
  }
  return [...new Set(list.map((t) => t.toLowerCase()))]
}

function ensureEntry(state, domain) {
  const domains = state.profile.domains
  if (!domains[domain]) {
    domains[domain] = {
      domain,
      level: 0,
      confidence: 0,
      evidence: [],
      updatedAt: 0,
      lastTermBumpAt: 0,
    }
  }
  return domains[domain]
}

export function setLevel(state, domain, level, { by = 'manual', note = '' } = {}) {
  const entry = ensureEntry(state, domain)
  const prev = getLevel(state, domain)
  entry.level = Math.max(0, Math.min(4, Math.trunc(Number(level) || 0)))
  entry.updatedAt = Date.now()
  entry.evidence = [
    ...(entry.evidence || []),
    { type: by, note, at: entry.updatedAt, weight: by === 'manual' ? 'strong' : 'weak' },
  ].slice(-20)
  entry.confidence = Math.min(1, (entry.confidence || 0) + (by === 'manual' ? 0.25 : 0.08))
  return { domain, prev, level: entry.level }
}

export function cycleLevel(state, domain) {
  const cur = getLevel(state, domain)
  const next = (cur + 1) % 5
  setLevel(state, domain, next, { by: 'manual', note: '面板调整' })
  return next
}

export function resetProfile(state) {
  state.profile = defaultProfile()
}

const EXPLICIT_DOWN = /(我是新手|我是小白|我完全不懂|我不懂(这个|这领域)?|别(讲|用)术语|说人话|解释(简单|通俗)点)/i
const EXPLICIT_UP = /(我是专家|我是专业的|我懂这个|这我熟|不用解释|直接上干货|直接说重点)/i

export function inferFromText(state, text, domain, now = Date.now()) {
  const raw = String(text || '')
  const events = []
  if (!raw.trim()) return events
  const key = domain && domain !== DEFAULT_DOMAIN ? domain : DEFAULT_DOMAIN
  if (EXPLICIT_DOWN.test(raw)) {
    setLevel(state, key, 0, { by: 'explicit', note: '用户明说自己新手/不懂' })
    events.push({ type: 'explicit-down', domain: key, level: 0 })
  } else if (EXPLICIT_UP.test(raw)) {
    const entry = ensureEntry(state, key)
    const target = Math.max(entry.level, 2)
    setLevel(state, key, target, { by: 'explicit', note: '用户明说自己懂' })
    events.push({ type: 'explicit-up', domain: key, level: target })
  }

  // Strong signal: accurate use of at least two advanced domain terms, with a cooldown.
  if (domain && domain !== DEFAULT_DOMAIN) {
    const terms = termsFor(domain)
    const s = raw.toLowerCase()
    const hits = terms.filter((t) => s.includes(t))
    const entry = ensureEntry(state, domain)
    const cooldown = 3 * 24 * 60 * 60 * 1000
    if (hits.length >= 2 && now - (entry.lastTermBumpAt || 0) > cooldown) {
      const target = Math.min(4, entry.level + 1)
      if (target > entry.level) {
        setLevel(state, domain, target, {
          by: 'terminology',
          note: `正确使用专业术语：${hits.slice(0, 4).join('、')}`,
        })
        entry.lastTermBumpAt = now
        events.push({ type: 'terminology', domain, level: target, hits: hits.slice(0, 4) })
      }
    }
  }
  return events
}

export function styleLine(level, zh) {
  const i = Math.max(0, Math.min(4, Math.trunc(Number(level) || 0)))
  if (zh) {
    return [
      '用户是新手：先用白话给结论；术语首次出现必须用括号解释；每段最多一两个关键术语；配具体例子；步骤拆细并说明目的；提示常见坑。',
      '用户是入门：可用基础术语，关键概念解释一句，配简短例子。',
      '用户是熟悉：正常技术语言，不必解释基础词，可直接给结构化做法。',
      '用户是熟练：直接给结论、取舍和边界，少铺垫。',
      '用户是专家：高密度，只讲非显然的点，可直接争论。',
    ][i]
  }
  return [
    'The user is a novice: lead with plain words; explain each technical term in parentheses at first use; at most one or two terms per paragraph; add a concrete example; break steps down and say why; mention common pitfalls.',
    'The user is a beginner: basic terms are fine, explain key concepts in a sentence, give a short example.',
    'The user is familiar: normal technical language, do not explain basics.',
    'The user is proficient: give conclusions, trade-offs and boundaries directly.',
    'The user is an expert: dense, only non-obvious points, argue directly.',
  ][i]
}

export function profileHint(state, domain, zh) {
  const level = getLevel(state, domain || DEFAULT_DOMAIN)
  const name = levelName(level, zh)
  const shown = domain || DEFAULT_DOMAIN
  return zh
    ? `用户画像：${shown} = ${name}。${styleLine(level, true)}`
    : `User profile: ${shown} = ${name}. ${styleLine(level, false)}`
}

export function collectGlossary(state, text) {
  const source = String(text || '')
  const re = /([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{1,14})（([^（）\n]{2,40})）/g
  let match
  let changed = false
  const list = state.profile.glossary || (state.profile.glossary = [])
  while ((match = re.exec(source)) !== null) {
    const term = match[1].trim()
    const plain = match[2].trim()
    if (!term || !plain) continue
    const existing = list.find((g) => g.term === term)
    if (existing) {
      existing.plain = plain
      existing.at = Date.now()
    } else {
      list.push({ term, plain, at: Date.now() })
      changed = true
    }
  }
  if (list.length > 40) list.splice(0, list.length - 40)
  return changed
}

export function glossaryText(state, max = 10) {
  const list = state?.profile?.glossary || []
  return list
    .slice(-max)
    .map((g) => `${g.term}（${g.plain}）`)
    .join('；')
}
