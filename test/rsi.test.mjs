import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'autospec-rsi-'))
process.env.DSH_HOME = home
process.env.DSH_AUTOSPEC_KB_ROOT = join(home, '知识库')
process.env.DSH_AUTOSPEC_WORKSPACE = join(home, 'workspace')
mkdirSync(process.env.DSH_AUTOSPEC_WORKSPACE, { recursive: true })

const surface = await import('../lib/rsi/surface.js')
const ledgerMod = await import('../lib/rsi/ledger.js')
const store = await import('../lib/store.js')
const kb = await import('../lib/kb/store.js')
const kbQuery = await import('../lib/kb/query.js')
const kbCapture = await import('../lib/kb/capture.js')
const tasks = await import('../lib/rsi/tasks.js')
const runtimeMod = await import('../lib/rsi/runtime.js')
const rsiStore = await import('../lib/rsi/store.js')
const rsiState = await import('../lib/rsi/state.js')

test.after(() => {
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

class FakeRunner {
  constructor() {
    this.calls = []
  }

  async run({ label, purpose, workspace, harness, prompt }) {
    this.calls.push({ label, purpose, workspace, prompt, harness: Boolean(harness) })
    if (purpose === 'solver') {
      writeFileSync(join(workspace, `result-${String(label).replace(/[^a-z0-9_-]/gi, '_')}.txt`), `done ${label}\n`, 'utf8')
      return { label, ok: true, text: `完成 ${label}`, trajectory: `solver ${label} trajectory`, stopReason: 'stop' }
    }
    if (purpose.startsWith('propose')) {
      const file = join(workspace, 'context', 'harness', 'memory.md')
      writeFileSync(file, `${readFileSync(file, 'utf8')}\n- ${label} 的提案\n`, 'utf8')
      return { label, ok: true, text: `<notes>${label} 修改了 memory.md</notes>`, trajectory: `propose ${label}`, stopReason: 'stop' }
    }
    if (purpose === 'compose') {
      const file = join(workspace, 'context', 'harness', 'memory.md')
      writeFileSync(file, `${readFileSync(file, 'utf8')}\n- 组合 ${label}\n`, 'utf8')
      return { label, ok: true, text: `<notes>组合 ${label}</notes>`, trajectory: `compose ${label}`, stopReason: 'stop' }
    }
    if (purpose === 'select') {
      const dir = join(workspace, 'context', 'candidates')
      const ids = readdirSync(dir).map((n) => n.replace(/\.md$/, '')).sort()
      return { label, ok: true, text: "```choice\n" + ids[0] + "\n```\n<why>选了 " + ids[0] + "</why>", trajectory: 'select', stopReason: 'stop' }
    }
    if (purpose === 'reflect') {
      return {
        label,
        ok: true,
        text: '<experience>{"cue":"类似任务","lesson":"先写最小验证","evidence":"两次试跑对比","confidence":"中"}</experience><edits>helped</edits>',
        trajectory: 'reflect',
        stopReason: 'stop',
      }
    }
    return { label, ok: true, text: '', trajectory: '', stopReason: 'stop' }
  }
}

function makeSpec(id) {
  return {
    id,
    title: '测试任务',
    anchor: '做一个测试任务',
    domain: '编程',
    criteria: [{ id: 'C1', text: '结果存在', check: '检查文件', type: 'file' }],
    evidence: [],
    attempts: [],
    status: 'contracted',
  }
}

function makeTaskPackage() {
  const src = join(home, 'source')
  mkdirSync(src, { recursive: true })
  writeFileSync(join(src, 'input.txt'), 'hello\n', 'utf8')
  const state = store.loadState()
  const spec = makeSpec('spec-rsi-test')
  const res = tasks.captureTaskPackage({ spec, cwd: src, taskText: '做一个测试任务', state })
  assert.equal(res.ok, true)
  return { spec, state }
}

test('surface: seed tree valid and bad skill/path rejected', () => {
  const tree = surface.seedTree()
  assert.equal(surface.validateTree(tree).ok, true)
  const bad = { ...tree, 'system.md': `${tree['system.md']}\n{{template}}` }
  assert.equal(surface.validateTree(bad).ok, false)
  const unknown = { ...tree, 'nope.md': 'x' }
  assert.equal(surface.validateTree(unknown).ok, false)
  const skill = { ...tree, 'skills/demo/SKILL.md': '# Demo\n' }
  assert.equal(surface.validateTree(skill).ok, false)
  const okSkill = surface.validateTree({ ...skill, 'system.md': `${tree['system.md']}\n使用 demo 技能。` })
  assert.equal(okSkill.ok, true)
})

test('ledger: enforces 4k/3k identity and duplicate labels', () => {
  const l = new ledgerMod.Ledger({ mode: 'seq', taskId: 't', k: 1 })
  for (const x of ['base1', 'inv1', 'dom1', 'c1']) l.rollout(x)
  for (const x of ['inv1', 'dom1', 'c1']) l.session(x)
  assert.equal(l.assertIdentity(), true)
  l.session('extra')
  assert.throws(() => l.assertIdentity(), ledgerMod.BudgetError)
})

test('rsi: full sequential k=1 flow with fake child agents', async () => {
  const { spec } = makeTaskPackage()
  const runner = new FakeRunner()
  const runtime = new runtimeMod.RsiRuntime({ runner })
  const sum = await runtime.refineTask({ taskId: spec.id, k: 1, mode: 'sequential' })
  assert.equal(sum.status, 'completed', JSON.stringify(sum))
  assert.equal(sum.ledger.R, 4)
  assert.equal(sum.ledger.P, 3)
  assert.ok(sum.selected)
  assert.ok(sum.experience?.lesson)
  assert.equal(runner.calls.some((c) => c.purpose === 'select'), false)
  assert.equal(runner.calls.some((c) => c.purpose === 'reflect'), true)
  assert.equal(sum.chosenIsBase, false)
  const state = store.loadState()
  assert.ok(state.rsi.adopted['编程']?.version >= 2)
  assert.ok(existsSync(rsiStore.libraryDomainDir('编程')))
  const dirs = readdirSync(rsiStore.libraryDomainDir('编程'))
  assert.ok(dirs.includes('INDEX.md'))
  const adopted = rsiStore.readAdoptedTree('编程')
  assert.ok(adopted['memory.md'].includes('组合 c1'))
})

test('rsi: parallel k=2 uses blind selection and ledger', async () => {
  const { spec } = makeTaskPackage()
  const runner = new FakeRunner()
  const runtime = new runtimeMod.RsiRuntime({ runner })
  const sum = await runtime.refineTask({ taskId: spec.id, k: 2, mode: 'parallel' })
  assert.equal(sum.status, 'completed', JSON.stringify(sum))
  assert.equal(sum.ledger.R, 8)
  assert.equal(sum.ledger.P, 6)
  const sel = runner.calls.filter((c) => c.purpose === 'select')
  assert.equal(sel.length, 1)
  assert.ok(sum.selection.idMap)
  assert.ok(Object.keys(sum.selection.idMap).length >= 2)
})

test('kb: write, search, and failure downgrade after two distinct failed tasks', () => {
  kb.ensureKb()
  const entry = kb.writeEntry({
    projectType: 'DSH插件与环境',
    contentType: '成功案例',
    title: '成功的办法',
    summary: '可用做法',
    body: '先检查配置，再重启引擎。',
    tags: ['测试'],
    source: 'test',
    status: 'active',
    failCount: 0,
    failedSpecs: [],
  })
  const hits = kbQuery.searchKnowledge({ queryText: '检查配置重启引擎', limit: 3 })
  assert.ok(hits.some((h) => h.id === entry.id))
  kbCapture.noteKnowledgeOutcome({ id: 's1', kbInjected: [{ id: entry.id }] }, 'reopened')
  assert.equal(kb.findEntry(entry.id).failCount, 1)
  kbCapture.noteKnowledgeOutcome({ id: 's2', kbInjected: [{ id: entry.id }] }, 'reopened')
  const after = kb.findEntry(entry.id)
  assert.equal(after.status, 'invalid')
  assert.equal(after.failCount, 2)
  const pit = kb.loadIndex().entries.find((e) => e.source === `downgrade:${entry.id}`)
  assert.ok(pit)
  assert.equal(pit.contentType, '踩坑经历')
  const search = kbQuery.searchKnowledge({ queryText: '检查配置重启引擎', limit: 3 })
  assert.equal(search.some((h) => h.id === entry.id), false)
})

test('kb: deterministic outcome capture needs no model call', () => {
  const spec = {
    id: 's-kb',
    title: '修复示例',
    anchor: '修一下',
    domain: '编程',
    interpretation: '修好它',
    deliverable: '通过测试',
    criteria: [{ id: 'C1', text: '通过', check: '跑测试', type: 'command' }],
    evidence: [{ id: 'E1', summary: '测试输出' }],
    attempts: [{ kind: 'review', allPass: true, summary: '全部通过' }],
    status: 'accepted',
  }
  const e = kbCapture.captureSpecOutcome(spec, 'accepted', { state: store.loadState() })
  assert.ok(e)
  assert.equal(e.contentType, '成功案例')
  assert.ok(kbQuery.searchKnowledge({ queryText: '修复示例', limit: 3 }).some((h) => h.id === e.id))
})

test('autoSpecStep: captures task package but never auto-injects cross-session knowledge', async () => {
  const indexMod = await import('../lib/index.js')
  const src = join(home, 'taskwork')
  mkdirSync(src, { recursive: true })
  writeFileSync(join(src, 'a.txt'), 'a\n', 'utf8')
  const entry = kb.writeEntry({
    projectType: '通用',
    contentType: '经验说明',
    title: '整理照片的稳妥做法',
    summary: '先按日期分组，再按地点整理',
    body: '按日期分组后再按地点整理，最后检查重复照片。',
    tags: ['照片'],
    source: 'test',
    status: 'active',
    failCount: 0,
    failedSpecs: [],
  })
  const msg = {
    id: 'u-kb-1',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: '帮我整理照片，按日期和地点。' }],
  }
  const note = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-kb-step', header: { cwd: src } } }, messages: [msg] },
  )
  assert.ok(note)
  assert.equal(note.includes(entry.id), false)
  const spec = store.listSpecs().find((s) => s.sessionId === 's-kb-step')
  assert.ok(spec)
  assert.equal(spec.kbInjected?.length, 0)
  assert.equal(spec.rsiTaskPackage?.captured, true)
  assert.ok(existsSync(join(rsiStore.taskDir(spec.id), 'source', 'a.txt')))
  assert.equal(tasks.loadTaskPackage(spec.id).sessionId, 's-kb-step')
  const { createMemoryToolDefinitions } = await import('../lib/memory/tools.js')
  const memSearch = createMemoryToolDefinitions().find((d) => d.name === 'mem_search')
  const sessionOnly = await memSearch.execute({ query: '整理照片 日期 地点' }, { agent: { session: { id: 's-kb-step' } } })
  assert.equal(sessionOnly.text.includes(entry.id), false)
  const explicit = await memSearch.execute({ query: '整理照片 日期 地点', scope: 'global' }, { agent: { session: { id: 's-kb-step' } } })
  assert.ok(explicit.text.includes(entry.id))
})

