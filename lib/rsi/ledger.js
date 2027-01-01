// Budget ledger: R = 4k rollouts and P = 3k improvement sessions per task.
export class BudgetError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BudgetError'
  }
}

export function expectedRollouts(k) {
  return 4 * Number(k)
}

export function expectedSessions(k) {
  return 3 * Number(k)
}

export class Ledger {
  constructor({ mode, taskId, k }) {
    this.mode = mode
    this.taskId = taskId
    this.k = Number(k) || 1
    this.entries = []
  }

  rollout(label, meta = {}) {
    this.entries.push({ kind: 'rollout', label, ...meta })
  }

  session(label, meta = {}) {
    this.entries.push({ kind: 'session', label, ...meta })
  }

  get R() {
    return this.entries.filter((e) => e.kind === 'rollout').length
  }

  get P() {
    return this.entries.filter((e) => e.kind === 'session').length
  }

  labels(kind) {
    return this.entries.filter((e) => e.kind === kind).map((e) => e.label)
  }

  assertIdentity() {
    const wantR = expectedRollouts(this.k)
    const wantP = expectedSessions(this.k)
    const rl = this.labels('rollout')
    const sl = this.labels('session')
    const dupes = [...new Set([...rl.filter((x, i) => rl.indexOf(x) !== i), ...sl.filter((x, i) => sl.indexOf(x) !== i)])]
    if (!dupes.length && this.R === wantR && this.P === wantP) return true
    const detail = [
      `账本不匹配：mode=${this.mode} k=${this.k} task=${this.taskId}`,
      `试跑 R=${this.R}（要求 ${wantR}）：${rl.join(', ') || '无'}`,
      `改进会话 P=${this.P}（要求 ${wantP}）：${sl.join(', ') || '无'}`,
      dupes.length ? `重复标签：${dupes.join(', ')}` : '',
    ].filter(Boolean)
    throw new BudgetError(detail.join('\n'))
  }

  toJSON() {
    return {
      mode: this.mode,
      taskId: this.taskId,
      k: this.k,
      R: this.R,
      P: this.P,
      entries: this.entries,
    }
  }
}
