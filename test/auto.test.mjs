import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'spec-engine-auto-'))
process.env.DSH_HOME = home
process.env.DSH_AUTOSPEC_KB_ROOT = join(home, 'kb')

const auto = await import('../lib/auto.js')
const prompts = await import('../lib/prompts.js')
const kernel = await import('../lib/kernel.js')
const store = await import('../lib/store.js')
const indexMod = await import('../lib/index.js')

test.after(() => {
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

function fakeEngine(reply) {
  const llm = {
    async stream() {
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: reply }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const agents = {
    get: () => ({ model: { current: () => ({ provider: 'p', model: 'm' }) } }),
  }
  return { llm, agents, get: (n) => (n === 'llm' ? llm : n === 'agents' ? agents : undefined) }
}

function userMessage(id, text) {
  return {
    id,
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  }
}

test('auto: looksLikeSpec and inferSentiment', () => {
  assert.equal(auto.looksLikeSpec('谢谢'), false)
  assert.equal(auto.looksLikeSpec('今天好累'), false)
  assert.equal(auto.looksLikeSpec('帮我做一个记账小工具'), true)
  assert.equal(auto.looksLikeSpec('提醒我喝水'), false) // not a task yet
  assert.equal(auto.inferSentiment('不对，重做'), 'negative')
  assert.equal(auto.inferSentiment('谢谢，可以了'), 'positive')
  assert.equal(auto.inferSentiment('蓝色'), 'neutral')
})

test('auto: extractClarify reads clarify/questions arrays', () => {
  assert.deepEqual(prompts.extractClarify({ clarify: ['要安卓还是苹果？'] }), ['要安卓还是苹果？'])
  assert.deepEqual(prompts.extractClarify({ questions: ['a', 'b', 'c', 'd'] }), ['a', 'b', 'c'])
  assert.equal(prompts.extractClarify({ criteria: [] }), null)
})

test('auto: compileAutoSpec can ask questions when LLM returns clarify', async () => {
  const state = store.loadState()
  const res = await kernel.compileAutoSpec({
    text: '做一个能用的工具',
    zh: true,
    state,
    engine: fakeEngine('{"clarify":["你想在手机上用还是电脑上用？","主要给谁用？"]}'),
    sessionId: 's-test',
  })
  assert.equal(res.kind, 'clarify')
  assert.equal(res.questions.length, 2)
})

test('auto: compileAutoSpec returns contract when clear', async () => {
  const state = store.loadState()
  const reply = JSON.stringify({
    title: '练习本',
    interpretation: '我理解你要一个记录本',
    deliverable: '手机上的简单记录功能',
    criteria: [{ text: '能新建一条记录', check: '打开应用点新建并保存', type: 'observed' }],
    nonGoals: [],
    assumptions: [],
    firstStep: '先做新建按钮',
    risk: '范围变大',
    opinion: { stance: '同意', point: '可以先做最小版本' },
  })
  const res = await kernel.compileAutoSpec({
    text: '帮我做一个记录每天喝水的小功能',
    zh: true,
    state,
    engine: fakeEngine(reply),
    sessionId: 's-test',
  })
  assert.equal(res.kind, 'contract')
  assert.equal(res.contract.criteria.length, 1)
  assert.ok(res.contract.criteria[0].check)
})

test('auto: composeAutoNote says ask when unclear, no buttons, autonomous opinion/spark', () => {
  const state = store.defaultState()
  const spec = store.emptySpec({ sessionId: 's', text: '做个工具', title: '做个工具', policyVersion: 1, domain: '编程' })
  spec.criteria = [{ id: 'C1', text: '能运行', check: '运行命令', type: 'command', status: 'pending', evidenceIds: [] }]
  const clarify = auto.composeAutoNote({ state, queryText: '做个工具', zh: true, mode: 'clarify', spec, questions: ['给谁用？'] })
  assert.match(clarify, /先问清楚/)
  assert.match(clarify, /先不要动手/)
  const contract = auto.composeAutoNote({ state, queryText: '做个工具', zh: true, mode: 'contract', spec })
  assert.match(contract, /不要瞎猜/)
  assert.match(contract, /不要问用户“要不要做/)
  assert.match(contract, /灵机一动/)
  assert.match(contract, /spec_evidence/)
  assert.match(contract, /不要让用户点击任何按钮/)
  const repair = auto.composeAutoNote({ state, queryText: '不对', zh: true, mode: 'repair', spec, feedback: '不对' })
  assert.match(repair, /继续修复当前任务/)
})

test('auto: zero-click step creates spec, asks or contracts, handles negative and positive replies', async () => {
  store.saveState(store.defaultState())

  const first = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-auto' } }, messages: [userMessage('u1', '帮我做一个记账小工具')] },
  )
  assert.ok(first)
  assert.match(first, /自动任务协议/)
  let specs = store.listSpecs()
  const spec = specs.find((w) => w.sessionId === 's-auto')
  assert.ok(spec)
  assert.equal(spec.status, 'contracted')
  assert.ok(spec.criteria.length >= 1)

  // Same message id is processed only once.
  const dup = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-auto' } }, messages: [userMessage('u1', '帮我做一个记账小工具')] },
  )
  assert.equal(dup, null)

  // Negative feedback reopens the same spec and produces a repair note.
  const neg = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-auto' } }, messages: [userMessage('u2', '不对，重做')] },
  )
  assert.match(neg, /继续修复当前任务/)
  let w = store.loadSpec(spec.id)
  assert.equal(w.status, 'reopened')

  // Positive feedback accepts the spec.
  await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-auto' } }, messages: [userMessage('u3', '谢谢，可以了')] },
  )
  w = store.loadSpec(spec.id)
  assert.equal(w.status, 'accepted')
})

test('auto: clarify answer path recompiles the same spec instead of creating a new one', async () => {
  store.saveState(store.defaultState())
  const state = store.loadState()
  const spec = store.emptySpec({ sessionId: 's-clarify', text: '做个工具', title: '做个工具', policyVersion: state.rsi.version })
  spec.status = 'clarify'
  spec.clarifyQuestions = ['给谁用？']
  spec.criteria = []
  store.saveSpec(spec)

  const note = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-clarify' } }, messages: [userMessage('c1', '给老人用的')] },
  )
  assert.match(note, /自动任务协议/)
  const all = store.listSpecs().filter((w) => w.sessionId === 's-clarify')
  assert.equal(all.length, 1)
  assert.equal(all[0].id, spec.id)
  assert.equal(all[0].status, 'contracted')
  assert.ok(all[0].criteria.length >= 1)
})
