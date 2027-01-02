// Domain + stage aware skill routing. Skills are only candidates; the model decides.
export function normalizeSkill(s) {
  if (!s || typeof s.name !== 'string') return null
  return {
    name: s.name,
    description: String(s.description || ''),
    whenToUse: String(s.whenToUse || ''),
    modelInvocable: s.invocation ? s.invocation.modelInvocable !== false : s.modelInvocable !== false,
    source: s.source ? String(s.source) : '',
    provider: s.provider ? String(s.provider) : '',
  }
}

export async function fetchSkills(ctx) {
  try {
    const service = typeof ctx?.get === 'function' ? ctx.get('skills') : ctx?.skills
    if (!service || typeof service.list !== 'function') return null
    const list = await service.list({})
    if (!Array.isArray(list)) return null
    return list.map(normalizeSkill).filter(Boolean)
  } catch {
    return null
  }
}

function cjkGrams(text) {
  const out = []
  const runs = String(text || '').match(/[\u4e00-\u9fff]+/g) || []
  for (const run of runs) {
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2))
  }
  return out
}

export function tokenize(text) {
  const s = String(text || '').toLowerCase()
  const latin = s.match(/[a-z0-9][a-z0-9_-]{1,}/g) || []
  return [...new Set([...latin, ...cjkGrams(s)])]
}

const STAGE_HINTS = {
  contract: ['plan', 'spec', 'planning', 'workflow', 'requirement', '设计', '方案', '需求', '规格'],
  execute: ['code', 'debug', 'test', 'refactor', 'bash', 'terminal', 'build', '开发', '测试', '调试', '实现', '构建'],
  review: ['review', 'security', 'audit', 'verify', 'check', '审查', '验收', '安全', '核验', '检查'],
  spark: ['brainstorm', 'design', 'creative', 'idea', '灵感', '创意', '设计'],
}

export function routeSkills(skills, { query = '', domain = '', stage = '', limit = 3, exclude = [], zh = true } = {}) {
  const list = Array.isArray(skills) ? skills : []
  if (list.length === 0) return []
  const tokens = tokenize(query)
  const domainTokens = tokenize(domain)
  const stageWords = STAGE_HINTS[stage] || []
  const excluded = new Set(exclude || [])
  const scored = []
  for (const skill of list) {
    if (skill.modelInvocable === false) continue
    if (excluded.has(skill.name)) continue
    const hay = `${skill.name} ${skill.description} ${skill.whenToUse}`.toLowerCase()
    let score = 0
    const hits = []
    for (const token of tokens) {
      if (token.length < 2) continue
      if (hay.includes(token)) {
        score += 1
        hits.push(token)
      }
    }
    for (const token of domainTokens) {
      if (hay.includes(token)) score += 1
    }
    for (const word of stageWords) {
      if (hay.includes(word)) score += 1
    }
    if (score <= 0) continue
    scored.push({ skill, score, hits: [...new Set(hits)].slice(0, 3) })
  }
  scored.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
  return scored.slice(0, Math.max(1, Math.min(5, limit))).map(({ skill, score, hits }) => ({
    name: skill.name,
    description: skill.description,
    score,
    why: hits.length
      ? (zh ? `命中：${hits.join('、')}` : `matched: ${hits.join(', ')}`)
      : stage
        ? (zh ? `适合「${stage}」阶段` : `fits the ${stage} stage`)
        : (zh ? '领域相关' : 'domain relevant'),
  }))
}
