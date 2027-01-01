// Persistent RSI state (versioning, adopted harness pointers, lightweight bookkeeping).
export function defaultRsiState() {
  return {
    v: 1,
    config: {},
    version: 1,
    adopted: {},
    lastRunId: '',
    lastLightAt: 0,
    pending: [],
    suggest: null,
    stats: { runs: 0, adopted: 0, failedRuns: 0 },
    lastRoute: null,
    legacyRules: [],
  }
}

export function normalizeRsiState(raw) {
  const base = defaultRsiState()
  if (!raw || typeof raw !== 'object') return base
  return {
    ...base,
    ...raw,
    config: raw.config && typeof raw.config === 'object' ? raw.config : {},
    adopted: raw.adopted && typeof raw.adopted === 'object' ? raw.adopted : {},
    pending: Array.isArray(raw.pending) ? raw.pending.slice(-20) : [],
    stats: { ...base.stats, ...(raw.stats && typeof raw.stats === 'object' ? raw.stats : {}) },
    legacyRules: Array.isArray(raw.legacyRules) ? raw.legacyRules.slice(0, 20) : [],
    lastRoute: raw.lastRoute && typeof raw.lastRoute === 'object' ? raw.lastRoute : null,
  }
}

export function rsiVersion(state) {
  return Number.isInteger(state?.rsi?.version) && state.rsi.version > 0 ? state.rsi.version : 1
}
