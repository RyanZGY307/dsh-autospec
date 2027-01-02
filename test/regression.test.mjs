import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'autospec-regression-'))
process.env.DSH_HOME = home
process.env.DSH_AUTOSPEC_KB_ROOT = join(home, 'kb')
process.env.DSH_AUTOSPEC_WORKSPACE = join(home, 'workspace')
mkdirSync(process.env.DSH_AUTOSPEC_WORKSPACE, { recursive: true })

const store = await import('../lib/store.js')
const idle = await import('../lib/rsi/idle.js')
const auto = await import('../lib/auto.js')
const context = await import('../lib/context.js')
const indexMod = await import('../lib/index.js')

test.after(() => {
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {
    // ignore test-home cleanup failure
  }
})

function makeAcceptedSpec(id, sessionId) {
  const spec = store.emptySpec({ sessionId, text: '轻量任务', title: '轻量任务', policyVersion: 1, domain: '编程' })
  spec.status = 'accepted'
  spec.attempts = [{ at: Date.now(), kind: 'review', allPass: true, summary: '通过' }]
  store.saveSpec(spec)
  return spec
}

function userMessage(id, text) {
  return {
    id,
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  }
}

test('idle: state changed during the model await is not overwritten', async () => {
  store.saveState(store.defaultState())
  makeAcceptedSpec('spec-concurrent', 's-concurrent')
  const before = store.loadState()
  before.rsi.lastLightAt = 0
  before.rsi.lastRoute = { provider: 'p1', model: 'm1' }
  before.rsi.lastOutcomeAt = Date.now()
  store.saveState(before)

  let releaseModel
  const gate = new Promise((resolve) => { releaseModel = resolve })
  let notifyStarted
  const started = new Promise((resolve) => { notifyStarted = resolve })
  const fake = {
    llm: {
      async stream() {
        notifyStarted()
        await gate
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '{"knowledge":[],"proposal":"试试新护栏"}' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
    agents: null,
  }

  const now = Date.now() + 50_000
  const running = idle.runLightPass({ engine: fake }, { now })
  await started
  // The main conversation writes state while the idle model call is in flight.
  store.mutateState((fresh) => {
    fresh.sessions['s-other'] = { lastUserMessageId: 'u-99' }
    fresh.rsi.lastRoute = { provider: 'p2', model: 'm2' }
  })
  releaseModel()
  const res = await running

  assert.equal(res.ran, true)
  const after = store.loadState()
  assert.equal(after.sessions['s-other'].lastUserMessageId, 'u-99')
  assert.deepEqual(after.rsi.lastRoute, { provider: 'p2', model: 'm2' })
  assert.equal(after.rsi.lastLightAt, now)
  assert.equal(after.rsi.pending[after.rsi.pending.length - 1].knowledgeAdded, 0)
})

test('idle: an aborted pass writes no pending file and does not advance lastLightAt', async () => {
  store.saveState(store.defaultState())
  makeAcceptedSpec('spec-abort', 's-abort')
  const before = store.loadState()
  before.rsi.lastLightAt = 111
  before.rsi.lastRoute = { provider: 'p', model: 'm' }
  before.rsi.lastOutcomeAt = Date.now()
  store.saveState(before)

  const controller = new AbortController()
  const fake = {
    llm: {
      stream() {
        return (async function* () {
          await new Promise((_, reject) => {
            controller.signal.addEventListener('abort', () => {
              const err = new Error('aborted')
              err.name = 'AbortError'
              reject(err)
            }, { once: true })
          })
        })()
      },
    },
    agents: null,
  }
  const pendingDir = join(home, 'autospec', 'rsi', 'pending')
  const countPending = () => (existsSync(pendingDir) ? readdirSync(pendingDir).length : 0)
  const beforeCount = countPending()

  const running = idle.runLightPass({ engine: fake }, { now: Date.now() + 9000, signal: controller.signal })
  setTimeout(() => controller.abort(), 20)
  const res = await running

  assert.equal(res.ran, false)
  assert.equal(res.reason, 'aborted')
  const after = store.loadState()
  assert.equal(after.rsi.lastLightAt, 111)
  assert.equal(countPending(), beforeCount)
})

test('idle: early exit with no new outcome does not rewrite state.json', async () => {
  store.saveState(store.defaultState())
  const state = store.loadState()
  state.rsi.lastLightAt = 500
  state.rsi.lastOutcomeAt = 500
  store.saveState(state)

  const file = join(home, 'autospec', 'state.json')
  const textBefore = readFileSync(file, 'utf8')
  const old = new Date(Date.now() - 60_000)
  utimesSync(file, old, old)
  const mtimeBefore = statSync(file).mtimeMs

  const res = await idle.runLightPass({ engine: null }, { now: 999_999 })

  assert.equal(res.ran, false)
  assert.equal(res.reason, 'no-new-outcomes')
  assert.equal(readFileSync(file, 'utf8'), textBefore)
  assert.equal(statSync(file).mtimeMs, mtimeBefore)
})

test('store: listSpecs returns isolated copies so callers cannot poison the cache', () => {
  const spec = store.emptySpec({ sessionId: 's-clone', text: '原始标题', title: '原始标题', policyVersion: 1 })
  store.saveSpec(spec)

  const first = store.listSpecs().find((w) => w.id === spec.id)
  first.title = '被调用方改掉了'
  first.criteria.push({ id: 'C1', text: 'x', check: 'y' })

  const second = store.listSpecs().find((w) => w.id === spec.id)
  assert.equal(second.title, '原始标题')
  assert.equal(second.criteria.length, 0)
})

test('apply: effect cleanup flushes context events still waiting in the 250ms queue', async () => {
  const disposers = []
  const handlers = {}
  const engineCtx = {
    agents: { get: () => undefined },
    llm: { stream: async () => { throw new Error('no model in test') } },
    get: () => undefined,
    on: (name, fn) => { handlers[name] = fn },
    effect: (fn) => { disposers.push(fn()) },
    logger: { warn() {} },
  }
  const ctx = { inject: (_deps, cb) => cb(engineCtx) }
  indexMod.apply(ctx)

  assert.ok(handlers['session/event'])
  handlers['session/event'](
    { id: 's-cleanup' },
    {
      seq: 42,
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text: '待落盘的上下文细节-CLEANUP' }] } },
    },
  )

  const file = join(home, 'autospec', 'context', 's-cleanup.jsonl')
  assert.equal(existsSync(file), false)
  for (const dispose of disposers) {
    if (typeof dispose === 'function') dispose()
  }
  assert.equal(existsSync(file), true)
  assert.match(readFileSync(file, 'utf8'), /待落盘的上下文细节-CLEANUP/)
})

