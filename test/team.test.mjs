import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'autospec-team-'))
process.env.DSH_HOME = home
process.env.DSH_AUTOSPEC_KB_ROOT = join(home, 'kb')
process.env.DSH_AUTOSPEC_WORKSPACE = join(home, 'workspace')
mkdirSync(process.env.DSH_AUTOSPEC_WORKSPACE, { recursive: true })

const store = await import('../lib/store.js')
const teamConfig = await import('../lib/team/config.js')
const teamStore = await import('../lib/team/store.js')
const planner = await import('../lib/team/planner.js')
const runtimeMod = await import('../lib/team/runtime.js')
const prompts = await import('../lib/team/prompts.js')

test.after(() => {
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

function makeSpec(sessionId, title = '多步交付') {
  const spec = store.emptySpec({ sessionId, text: title, title, policyVersion: 1, domain: '编程' })
  spec.status = 'contracted'
  spec.projectType = '项目甲'
  store.saveSpec(spec)
  return spec
}

function planWithChildren(children, rootTitle = '总任务') {
  return {
    title: rootTitle,
    description: '根任务说明',
    acceptance: ['最终汇总满足要求'],
    role: '协调者',
    children,
  }
}

function leaf(key, title, dependsOn = []) {
  return {
    key,
    title,
    description: `完成 ${title}`,
    acceptance: [`${title}完成`],
    role: '执行者',
    writeScope: [],
    dependsOn,
    children: [],
  }
}

class TeamFakeRunner {
  constructor({ plan, worker, reviewer, aggregator }) {
    this.plan = plan
    this.worker = worker || (() => 'ok')
    this.reviewer = reviewer || (() => ({ verdict: 'pass', feedback: '', summary: '通过' }))
    this.aggregator = aggregator || (() => '最终汇总')
    this.calls = []
    this.reviews = new Map()
  }

  async run(opts) {
    this.calls.push(opts)
    if (opts.purpose === 'team-planner') {
      return { ...opts, ok: true, text: JSON.stringify(this.plan), trajectory: 'planner', stopReason: 'stop' }
    }
    if (opts.purpose === 'team-worker') return { ...opts, ok: true, text: this.worker(opts, this), stopReason: 'stop' }
    if (opts.purpose === 'team-review') {
      const title = /子任务：[^\n]*《([^》]+)》/.exec(opts.prompt)?.[1] || ''
      const n = (this.reviews.get(title) || 0) + 1
      this.reviews.set(title, n)
      const result = this.reviewer(opts, { title, n, self: this })
      return { ...opts, ok: true, text: JSON.stringify(result), stopReason: 'stop' }
    }
    if (opts.purpose === 'team-aggregate') {
      return { ...opts, ok: true, text: this.aggregator(opts, this), stopReason: 'stop' }
    }
    return { ...opts, ok: true, text: '', stopReason: 'stop' }
  }
}

test('team planner: validates tree, dependencies and limits', () => {
  const cfg = teamConfig.teamConfig({ maxDepth: 2, minSubtasks: 2, maxSubtasks: 4, maxTasksPerRun: 12 })
  const ok = planner.validateAndBuildPlan(planWithChildren([
    leaf('a', '子任务A'),
    leaf('b', '子任务B', ['a']),
  ]), { objective: '总目标', config: cfg })
  assert.equal(ok.ok, true, JSON.stringify(ok.errors))
  assert.equal(ok.order.length, 3)
  const a = Object.values(ok.tasks).find((t) => t.key === 'a')
  const b = Object.values(ok.tasks).find((t) => t.key === 'b')
  assert.ok(a && b)
  assert.deepEqual(b.dependsOn, [a.id])
  assert.equal(ok.tasks[ok.rootId].children.length, 2)

  const one = planner.validateAndBuildPlan(planWithChildren([leaf('a', '只有一个')]), { objective: 'x', config: cfg })
  assert.equal(one.ok, false)
  const cycle = planner.validateAndBuildPlan(planWithChildren([
    leaf('a', 'A', ['b']),
    leaf('b', 'B', ['a']),
  ]), { objective: 'x', config: cfg })
  assert.equal(cycle.ok, false)
  assert.match(cycle.errors.join('；'), /成环/)
  const deep = planner.validateAndBuildPlan(planWithChildren([
    { ...leaf('a', 'A'), children: [leaf('a1', 'A1'), leaf('a2', 'A2')] },
    leaf('b', 'B'),
  ]), { objective: 'x', config: teamConfig.teamConfig({ maxDepth: 1 }) })
  assert.equal(deep.ok, false)
})

test('team runtime: tree execution, review rejection, rework, dependency order and upward aggregation', async () => {
  const spec = makeSpec('s-team-a')
  const plan = planWithChildren([
    leaf('a', '子任务A'),
    leaf('b', '子任务B', ['a']),
  ])
  let aWorker = 0
  const runner = new TeamFakeRunner({
    plan,
    worker: (opts) => {
      if (opts.prompt.includes('《子任务A》')) {
        aWorker++
        return aWorker === 1 ? 'A 初稿' : 'A 修正稿'
      }
      return 'B 完成'
    },
    reviewer: (opts, ctx) => {
      if (ctx.title === '子任务A' && ctx.n === 1) {
        return { verdict: 'needs_revision', feedback: '补上验证细节', summary: '需要返工' }
      }
      return { verdict: 'pass', feedback: '', summary: '通过' }
    },
    aggregator: () => '最终汇总：A 修正稿 + B 完成',
  })
  const runtime = new runtimeMod.TeamRuntime({ runner })
  const cwd = join(home, 'shared-ws')
  mkdirSync(cwd, { recursive: true })
  const res = await runtime.start({
    objective: '完成一个多步交付',
    sessionId: 's-team-a',
    cwd,
    parentAgent: null,
    wait: true,
    overrides: { maxDepth: 2, maxReviewRetries: 2, concurrency: 1 },
  })
  const board = res.board
  assert.equal(board.status, 'completed', board.error)
  assert.equal(board.tasks[board.rootId].output, '最终汇总：A 修正稿 + B 完成')
  const a = Object.values(board.tasks).find((t) => t.key === 'a')
  const b = Object.values(board.tasks).find((t) => t.key === 'b')
  assert.equal(a.status, 'completed')
  assert.equal(a.attempts, 2)
  assert.equal(a.reviews.length, 2)
  assert.equal(a.reviews[0].verdict, 'needs_revision')
  assert.equal(a.reviews[1].verdict, 'pass')
  assert.equal(b.status, 'completed')
  const workerTitles = runner.calls.filter((c) => c.purpose === 'team-worker').map((c) => /标题：《([^》]+)》/.exec(c.prompt)?.[1])
  assert.deepEqual(workerTitles, ['子任务A', '子任务A', '子任务B'])
  const workerCalls = runner.calls.filter((c) => c.purpose === 'team-worker')
  assert.ok(workerCalls.every((c) => c.workspace === cwd))
  assert.equal(teamStore.readBoard(board.id).status, 'completed')
  const updatedSpec = store.loadSpec(spec.id)
  assert.equal(updatedSpec.teamBoardId, board.id)
  assert.ok(updatedSpec.attempts.some((x) => x.kind === 'team-run' && x.boardId === board.id))
})

test('team runtime: review retries stop at maxReviewRetries and failures bubble upward', async () => {
  const plan = planWithChildren([
    leaf('a', '子任务A'),
    leaf('b', '子任务B', ['a']),
  ])
  const runner = new TeamFakeRunner({
    plan,
    worker: () => '未通过产物',
    reviewer: () => ({ verdict: 'needs_revision', feedback: '继续改', summary: '不通过' }),
  })
  const runtime = new runtimeMod.TeamRuntime({ runner })
  const res = await runtime.start({
    objective: '失败的树',
    sessionId: 's-team-fail',
    cwd: home,
    wait: true,
    overrides: { maxDepth: 2, maxReviewRetries: 1, concurrency: 1 },
  })
  const board = res.board
  assert.equal(board.status, 'failed')
  const a = Object.values(board.tasks).find((t) => t.key === 'a')
  const b = Object.values(board.tasks).find((t) => t.key === 'b')
  assert.equal(a.status, 'failed')
  assert.equal(a.attempts, 2)
  assert.equal(a.reviews.filter((r) => r.verdict === 'needs_revision').length, 2)
  assert.match(a.error, /maxReviewRetries=1/)
  assert.ok(['blocked', 'pending'].includes(b.status))
  assert.equal(runner.calls.filter((c) => c.purpose === 'team-worker').length, 2)
})

test('team runtime: planOnly stages the board; approve starts execution; background notifies parent', async () => {
  const plan = { title: '单任务', description: '直接完成', acceptance: ['完成'], role: '执行者', children: [] }
  const runner = new TeamFakeRunner({ plan, worker: () => '单任务完成', aggregator: () => '单任务完成' })
  const runtime = new runtimeMod.TeamRuntime({ runner })
  const staged = await runtime.start({
    objective: '单任务',
    sessionId: 's-team-stage',
    cwd: home,
    wait: false,
    planOnly: true,
    runner,
  })
  assert.equal(staged.staged, true)
  assert.equal(staged.board.status, 'staged')
  assert.equal(runner.calls.filter((c) => c.purpose === 'team-worker').length, 0)
  const done = await runtime.approve({ boardId: staged.boardId, wait: true, runner })
  assert.equal(done.board.status, 'completed')
  assert.ok(runner.calls.some((c) => c.purpose === 'team-worker'))
  assert.equal(done.board.result, '单任务完成')

  const notifications = []
  const parentAgent = { session: { id: 's-team-bg', header: { cwd: home } }, followup: (msg) => notifications.push(msg) }
  const runner2 = new TeamFakeRunner({ plan, worker: () => '后台完成', aggregator: () => '后台完成' })
  const runtime2 = new runtimeMod.TeamRuntime({ runner: runner2 })
  const bg = await runtime2.start({
    objective: '后台任务',
    sessionId: 's-team-bg',
    cwd: home,
    wait: false,
    parentAgent,
    runner: runner2,
    overrides: { maxReviewRetries: 0 },
  })
  assert.equal(bg.background, true)
  await bg.job.promise
  assert.equal(teamStore.readBoard(bg.boardId).status, 'completed')
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].source.kind, 'plugin:autospec-team')
  assert.match(notifications[0].content[0].text, /后台任务/)
})

test('team tool definitions are registered without conflicting names', async () => {
  const { createTeamToolDefinitions } = await import('../lib/team/tools.js')
  const defs = createTeamToolDefinitions({ engine: null, teamJobs: new Map() })
  assert.deepEqual(defs.map((d) => d.name), ['spec_team_start', 'spec_team_status', 'spec_team_approve'])
  assert.ok(prompts.workerPrompt({ boardId: 'b', task: { id: 't', title: 'x' } }).includes('任务板：b'))
})
