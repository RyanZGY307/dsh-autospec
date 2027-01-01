// Internal child-session prefixes that must not trigger the user-facing protocol.
export function isInternalAgentSession(sessionId) {
  return typeof sessionId === 'string' && (
    sessionId.startsWith('session-asrsi-') ||
    sessionId.startsWith('session-asteam-')
  )
}
