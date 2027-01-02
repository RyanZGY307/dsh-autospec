// Bounded in-memory job tables: every running job is kept, the oldest finished
// ones are dropped first so long-running processes do not grow without bound.

export const JOB_LIMIT = 50

export function pruneJobs(map, limit = JOB_LIMIT) {
  if (!map || typeof map.entries !== 'function') return 0
  if (map.size <= limit) return 0
  const finished = []
  for (const [key, job] of map) {
    if (job?.status !== 'running') {
      finished.push({ key, at: Number(job?.finishedAt || job?.startedAt || 0) })
    }
  }
  finished.sort((a, b) => a.at - b.at)
  let removed = 0
  while (map.size > limit && finished.length) {
    const { key } = finished.shift()
    map.delete(key)
    removed++
  }
  return removed
}
