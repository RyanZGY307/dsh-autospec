// Defaults for the Harness² RSI subsystem.
export const DEFAULT_RSI_CONFIG = Object.freeze({
  mode: 'sequential',
  k: 1,
  maxK: 3,
  concurrency: 2,
  childTimeoutMinutes: 20,
  runTimeoutMinutes: 120,
  maxWorkspaceMB: 50,
  maxAlwaysOnChars: 12000,
  libraryEntries: 8,
  libraryLessons: 3,
  captureSnapshots: true,
  enableScripts: true,
  selection: true,
  reflection: true,
  includeBaseInSelection: false,
  idle: Object.freeze({
    enabled: true,
    afterMinutes: 10,
    maxCallsPerPass: 1,
    maxTasks: 8,
  }),
  knowledge: Object.freeze({
    enabled: true,
    maxInjected: 3,
    maxInjectChars: 500,
    idleMaxCalls: 1,
  }),
})

function isObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v)
}

function merge(base, over) {
  const out = { ...base }
  for (const [k, v] of Object.entries(over || {})) {
    if (isObject(v) && isObject(out[k])) out[k] = merge(out[k], v)
    else if (v !== undefined) out[k] = v
  }
  return out
}

export function rsiConfig(overrides = {}) {
  const c = merge(DEFAULT_RSI_CONFIG, overrides)
  c.k = Math.max(1, Math.min(Number(c.maxK) || 3, Number(c.k) || 1))
  c.maxK = Math.max(1, Math.min(10, Number(c.maxK) || 3))
  return c
}
