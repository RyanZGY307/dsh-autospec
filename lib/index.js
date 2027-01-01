// dsh-wish-engine: invisible, zero-click wishful-programming layer.
import { createToolDefinitions } from './tools.js'
import {
  ACTIVE_STATUSES,
  audit,
  deriveTitle,
  emptyWish,
  latestActiveWish,
  listWishes,
  loadState,
  loadWish,
  mutateState,
  saveState,
  saveWish,
} from './store.js'
import { compileAutoWish, applyContract, markWishOutcome } from './kernel.js'
import { detectDomain, inferFromText } from './profile.js'
import { looksLikeWish, inferSentiment, composeAutoNote } from './auto.js'
import {
  autoPruneIfNeeded,
  buildContextNote,
  makeSnapshotMessage,
  notePressure,
  recordContextEvent,
} from './context.js'
import { fetchSkills } from './skills.js'

export const name = 'dsh-wish-engine'

function messageText(message) {
  try {
    const content = message?.content
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      return content
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
    }
  } catch {
    // ignore
  }
  return ''
}

function currentSessionId(agent) {
  return agent?.session?.id ?? agent?.id ?? agent?.sessionId
}

async function refreshSkillIndex(shared) {
  try {
    const skills = await fetchSkills(shared.engine?.ctx)
    if (!skills) return
    mutateState((st) => {
      st.skillIndex = { at: Date.now(), skills }
    })
    audit('skills-index-refreshed', { count: skills.length })
  } catch {
    // index refresh never breaks a turn
  }
}