test('auto: English requests are recognized and notes use English templates', () => {
  assert.equal(auto.looksLikeSpec('build me a todo app'), true)
  assert.equal(auto.looksLikeSpec('fix the login bug in auth.js'), true)
  assert.equal(auto.looksLikeSpec('please create a report tool'), true)
  assert.equal(auto.looksLikeSpec('I like this app'), false)
  assert.equal(auto.looksLikeSpec('hello'), false)

  const state = store.defaultState()
  const spec = store.emptySpec({ sessionId: 's-en', text: 'build me a todo app', title: 'Todo app', policyVersion: 1, domain: '通用' })
  spec.lang = 'en'
  spec.status = 'contracted'
  spec.criteria = [{ id: 'C1', text: 'App opens', check: 'run it', type: 'observed', status: 'pending', evidenceIds: [] }]
  store.saveSpec(spec)

  const contractNote = auto.composeAutoNote({ state, queryText: spec.anchor, zh: false, mode: 'contract', spec })
  assert.match(contractNote, /\[AutoSpec · Contract active/)
  assert.match(contractNote, /Internal acceptance criteria/)
  assert.doesNotMatch(contractNote, /自动任务协议|验收清单|工作规则（当前 Harness/)

  const clarifyNote = auto.composeAutoNote({ state, queryText: spec.anchor, zh: false, mode: 'clarify', spec, questions: ['Which platform?'] })
  assert.match(clarifyNote, /\[AutoSpec · Ask first/)
  assert.doesNotMatch(clarifyNote, /自动任务协议/)

  const repairNote = auto.composeAutoNote({ state, queryText: spec.anchor, zh: false, mode: 'repair', spec, feedback: 'does not work' })
  assert.match(repairNote, /\[AutoSpec · Continue fixing/)
  assert.doesNotMatch(repairNote, /自动任务协议/)

  const note = context.buildContextNote({ state, specs: [spec], sessionId: 's-en', queryText: 'build me a todo app', zh: false })
  assert.match(note, /User profile:/)
  assert.match(note, /Current task/)
  assert.doesNotMatch(note, /用户画像|当前任务《/)
})

test('autoSpecStep: a Chinese clarify round keeps Chinese when the answer is "REST API"', async () => {
  store.saveState(store.defaultState())
  const state = store.loadState()
  const spec = store.emptySpec({ sessionId: 's-lang', text: '做一个接口', title: '做一个接口', policyVersion: state.rsi.version })
  spec.status = 'clarify'
  spec.clarifyQuestions = ['你的接口用什么技术？']
  store.saveSpec(spec)

  const note = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-lang' } }, messages: [userMessage('lang-1', 'REST API')] },
  )
  assert.match(note, /自动任务协议/)
  assert.doesNotMatch(note, /\[AutoSpec · Contract active/)
  assert.equal(store.loadSpec(spec.id).lang, 'zh')
})

test('autoSpecStep: a Chinese clarify round keeps Chinese when the answer is "PostgreSQL"', async () => {
  store.saveState(store.defaultState())
  const state = store.loadState()
  const spec = store.emptySpec({ sessionId: 's-lang-2', text: '选一个数据库', title: '选一个数据库', policyVersion: state.rsi.version })
  spec.status = 'clarify'
  spec.clarifyQuestions = ['用哪种数据库？']
  store.saveSpec(spec)

  const note = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-lang-2' } }, messages: [userMessage('lang-2', 'PostgreSQL')] },
  )
  assert.match(note, /自动任务协议/)
  assert.equal(store.loadSpec(spec.id).lang, 'zh')
})

test('auto: negative English phrases are classified as negative, not positive', () => {
  assert.equal(auto.inferSentiment('not great'), 'negative')
  assert.equal(auto.inferSentiment("doesn't work"), 'negative')
  assert.equal(auto.inferSentiment('this does not work at all'), 'negative')
  assert.equal(auto.inferSentiment('it is broken'), 'negative')
  assert.equal(auto.inferSentiment('不好用'), 'negative')
  assert.equal(auto.inferSentiment('没用'), 'negative')
  assert.equal(auto.inferSentiment('thanks, works great'), 'positive')
})

test('jobs: pruneJobs keeps running jobs and caps finished history at 50', async () => {
  const { pruneJobs } = await import('../lib/jobs.js')
  const map = new Map()
  for (let i = 0; i < 80; i++) map.set(`done-${i}`, { status: 'completed', finishedAt: i })
  map.set('running-1', { status: 'running', startedAt: 1000 })

  pruneJobs(map)

  assert.equal(map.size, 50)
  assert.equal(map.has('running-1'), true)
  assert.equal(map.has('done-0'), false)
  assert.equal(map.has('done-79'), true)
})
