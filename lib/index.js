// dsh-autospec: invisible, zero-click automation protocol.
import { createToolDefinitions } from './tools.js'
import {
  ACTIVE_STATUSES,
  audit,
  deriveTitle,
  emptySpec,
  latestActiveSpec,
  listSpecs,
  loadState,
  loadSpec,
  mutateState,
  saveState,
  saveSpec,
} from './store.js'
import { compileAutoSpec, applyContract, markSpecOutcome } from './kernel.js'
import { detectDomain, inferFromText } from './profile.js'
import { looksLikeSpec, inferSentiment, composeAutoNote } from './auto.js'
import {
  autoPruneIfNeeded,
  buildContextNote,
  makeSnapshotMessage,
  notePressure,
  recordContextEvent,
} from './context.js'
import { fetchSkills } from './skills.js'
import { createRsiToolDefinitions } from './rsi/tools.js'
import { captureTaskPackage } from './rsi/tasks.js'
import { harnessTextFor } from './rsi/store.js'
import { rsiVersion } from './rsi/state.js'
import { noteSpecOutcome } from './rsi/outcomes.js'
import { startIdleWatcher } from './rsi/idle.js'
import { basename } from 'node:path'
import { createMemoryToolDefinitions } from './memory/tools.js'
import { captureSessionEvent, noteUserMessage, setSessionProjectType } from './memory/capture.js'
import { buildSessionMemoryCard } from './memory/card.js'
import { isInternalAgentSession } from './internal.js'
import { createTeamToolDefinitions } from './team/tools.js'

export const name = 'dsh-autospec'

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

function sessionCwd(agent) {
  try {
    return agent?.session?.header?.cwd || agent?.session?.cwd || null
  } catch {
    return null
  }
}

