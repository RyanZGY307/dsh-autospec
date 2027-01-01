// DSH-native child agent runner for Harness² roles (solver, proposer, composer, selector, reflector).
import { randomUUID } from 'node:crypto'
import { composeSolverPrompt } from './surface.js'
import { isInternalAgentSession } from '../internal.js'

function safeGet(ctx, name) {
  try {
    return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name]
  } catch {
    return undefined
  }
}

function createPluginUserMessage(text, sourceKind = 'plugin:autospec-rsi') {
  return structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text ?? '') }],
    source: { kind: sourceKind },
  })
}

function blockText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block?.type === 'image') parts.push('[image]')
  }
  return parts.join('')
}

function clip(s, n) {
  const t = String(s ?? '')
  return t.length > n ? t.slice(0, n) + `\n… [trajectory truncated; ${t.length - n} chars omitted]` : t
}

export function renderTrajectory(session, fromSeq = 0, maxChars = 120000) {
  const chunks = []
  const end = session?.seq ?? 0
  for (let seq = fromSeq; seq < end; seq++) {
    const event = session.eventAt?.(seq)
    if (!event) continue
    switch (event.type) {
      case 'user/message': {
        const text = blockText(event.data?.content).trim()
        if (text) chunks.push(`[USER]\n${clip(text, 8000)}`)
        break
      }
      case 'assistant/message': {
        const text = blockText(event.data?.message?.content).trim()
        if (text) chunks.push(`[ASSISTANT]\n${clip(text, 8000)}`)
        break
      }
      case 'tool/call':
        chunks.push(`[ACTION] ${event.data?.name || 'tool'}\n${clip(event.data?.arguments || '', 4000)}`)
        break
      case 'tool/result': {
        const text = blockText(event.data?.message?.content).trim()
        if (text) chunks.push(`[${event.data?.error ? 'ERROR' : 'OBSERVATION'}]\n${clip(text, 4000)}`)
        break
      }
      case 'turn/end':
        if (event.data?.reason) chunks.push(`[TURN END] ${JSON.stringify(event.data.reason).slice(0, 500)}`)
        break
      default:
        break
    }
  }
  return clip(chunks.join('\n\n'), maxChars)
}

export function finalAssistantText(session, fromSeq = 0) {
  let text = ''
  const end = session?.seq ?? 0
  for (let seq = fromSeq; seq < end; seq++) {
    const event = session.eventAt?.(seq)
    if (event?.type !== 'assistant/message') continue
    const value = blockText(event.data?.message?.content).trim()
    if (value) text = value
  }
  return text
}

export function lastTurnReason(session, fromSeq = 0) {
  let reason = null
  const end = session?.seq ?? 0
  for (let seq = fromSeq; seq < end; seq++) {
    const event = session.eventAt?.(seq)
    if (event?.type === 'turn/end') reason = event.data?.reason ?? null
  }
  return reason
}

function reasonKind(reason) {
  if (!reason) return ''
  if (typeof reason === 'string') return reason
  return String(reason.kind || reason.code || '')
}

function skillNameFromPath(rel) {
  const m = /^skills\/([a-z0-9][a-z0-9_-]*)\/SKILL\.md$/.exec(rel)
  return m ? m[1] : ''
}

