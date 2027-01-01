// Defaults and validation for the autospec team orchestrator (task tree + shared board).
export const DEFAULT_TEAM_CONFIG = Object.freeze({
  enabled: true,
  maxDepth: 2,
  minSubtasks: 2,
  maxSubtasks: 4,
  maxReviewRetries: 2,
  concurrency: 2,
  maxTasksPerRun: 12,
  childTimeoutMinutes: 20,
  runTimeoutMinutes: 120,
  requirePlanApproval: false,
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

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

export function teamConfig(overrides = {}) {
  const c = merge(DEFAULT_TEAM_CONFIG, overrides || {})
  c.enabled = c.enabled !== false
  c.maxDepth = clampInt(c.maxDepth, 0, 6, DEFAULT_TEAM_CONFIG.maxDepth)
  c.minSubtasks = clampInt(c.minSubtasks, 2, 8, DEFAULT_TEAM_CONFIG.minSubtasks)
  c.maxSubtasks = clampInt(c.maxSubtasks, 1, 8, DEFAULT_TEAM_CONFIG.maxSubtasks)
  if (c.maxSubtasks < c.minSubtasks) c.maxSubtasks = c.minSubtasks
  c.maxReviewRetries = clampInt(c.maxReviewRetries, 0, 6, DEFAULT_TEAM_CONFIG.maxReviewRetries)
  c.concurrency = clampInt(c.concurrency, 1, 6, DEFAULT_TEAM_CONFIG.concurrency)
  c.maxTasksPerRun = clampInt(c.maxTasksPerRun, 1, 64, DEFAULT_TEAM_CONFIG.maxTasksPerRun)
  c.childTimeoutMinutes = clampInt(c.childTimeoutMinutes, 1, 180, DEFAULT_TEAM_CONFIG.childTimeoutMinutes)
  c.runTimeoutMinutes = clampInt(c.runTimeoutMinutes, 5, 360, DEFAULT_TEAM_CONFIG.runTimeoutMinutes)
  c.requirePlanApproval = c.requirePlanApproval === true
  return c
}