function prepareTaskContext({ spec, state, taskText, agent, now = Date.now() }) {
  spec.taskText = taskText
  const cwd = sessionCwd(agent)
  if (!spec.projectType) {
    const name = cwd ? basename(cwd) : ''
    spec.projectType = name && name !== 'workspace' && name !== 'root' ? name : '通用'
  }
  spec.kbInjected = []
  const sessionId = spec.sessionId || currentSessionId(agent)
  if (sessionId) {
    try {
      setSessionProjectType(sessionId, spec.projectType)
    } catch {
      // memory bookkeeping is best-effort
    }
  }
  try {
    captureTaskPackage({ spec, cwd: sessionCwd(agent), taskText, state, now })
  } catch {
    // task snapshot must never block the main conversation
  }
  saveSpec(spec)
  return { harnessText: harnessTextFor(state, spec.domain) }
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
    if (isInternalAgentSession(sessionId)) return
    if (shared.activity) {
      shared.activity.lastAt = Date.now()
      if (event.type === 'turn/start') shared.activity.busy.add(sessionId)
      else if (event.type === 'turn/end') shared.activity.busy.delete(sessionId)
    }
    try {
      captureSessionEvent(sessionId, event)
    } catch {
      // memory capture is best-effort
    }
    if (event.type === 'compaction/summary' || (event.type === 'compaction/end' && !event.data?.error)) {
      if (!shared.memoryRestore) shared.memoryRestore = new Map()
      shared.memoryRestore.set(sessionId, {
        at: Date.now(),
        compactionId: event.data?.compactionId || '',
        kind: event.type,
      })
    }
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

export async function autoSpecStep(shared, payload) {
  const sessionId = currentSessionId(payload?.agent)
  if (!sessionId) return null
  if (isInternalAgentSession(sessionId)) return null
  const incoming = (payload?.messages || []).filter(
    (m) => m?.role === 'user' && m?.source?.kind === 'user',
  )
  if (incoming.length === 0) return null
  const msg = incoming[incoming.length - 1]
  const text = messageText(msg).trim()
  if (!text) return null
  try {
    noteUserMessage(sessionId, text)
  } catch {
    // memory capture is best-effort
  }

  let state = loadState()
  try {
    const route = payload?.agent?.model?.current?.()
    if (route?.provider && route?.model) {
      state.rsi.lastRoute = { provider: route.provider, model: route.model }
      saveState(state)
    }
  } catch {
    // route is best-effort for idle work
  }
  if (!state.sessions || typeof state.sessions !== 'object') state.sessions = {}
  const sess = state.sessions[sessionId] || (state.sessions[sessionId] = {})
  if (sess.lastUserMessageId === msg.id) return null
  sess.lastUserMessageId = msg.id || `no-id-${Date.now()}`
  saveState(state)

  const zh = true
  const signal = payload?.signal
  let active = latestActiveSpec(listSpecs(), sessionId)

  // 1) This message answers our clarification questions.
  if (active && active.status === 'clarify' && Array.isArray(active.clarifyQuestions) && active.clarifyQuestions.length) {
    let res = null
    try {
      res = await compileAutoSpec({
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
      saveSpec(active)
      audit('auto-clarify', { specId: active.id, count: res.questions.length })
      return composeAutoNote({
        state: loadState(),
        queryText: text,
        zh,
        mode: 'clarify',
        spec: active,
        questions: res.questions,
      })
    }
    applyContract(active, res.contract, res.source)
    saveSpec(active)
    audit('auto-contract', { specId: active.id, source: res.source })
    const liveState = loadState()
    const prepared = prepareTaskContext({
      spec: active,
      state: liveState,
      taskText: `${active.anchor}\n\n用户补充说明：${text}`,
      agent: payload?.agent,
    })
    return composeAutoNote({
      state: liveState,
      queryText: active.anchor,
      zh,
      mode: 'contract',
      spec: active,
      harnessText: prepared.harnessText,
    })
  }

  // 2) Natural-language feedback on the previous active spec.
  if (active) {
    const sentiment = inferSentiment(text)
    if (sentiment === 'negative') {
      active.status = 'reopened'
      active.attempts.push({ at: Date.now(), kind: 'auto-feedback', note: text.slice(0, 200) })
      saveSpec(active)
      const liveState = loadState()
      try {
        noteSpecOutcome(liveState, active, 'reopened', { reason: text })
        saveState(liveState)
      } catch {
        // best-effort KB bookkeeping
      }
      const hText = harnessTextFor(liveState, active.domain)
      return composeAutoNote({
        state: liveState,
        queryText: text,
        zh,
        mode: 'repair',
        spec: active,
        feedback: text,
        harnessText: hText,
      })
    }
    if (sentiment === 'positive') {
      markSpecOutcome({ sessionId, status: 'accepted' })
    }
  }

  // 3) Not a spec (small talk / acknowledgements): only the light profile note.
  if (!looksLikeSpec(text)) {
    return composeAutoNote({ state: loadState(), queryText: text, zh, mode: 'general' })
  }

  // 4) A new spec: supersede any still-active older spec, then compile silently.
  const stale = latestActiveSpec(listSpecs(), sessionId)
  if (stale && ACTIVE_STATUSES.has(stale.status)) {
    stale.status = 'abandoned'
    stale.attempts.push({ at: Date.now(), kind: 'superseded', note: '被新的任务取代' })
    saveSpec(stale)
  }

  const fresh = loadState()
  const domain = detectDomain(text).domain
  inferFromText(fresh, text, domain)
  saveState(fresh)
  const spec = emptySpec({
    sessionId,
    text,
    title: deriveTitle(text, zh ? 16 : 24),
    policyVersion: rsiVersion(fresh),
    domain,
  })
  saveSpec(spec)

  let res = null
  try {
    res = await compileAutoSpec({ text, zh, state: fresh, engine: shared.engine, sessionId, signal })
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
    spec.status = 'clarify'
    spec.clarifyQuestions = res.questions
    saveSpec(spec)
    audit('auto-clarify', { specId: spec.id, count: res.questions.length })
    return composeAutoNote({
      state: loadState(),
      queryText: text,
      zh,
      mode: 'clarify',
      spec,
      questions: res.questions,
    })
  }
  applyContract(spec, res.contract, res.source)
  saveSpec(spec)
  audit('auto-contract', { specId: spec.id, source: res.source })
  const liveState = loadState()
  const prepared = prepareTaskContext({
    spec,
    state: liveState,
    taskText: text,
    agent: payload?.agent,
  })
  return composeAutoNote({
    state: liveState,
    queryText: text,
    zh,
    mode: 'contract',
    spec,
    harnessText: prepared.harnessText,
  })
}

async function handlePreStep(shared, payload, next) {
  if (shared.activity) shared.activity.lastAt = Date.now()
  try {
    shared.lightAbort?.abort?.()
  } catch {
    // background light yields to the conversation
  }
  try {
    if (payload?.agent) autoPruneIfNeeded(shared, payload.agent)
  } catch {
    // pruning is best-effort
  }

  let note = null
  try {
    note = await autoSpecStep(shared, payload)
  } catch {
    // auto-spec must never block the conversation
  }

  const decision = await next()
  try {
    if (decision?.kind === 'reject' || payload?.signal?.aborted) return decision
    const baseMessages = Array.isArray(decision?.messages) ? decision.messages : []
    const messages = [...baseMessages]
    const sessionId = currentSessionId(payload?.agent)
    const internal = isInternalAgentSession(sessionId)
    const hasAutospecNote = messages.some((m) => m?.source?.kind === 'autospec' && m?.source?.form !== 'memory')
    const hasMemoryMessage = messages.some((m) => m?.source?.kind === 'autospec' && m?.source?.form === 'memory')
    const hasUser = messages.some((m) => m?.role === 'user' && m?.source?.kind === 'user')

    if (!note && hasUser && !hasAutospecNote && sessionId) {
      const userMessage = [...messages].reverse().find((m) => m?.role === 'user' && m?.source?.kind === 'user')
      note = buildContextNote({
        state: loadState(),
        specs: listSpecs(),
        sessionId,
        queryText: messageText(userMessage).slice(0, 1600),
        zh: true,
      })
    }
    if (note && !hasAutospecNote) {
      const injected = makeSnapshotMessage(note)
      if (injected) messages.push(injected)
    }

    if (!internal && sessionId) {
      const pending = shared.memoryRestore?.get?.(sessionId)
      if (pending) {
        shared.memoryRestore.delete(sessionId)
        if (!hasMemoryMessage) {
          const card = buildSessionMemoryCard({
            state: loadState(),
            specs: listSpecs(),
            sessionId,
            mode: 'restore',
          })
          if (card) {
            const injected = makeSnapshotMessage(card, 'memory')
            if (injected) messages.push(injected)
          }
        }
      } else if (hasUser && !hasMemoryMessage) {
        const card = buildSessionMemoryCard({
          state: loadState(),
          specs: listSpecs(),
          sessionId,
          mode: 'normal',
        })
        if (card) {
          const injected = makeSnapshotMessage(card, 'memory')
          if (injected) messages.push(injected)
        }
      }
    }

    if (messages.length === baseMessages.length) return decision
    return { ...decision, messages }
  } catch {
    return decision
  }
}

export function apply(ctx) {
  const shared = {
    engine: null,
    pressure: new Map(),
    rsiJobs: new Map(),
    teamJobs: new Map(),
    memoryRestore: new Map(),
    activity: { busy: new Set(), lastAt: Date.now() },
  }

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
        const defs = [
          ...createToolDefinitions(shared),
          ...createRsiToolDefinitions(shared),
          ...createMemoryToolDefinitions(),
          ...createTeamToolDefinitions(shared),
        ]
        for (const def of defs) {
          const register = () => tools.register(def)
          if (typeof engineCtx.effect === 'function') engineCtx.effect(register)
          else register()
        }
      }
    } catch (error) {
      try {
        engineCtx.logger?.warn?.(`autospec: tool registration failed: ${error instanceof Error ? error.message : String(error)}`)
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
      engineCtx.effect(() => {
        const stopIdle = startIdleWatcher(shared)
        return () => {
          try {
            stopIdle?.()
          } catch {
            // ignore
          }
          if (shared.engine === engine) shared.engine = null
        }
      })
    }
  })
}