export function installHarness(agentCtx, tree, { resourcesDir = '', maxAlwaysOnChars = 12000 } = {}) {
  const text = composeSolverPrompt(tree, resourcesDir).slice(0, Math.max(500, Number(maxAlwaysOnChars) + 6000))
  if (text.trim() && agentCtx?.systemPrompt?.section) {
    try {
      agentCtx.systemPrompt.section({ name: 'autospec:candidate', order: 10040, text })
    } catch {
      // ignore setup failure; solver still gets the prompt text
    }
  }
  const skills = safeGet(agentCtx, 'skills')
  if (skills && typeof skills.register === 'function') {
    for (const [rel, body] of Object.entries(tree || {})) {
      const name = skillNameFromPath(rel)
      if (!name) continue
      try {
        skills.register({
          name,
          description: (String(body).split('\n').find((l) => l.trim()) || 'on-demand workflow').replace(/^#\s*/, '').slice(0, 120),
          content: String(body),
          source: 'runtime',
          ...(resourcesDir ? { resourceBase: { kind: 'directory', path: resourcesDir } } : {}),
          invocation: { modelInvocable: true, userInvocable: false },
        })
      } catch {
        // ignore duplicate/incompatible registration
      }
    }
  }
}

function parentPresetId(parentAgent) {
  const ctx = parentAgent?.ctx
  if (!ctx) return undefined
  const presets = safeGet(ctx, 'agentPresets')
  try {
    return presets?.composedPreset?.(ctx)
  } catch {
    return undefined
  }
}

async function composeParentPreset(agentCtx, parentAgent) {
  if (!parentAgent?.ctx) return
  const presets = safeGet(agentCtx, 'agentPresets')
  if (typeof presets?.composeFrom !== 'function') return
  try {
    await presets.composeFrom(agentCtx, parentAgent.ctx)
  } catch {
    // if composition fails, the child may lack tools; runner still returns error info
  }
}

export class DshChildRunner {
  constructor({ engine, config = {}, log = () => {} } = {}) {
    this.engine = engine
    this.config = config
    this.log = log
  }

  selection(parentAgent) {
    try {
      const route = parentAgent?.model?.current?.()
      if (route?.provider && route?.model) return { provider: route.provider, model: route.model }
    } catch {
      // fall through
    }
    try {
      const service = safeGet(this.engine?.ctx, 'agentDefaultModel') || this.engine?.get?.('agentDefaultModel')
      const current = service?.currentSelection?.()
      if (current?.provider && current?.model) {
        return {
          provider: current.provider,
          model: current.model,
          ...(current.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}),
        }
      }
    } catch {
      // ignore
    }
    return null
  }

  async waitIdle(agent, timeoutMs, signal) {
    const timeout = Math.max(60000, Number(timeoutMs) || 20 * 60_000)
    let timer
    let aborted = false
    const onAbort = () => {
      aborted = true
      try {
        agent.cancel?.({ kind: 'parent' })
      } catch {
        // ignore
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const idle = agent.whenIdle().then(() => 'idle')
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeout)
    })
    const result = await Promise.race([idle, timeoutPromise])
    clearTimeout(timer)
    if (result === 'timeout' || aborted) {
      try {
        agent.cancel?.({ kind: 'parent' })
      } catch {
        // ignore
      }
      await Promise.race([idle, new Promise((resolve) => setTimeout(resolve, 10000))])
      signal?.removeEventListener('abort', onAbort)
      return true
    }
    signal?.removeEventListener('abort', onAbort)
    return false
  }

  async run({
    label,
    purpose = 'agent',
    prompt,
    workspace,
    harness = null,
    parentAgent,
    signal,
    timeoutMs,
    resourcesDir = '',
    modelOverride = null,
    sessionPrefix = 'session-asrsi-',
    sourceKind = 'plugin:autospec-rsi',
  }) {
    const engine = this.engine
    const agents = engine?.agents
    if (typeof agents?.create !== 'function') throw new Error('当前 DSH 运行时没有 agents.create，无法启动子代理')
    const selection = modelOverride || this.selection(parentAgent)
    const started = Date.now()
    let handle
    const sessionId = `${sessionPrefix}${randomUUID()}`
    try {
      handle = await agents.create({
        sessionId,
        parentAgent,
        meta: {
          cwd: workspace,
          origin: 'subagent',
          delegationDepth: (parentAgent?.session?.header?.delegationDepth ?? 0) + 1,
          ...(parentAgent ? { agentPreset: parentPresetId(parentAgent) } : {}),
        },
        ...(selection ? { agentOptions: selection } : {}),
        signal,
        setup: async (agentCtx) => {
          await composeParentPreset(agentCtx, parentAgent)
          if (harness) installHarness(agentCtx, harness, { resourcesDir, maxAlwaysOnChars: this.config.maxAlwaysOnChars })
        },
      })
      const agent = handle.agent
      const startSeq = agent.session?.seq ?? 0
      if (signal?.aborted) throw new Error('cancelled during creation')
      agent.followup(createPluginUserMessage(prompt, sourceKind))
      const timedOut = await this.waitIdle(agent, timeoutMs, signal)
      const text = finalAssistantText(agent.session, startSeq)
      const trajectory = renderTrajectory(agent.session, startSeq)
      const stopReason = lastTurnReason(agent.session, startSeq)
      const kind = reasonKind(stopReason)
      const ok = !timedOut && !signal?.aborted && kind !== 'error' && kind !== 'aborted'
      return {
        label,
        purpose,
        ok,
        timedOut,
        text,
        trajectory,
        stopReason: kind,
        elapsedMs: Date.now() - started,
        workspace,
        sessionId,
        model: selection ? `${selection.provider}/${selection.model}` : '',
      }
    } finally {
      if (handle) {
        try {
          await handle.dispose?.()
        } catch {
          // ignore dispose failure
        }
      }
    }
  }
}

export function isInternalRsiSessionId(sessionId) {
  return isInternalAgentSession(sessionId)
}