test('autoSpecStep: internal RSI session is skipped', async () => {
  const indexMod = await import('../lib/index.js')
  const note = await indexMod.autoSpecStep(
    { engine: null },
    {
      agent: { session: { id: 'session-asrsi-test', header: { cwd: home } } },
      messages: [{ id: 'u-rsi-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我做任务' }] }],
    },
  )
  assert.equal(note, null)
})

test('idle light pass: at most one model call, pending only; no new outcomes means no call', async () => {
  const idle = await import('../lib/rsi/idle.js')
  const spec = store.emptySpec({ sessionId: 's-light', text: '轻量任务', title: '轻量任务', policyVersion: 1, domain: '编程' })
  spec.status = 'accepted'
  spec.attempts = [{ at: Date.now(), kind: 'review', allPass: true, summary: '通过' }]
  store.saveSpec(spec)
  const state = store.loadState()
  state.rsi.lastLightAt = 0
  state.rsi.lastRoute = { provider: 'p', model: 'm' }
  state.rsi.lastOutcomeAt = Date.now()
  store.saveState(state)
  let calls = 0
  const fake = {
    llm: {
      async stream() {
        calls++
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '{"knowledge":[{"contentType":"经验说明","title":"轻量经验","summary":"摘要","body":"做法"}],"proposal":"可以试试新的护栏"}' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
    agents: null,
  }
  const res = await idle.runLightPass({ engine: fake }, { now: Date.now() })
  assert.equal(res.ran, true)
  assert.equal(calls, 1)
  const next = await idle.runLightPass({ engine: fake }, { now: Date.now() + 1000 })
  assert.equal(next.ran, false)
  assert.equal(calls, 1)
  assert.ok(existsSync(join(home, 'autospec', 'rsi', 'pending')))
})

test('rsi tools: status and report are exposed and readable', async () => {
  const { createRsiToolDefinitions } = await import('../lib/rsi/tools.js')
  const shared = { engine: null, rsiJobs: new Map() }
  const defs = createRsiToolDefinitions(shared)
  assert.deepEqual(defs.map((d) => d.name), [
    'spec_rsi_refine', 'spec_rsi_status', 'spec_rsi_reset', 'spec_rsi_judge', 'spec_rsi_report',
  ])
  const status = await defs.find((d) => d.name === 'spec_rsi_status').execute({}, {})
  assert.match(status.text, /RSI 状态/)
  const report = await defs.find((d) => d.name === 'spec_rsi_report').execute({}, {})
  assert.match(report.text, /Harness² 运行报告/)
  const refused = await defs.find((d) => d.name === 'spec_rsi_reset').execute({ confirm: false }, {})
  assert.match(refused.text, /confirm/)
})