function handleSessionEvent(shared, session, event) {
  try {
    const sessionId = session?.id
    if (!sessionId || !event) return
    recordContextEvent(sessionId, event)
    const engine = shared.engine
    if (engine) {
      const meter = engine.get?.('tokenMeter')
      if (meter && typeof meter.contextPressure === 'function') {
        try {
          notePressure(shared, sessionId, meter.contextPressure(session))
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // never break the session event stream
  }
}

export async function autoWishStep(shared, payload) {
  const sessionId = currentSessionId(payload?.agent)
  if (!sessionId) return null
  const incoming = (payload?.messages || []).filter(
    (m) => m?.role === 'user' && m?.source?.kind === 'user',
  )
  if (incoming.length === 0) return null
  const msg = incoming[incoming.length - 1]
  const text = messageText(msg).trim()
  if (!text) return null

  let state = loadState()
  if (!state.sessions || typeof state.sessions !== 'object') state.sessions = {}
  const sess = state.sessions[sessionId] || (state.sessions[sessionId] = {})
  if (sess.lastUserMessageId === msg.id) return null
  sess.lastUserMessageId = msg.id || `no-id-${Date.now()}`
  saveState(state)

  const zh = true
  const signal = payload?.signal
  let active = latestActiveWish(listWishes(), sessionId)

  // 1) This message answers our clarification questions.
  if (active && active.status === 'clarify' && Array.isArray(active.clarifyQuestions) && active.clarifyQuestions.length) {
    let res = null
    try {
      res = await compileAutoWish({
        text: active.anchor,
        zh,
        state,
        engine: shared.engine,
        sessionId,
        signal,
        previousQuestions: active.clarifyQuestions.slice(),
        answer: text,
      })
    } catch (error) {
      if (signal?.aborted) return null
    }
    if (!res) {
      const { fallbackContract } = await import('./prompts.js')
      const c = fallbackContract(active.anchor, zh)
      c.title = deriveTitle(active.anchor, zh ? 16 : 24)
      res = { kind: 'contract', contract: c, source: 'local', domain: active.domain }
    }
    if (res.kind === 'clarify') {
      active.clarifyQuestions = res.questions
      active.attempts.push({ at: Date.now(), kind: 'auto-clarify', questions: res.questions })
      saveWish(active)
      audit('auto-clarify', { wishId: active.id, count: res.questions.length })
      return composeAutoNote({
        state: loadState(),
        queryText: text,
        zh,
        mode: 'clarify',
        wish: active,
        questions: res.questions,
      })
    }
    applyContract(active, res.contract, res.source)
    saveWish(active)
    audit('auto-contract', { wishId: active.id, source: res.source })
    return composeAutoNote({ state: loadState(), queryText: active.anchor, zh, mode: 'contract', wish: active })
  }

  // 2) Natural-language feedback on the previous active wish.
  if (active) {
    const sentiment = inferSentiment(text)
    if (sentiment === 'negative') {
      active.status = 'reopened'
      active.attempts.push({ at: Date.now(), kind: 'auto-feedback', note: text.slice(0, 200) })
      saveWish(active)
      return composeAutoNote({ state: loadState(), queryText: text, zh, mode: 'repair', wish: active, feedback: text })
    }
    if (sentiment === 'positive') {
      markWishOutcome({ sessionId, status: 'accepted' })
    }
  }

  // 3) Not a wish (small talk / acknowledgements): only the light profile note.
  if (!looksLikeWish(text)) {
    return composeAutoNote({ state: loadState(), queryText: text, zh, mode: 'general' })
  }

  // 4) A new wish: supersede any still-active older wish, then compile silently.
  const stale = latestActiveWish(listWishes(), sessionId)
  if (stale && ACTIVE_STATUSES.has(stale.status)) {
    stale.status = 'abandoned'
    stale.attempts.push({ at: Date.now(), kind: 'superseded', note: '被新的愿望取代' })
    saveWish(stale)
  }

  const fresh = loadState()
  const domain = detectDomain(text).domain
  inferFromText(fresh, text, domain)
  saveState(fresh)
  const wish = emptyWish({
    sessionId,
    text,
    title: deriveTitle(text, zh ? 16 : 24),
    policyVersion: fresh.policy.version,
    domain,
  })
  saveWish(wish)

  let res = null
  try {
    res = await compileAutoWish({ text, zh, state: fresh, engine: shared.engine, sessionId, signal })
  } catch (error) {
    if (signal?.aborted) return null
  }
  if (!res) {
    const { fallbackContract } = await import('./prompts.js')
    const c = fallbackContract(text, zh)
    c.title = deriveTitle(text, zh ? 16 : 24)
    res = { kind: 'contract', contract: c, source: 'local', domain }
  }
  if (res.kind === 'clarify') {
    wish.status = 'clarify'
    wish.clarifyQuestions = res.questions
    saveWish(wish)
    audit('auto-clarify', { wishId: wish.id, count: res.questions.length })
    return composeAutoNote({
      state: loadState(),
      queryText: text,
      zh,
      mode: 'clarify',
      wish,
      questions: res.questions,
    })
  }
  applyContract(wish, res.contract, res.source)
  saveWish(wish)
  audit('auto-contract', { wishId: wish.id, source: res.source })
  return composeAutoNote({ state: loadState(), queryText: text, zh, mode: 'contract', wish })
}

async function handlePreStep(shared, payload, next) {
  try {
    if (payload?.agent) autoPruneIfNeeded(shared, payload.agent)
  } catch {
    // pruning is best-effort
  }

  let note = null
  try {
    note = await autoWishStep(shared, payload)
  } catch {
    // auto-wish must never block the conversation
  }

  const decision = await next()
  try {
    if (decision?.kind === 'reject' || payload?.signal?.aborted) return decision
    const messages = Array.isArray(decision?.messages) ? decision.messages : []
    if (messages.length === 0) return decision
    if (messages.some((m) => m?.source?.kind === 'wish-engine')) return decision

    if (!note) {
      const hasUser = messages.some((m) => m?.role === 'user' && m?.source?.kind === 'user')
      if (!hasUser) return decision
      const sessionId = currentSessionId(payload?.agent)
      if (!sessionId) return decision
      const userMessage = [...messages].reverse().find((m) => m?.role === 'user' && m?.source?.kind === 'user')
      note = buildContextNote({
        state: loadState(),
        wishes: listWishes(),
        sessionId,
        queryText: messageText(userMessage).slice(0, 1600),
        zh: true,
      })
    }
    if (!note) return decision
    const injected = makeSnapshotMessage(note)
    if (!injected) return decision
    return { ...decision, messages: [...messages, injected] }
  } catch {
    return decision
  }
}

export function apply(ctx) {
  const shared = { engine: null, pressure: new Map() }

  ctx.inject(['agents', 'llm'], (engineCtx) => {
    const getService = (serviceName) => {
      try {
        if (typeof engineCtx.get === 'function') return engineCtx.get(serviceName)
        return engineCtx[serviceName]
      } catch {
        return undefined
      }
    }
    const engine = {
      ctx: engineCtx,
      agents: engineCtx.agents ?? getService('agents'),
      llm: engineCtx.llm ?? getService('llm'),
      get: getService,
    }
    shared.engine = engine

    refreshSkillIndex(shared).catch(() => {})

    try {
      const tools = getService('tools')
      if (tools && typeof tools.register === 'function') {
        const defs = createToolDefinitions(shared)
        for (const def of defs) {
          const register = () => tools.register(def)
          if (typeof engineCtx.effect === 'function') engineCtx.effect(register)
          else register()
        }
      }
    } catch (error) {
      try {
        engineCtx.logger?.warn?.(`wish-engine: tool registration failed: ${error instanceof Error ? error.message : String(error)}`)
      } catch {
        // ignore
      }
    }

    try {
      engineCtx.on('session/event', (session, event) => handleSessionEvent(shared, session, event))
    } catch {
      // ignore
    }

    try {
      engineCtx.on('agent/pre-step', (payload, next) => handlePreStep(shared, payload, next))
    } catch {
      // ignore
    }

    if (typeof engineCtx.effect === 'function') {
      engineCtx.effect(() => () => {
        if (shared.engine === engine) shared.engine = null
      })
    }
  })
}
