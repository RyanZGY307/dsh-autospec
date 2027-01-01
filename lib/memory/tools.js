// Model-callable memory tools. Cross-conversation scopes are opt-in only.
import { latestActiveSpec, listSpecs, saveSpec } from '../store.js'
import { recordConsultedKnowledge } from './capture.js'
import { memorySearch, readMemoryHit } from './search.js'
import {
  DEFAULT_PROJECT_TYPE,
  readSessionMemory,
  writeProjectEntry,
} from './store.js'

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
  return exec?.agent?.session?.id ?? exec?.agent?.id ?? exec?.session?.id
}

function currentProjectType(sessionId) {
  const specs = listSpecs()
  const active = latestActiveSpec(specs, sessionId)
  const latest = active || specs.filter((s) => s.sessionId === sessionId).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0]
  return latest?.projectType || readSessionMemory(sessionId).projectType || DEFAULT_PROJECT_TYPE
}

function clip(s, n) {
  const t = String(s ?? '')
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function rememberConsulted(sessionId, hits) {
  const kb = (hits || []).filter((h) => h.type === 'knowledge' && h.contentType === '成功案例')
  if (!kb.length) return
  recordConsultedKnowledge(sessionId, kb)
  try {
    const specs = listSpecs()
    const spec = latestActiveSpec(specs, sessionId) ||
      specs.filter((s) => s.sessionId === sessionId).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0]
    if (!spec) return
    spec.kbInjected = Array.isArray(spec.kbInjected) ? spec.kbInjected : []
    for (const h of kb) {
      const id = String(h.id || '').replace(/^kb:/, '')
      if (id && !spec.kbInjected.some((x) => x.id === id)) {
        spec.kbInjected.push({ id, title: h.title || '', path: h.path || '', contentType: h.contentType || '' })
      }
    }
    saveSpec(spec)
  } catch {
    // memory search must not break the conversation
  }
}

export function createMemoryToolDefinitions() {
  const search = makeTool({
    name: 'mem_search',
    description:
      '按需搜索记忆。默认 scope="session" 只查当前对话的历史细节；跨对话搜索必须显式传 scope="project"（当前项目）或 scope="global"（所有项目和知识库）。不会自动注入其他对话内容。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: '要查找的关键词或问题。' },
        scope: { type: 'string', enum: ['session', 'project', 'global'], description: '默认 session；跨对话明确传 project 或 global。' },
        limit: { type: 'integer', description: '最多返回几条，1–10；默认 5。' },
      },
    },
    async run(args, exec) {
      const sessionId = sessionOf(exec) || ''
      const scope = args.scope === 'project' || args.scope === 'global' ? args.scope : 'session'
      const projectType = currentProjectType(sessionId)
      const hits = memorySearch({ sessionId, query: args.query || '', scope, projectType, limit: args.limit || 5 })
      if (scope !== 'session') rememberConsulted(sessionId, hits)
      if (!hits.length) {
        return { text: `没有找到匹配的记忆（scope=${scope}）。跨对话需要显式传 scope="project" 或 "global"。` }
      }
      const lines = hits.map((h, i) => {
        const title = h.title ? `《${h.title}》` : ''
        const meta = `${h.scope}/${h.type}${h.contentType ? `/${h.contentType}` : ''}${h.projectType ? `，项目=${h.projectType}` : ''}`
        const when = h.at ? `，时间=${new Date(h.at).toLocaleString()}` : ''
        return `${i + 1}. [${meta}] ${title}${clip(h.snippet || '', 260)}（id=${h.id}${when}）`
      })
      return { text: lines.join('\n') }
    },
  })

  const read = makeTool({
    name: 'mem_read',
    description:
      '读取一条记忆命中的完整内容。必须使用 mem_search 返回的 id 和相同 scope；默认只读当前对话；跨对话需显式传 scope=project 或 global。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'mem_search 返回的 id。' },
        scope: { type: 'string', enum: ['session', 'project', 'global'], description: '和搜索时一致的 scope；默认 session。' },
        limit: { type: 'integer', description: '省略；保留兼容。' },
      },
    },
    async run(args, exec) {
      const sessionId = sessionOf(exec) || ''
      const scope = args.scope === 'project' || args.scope === 'global' ? args.scope : 'session'
      const projectType = currentProjectType(sessionId)
      const hit = readMemoryHit({ sessionId, scope, id: args.id || '', projectType })
      if (!hit) return { text: '没有找到这条记忆；请确认 id 和 scope 是否与 mem_search 返回的一致。' }
      return { text: `【${hit.scope}｜${hit.title || hit.id}】\n${clip(hit.text || '', 8000)}` }
    },
  })

  const save = makeTool({
    name: 'mem_save',
    description:
      '只有当用户明确要求“记住这个/以后参考”时使用。把一条精简事实写到项目或全局长期记忆；不会自动注入以后的对话，以后需要时由 mem_search 显式检索。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'body'],
      properties: {
        title: { type: 'string', description: '不超过 60 字的标题。' },
        body: { type: 'string', description: '要记住的事实、约定或上下文。' },
        summary: { type: 'string', description: '可选的一句话摘要。' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选标签。' },
        scope: { type: 'string', enum: ['project', 'global'], description: '默认 project（当前项目）；global 表示所有项目可用。' },
      },
    },
    async run(args, exec) {
      const sessionId = sessionOf(exec) || ''
      const scope = args.scope === 'global' ? 'global' : 'project'
      const projectType = scope === 'global' ? '全局' : currentProjectType(sessionId)
      const entry = writeProjectEntry({
        projectType,
        title: args.title,
        summary: args.summary || clip(args.body, 160),
        body: args.body,
        tags: args.tags || [],
        kind: 'manual',
        sessionId,
      })
      return { text: `已保存记忆 ${entry.id}（scope=${scope}，项目=${projectType}）。以后需要时用 mem_search 显式检索；不会自动注入。` }
    },
  })

  return [search, read, save]
}
