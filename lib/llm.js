// Model access through the host's ctx.llm.stream. No imports from DSH packages.
const DEFAULT_TIMEOUT_MS = 45_000

function abortError(code) {
  const err = new Error(code)
  err.name = 'AbortError'
  err.code = code
  return err
}

export function raceAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : abortError('aborted'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : abortError('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export function resolveRoute(agents, sessionId) {
  try {
    if (!agents) return null
    let agent
    if (typeof agents.get === 'function') agent = agents.get(sessionId)
    if (!agent && typeof agents.list === 'function') {
      const list = agents.list()
      agent = (list || []).find((a) => a?.id === sessionId || a?.session?.id === sessionId)
    }
    const route = agent?.model?.current?.() ?? null
    if (route && typeof route.provider === 'string' && route.provider && typeof route.model === 'string' && route.model) {
      return { provider: route.provider, model: route.model }
    }
  } catch {
    // fall through
  }
  return null
}

async function collectStreamText(stream, signal) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    throw new Error('model stream unavailable')
  }
  const blocks = new Map()
  let finish
  let sawAny = false
  const iterator = stream[Symbol.asyncIterator]()
  try {
    for (;;) {
      const step = await raceAbort(iterator.next(), signal)
      if (step.done) break
      sawAny = true
      const chunk = step.value
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta') {
        const index = chunk.index ?? 0
        blocks.set(index, (blocks.get(index) ?? '') + (chunk.text ?? ''))
      } else if (chunk.type === 'block-end' && chunk.block?.type === 'text') {
        const index = chunk.index ?? 0
        if (!blocks.has(index)) blocks.set(index, chunk.block.text ?? '')
      } else if (chunk.type === 'finish') {
        finish = chunk.reason
      } else if (chunk.type === 'error') {
        throw new Error('model reported an error')
      }
    }
  } finally {
    if (signal?.aborted && typeof iterator.return === 'function') {
      try {
        await iterator.return()
      } catch {
        // ignore
      }
    }
  }
  if (!sawAny) throw new Error('model returned nothing')
  const kind = finish?.kind
  if (kind !== undefined && kind !== 'stop') {
    if (kind === 'max-tokens') throw new Error('model output was truncated')
    throw new Error(`model stream ended with ${kind}`)
  }
  const text = [...blocks.entries()]
    .sort((a, b) => a[0] - b[0])
    .map((e) => e[1])
    .join('')
    .trim()
  if (!text) throw new Error('model returned empty text')
  return text
}

export async function generateJson({
  llm,
  agents,
  sessionId,
  system,
  user,
  signal,
  temperature = 0.4,
  maxTokens = 700,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  route: routeOverride = null,
}) {
  if (typeof llm?.stream !== 'function') throw new Error('no llm service')
  const route = routeOverride?.provider && routeOverride?.model
    ? { provider: routeOverride.provider, model: routeOverride.model }
    : resolveRoute(agents, sessionId)
  if (!route) throw new Error('no model route')

  const controller = new AbortController()
  let timedOut = false
  const relay = () => controller.abort(signal?.reason instanceof Error ? signal.reason : abortError('aborted'))
  if (signal) {
    if (signal.aborted) throw abortError('aborted')
    signal.addEventListener('abort', relay, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(abortError('timeout'))
  }, timeoutMs)

  try {
    const options = {
      provider: route.provider,
      model: route.model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      temperature,
      maxTokens,
      purpose: 'autospec',
      signal: controller.signal,
    }
    if (sessionId) options.sessionId = sessionId
    const stream = await raceAbort(Promise.resolve(llm.stream(options)), controller.signal)
    return await collectStreamText(stream, controller.signal)
  } catch (error) {
    if (timedOut) {
      const err = new Error('model timeout')
      err.code = 'timeout'
      throw err
    }
    throw error
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', relay)
  }
}
