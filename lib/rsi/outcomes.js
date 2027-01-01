// Outcome bookkeeping replacing the old policy miner; feeds KB and "should refine" suggestion.
import { captureSpecOutcome, noteKnowledgeOutcome } from '../kb/capture.js'
import { archiveTaskMemory } from '../memory/capture.js'

export function noteSpecOutcome(state, spec, status, { reason = '', now = Date.now() } = {}) {
  const events = []
  if (!state?.rsi) return events
  state.rsi.lastOutcomeAt = now
  if (status === 'accepted' || status === 'failed') {
    try {
      archiveTaskMemory(spec)
    } catch {
      // memory archive must never break the task flow
    }
    try {
      const entry = captureSpecOutcome(spec, status, { state, now, reason })
      if (entry) events.push({ status: 'kb-captured', id: entry.id, contentType: entry.contentType })
    } catch {
      // KB capture must never break the task flow
    }
  }
  if (status === 'failed' || status === 'reopened') {
    try {
      const kbEvents = noteKnowledgeOutcome(spec, status)
      for (const e of kbEvents) events.push({ status: 'kb-failure', ...e })
    } catch {
      // ignore
    }
    state.rsi.suggest = { domain: spec.domain || 'general', specId: spec.id, taskId: spec.id, at: now, reason: reason || status }
    events.push({ status: 'suggest', domain: state.rsi.suggest.domain, taskId: spec.id })
  }
  if (status === 'accepted' && state.rsi.suggest?.specId === spec.id) state.rsi.suggest = null
  return events
}
