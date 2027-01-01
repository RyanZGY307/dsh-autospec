// Persistent state container for team-orchestrator settings.
export function defaultTeamState() {
  return { config: {}, lastBoardId: '' }
}

export function normalizeTeamState(raw) {
  const base = defaultTeamState()
  if (!raw || typeof raw !== 'object') return base
  return {
    ...base,
    ...raw,
    config: raw.config && typeof raw.config === 'object' ? raw.config : {},
    lastBoardId: typeof raw.lastBoardId === 'string' ? raw.lastBoardId : '',
  }
}
