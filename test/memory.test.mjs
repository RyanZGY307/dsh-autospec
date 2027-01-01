import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'autospec-memory-'))
process.env.DSH_HOME = home
process.env.DSH_AUTOSPEC_KB_ROOT = join(home, 'kb')
process.env.DSH_AUTOSPEC_WORKSPACE = join(home, 'workspace')
mkdirSync(process.env.DSH_AUTOSPEC_WORKSPACE, { recursive: true })

const store = await import('../lib/store.js')
const memStore = await import('../lib/memory/store.js')
const memCapture = await import('../lib/memory/capture.js')
const memCard = await import('../lib/memory/card.js')
const memSearch = await import('../lib/memory/search.js')
const memTools = await import('../lib/memory/tools.js')
const context = await import('../lib/context.js')
const surface = await import('../lib/rsi/surface.js')
const rsiContext = await import('../lib/rsi/context.js')

test.after(() => {
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

function makeSpec({ id, sessionId, title, anchor, criterion, status = 'contracted', projectType }) {
  const spec = store.emptySpec({ id, sessionId, text: anchor, title, policyVersion: 1, domain: '编程' })
  spec.status = status
  spec.projectType = projectType || '通用'
  spec.taskText = anchor
  spec.criteria = criterion ? [{ id: 'C1', text: criterion, check: '检查界面', type: 'observed', status: 'pending', evidenceIds: [] }] : []
  spec.assumptions = ['默认只改界面']
  store.saveSpec(spec)
  return spec
}

test('memory card: current task and pinned facts win; other sessions never enter', () => {
  const a = makeSpec({ id: 'spec-mem-a', sessionId: 'sess-mem-a', title: '修复登录按钮', anchor: '帮我修复登录按钮', criterion: '验收机器细节' })
  makeSpec({ id: 'spec-mem-b', sessionId: 'sess-mem-b', title: '其他会话', anchor: '其他会话的秘密：数据库密码' })
  memCapture.noteUserMessage('sess-mem-a', '记住：不要改数据库', { seq: 1 })
  memCapture.noteUserMessage('sess-mem-a', '补充：只改样式', { seq: 2 })
  const state = store.loadState()
  const card = memCard.buildSessionMemoryCard({ sessionId: 'sess-mem-a', state, specs: store.listSpecs(), mode: 'normal' })
  assert.match(card, /修复登录按钮/)
  assert.match(card, /不要改数据库/)
  assert.match(card, /只改样式/)
  assert.doesNotMatch(card, /其他会话的秘密/)
  assert.match(card, /mem_search/)
  const restore = memCard.buildSessionMemoryCard({ sessionId: 'sess-mem-a', state, specs: store.listSpecs(), mode: 'restore' })
  assert.match(restore, /上下文压缩后的记忆恢复/)
  const proposal = memCard.buildProposalMemory({ sessionId: 'sess-mem-a', specs: store.listSpecs() })
  assert.match(proposal, /不要改数据库/)
  assert.doesNotMatch(proposal, /验收机器细节/)
  assert.doesNotMatch(proposal, /其他会话的秘密/)
  assert.ok(a)
})

test('memory search: session details work; project/global require explicit scope', () => {
  context.recordContextEvent('sess-mem-a', {
    seq: 5,
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: '旧实现细节：登录按钮是 .login-btn，蓝色背景。' }] } },
  })
  const sessionHits = memSearch.memorySearch({ sessionId: 'sess-mem-a', query: 'login-btn', scope: 'session' })
  assert.ok(sessionHits.some((h) => h.id === 'sess:5'))
  const full = memSearch.readMemoryHit({ sessionId: 'sess-mem-a', scope: 'session', id: 'sess:5' })
  assert.match(full.text, /旧实现细节/)

  memStore.writeProjectEntry({ projectType: '项目甲', title: '甲项目按钮决定', summary: '按钮用蓝色', body: '按钮采用蓝色，数据库不动', tags: ['登录'] })
  memStore.writeProjectEntry({ projectType: '项目乙', title: '乙项目秘密', summary: '其他项目', body: '其他项目的秘密', tags: ['秘密'] })

  const defaultScope = memSearch.memorySearch({ sessionId: 'sess-mem-a', query: '按钮', scope: 'session' })
  assert.equal(defaultScope.some((h) => h.type === 'project-memory'), false)
  const projectHits = memSearch.memorySearch({ sessionId: 'sess-mem-a', query: '按钮', scope: 'project', projectType: '项目甲' })
  assert.ok(projectHits.some((h) => h.type === 'project-memory' && h.title === '甲项目按钮决定'))
  assert.equal(projectHits.some((h) => h.title === '乙项目秘密'), false)
  const globalHits = memSearch.memorySearch({ sessionId: 'sess-mem-a', query: '秘密', scope: 'global' })
  assert.ok(globalHits.some((h) => h.title === '乙项目秘密'))
})

test('memory tools: mem_search defaults to session; mem_save + cross-scope read work', async () => {
  makeSpec({ id: 'spec-mem-c', sessionId: 'sess-mem-c', title: '保存测试', anchor: '测试记忆保存', projectType: '项目甲' })
  const defs = memTools.createMemoryToolDefinitions()
  const search = defs.find((d) => d.name === 'mem_search')
  const read = defs.find((d) => d.name === 'mem_read')
  const save = defs.find((d) => d.name === 'mem_save')
  const exec = { agent: { session: { id: 'sess-mem-c' } } }
  const saved = await save.execute({ title: '用户偏好', body: '记住：界面保持浅色', scope: 'project' }, exec)
  assert.match(saved.text, /已保存记忆/)
  const defaultResult = await search.execute({ query: '浅色' }, exec)
  assert.equal(defaultResult.text.includes('用户偏好'), false)
  const projectResult = await search.execute({ query: '浅色', scope: 'project' }, exec)
  assert.match(projectResult.text, /用户偏好/)
  const idMatch = /id=(mem_[a-z0-9_.-]+)/i.exec(projectResult.text)
  assert.ok(idMatch)
  const full = await read.execute({ id: idMatch[1], scope: 'project' }, exec)
  assert.match(full.text, /界面保持浅色/)
})

test('rsi proposal context gets task_memory.md but never criteria', () => {
  const spec = makeSpec({ id: 'spec-mem-h2', sessionId: 'sess-mem-h2', title: '界面任务', anchor: '改一下登录按钮', criterion: '验收机密不能进提案' })
  memCapture.noteUserMessage('sess-mem-h2', '补充：只改界面，不碰后端', { seq: 1 })
  const root = join(home, 'rsi-context')
  rsiContext.buildProposalContext({
    root,
    prompt: 'proposal',
    task: { taskId: spec.id, sessionId: 'sess-mem-h2', taskText: spec.anchor, domain: '编程' },
    harness: surface.seedTree(),
    runs: [],
    domain: '编程',
  })
  const file = join(root, 'context', 'task_memory.md')
  assert.ok(existsSync(file))
  const text = readFileSync(file, 'utf8')
  assert.match(text, /只改界面/)
  assert.doesNotMatch(text, /验收机密/)
})

test('compaction event triggers restore card on next pre-step', async () => {
  const indexMod = await import('../lib/index.js')
  const spec = makeSpec({ id: 'spec-mem-restore', sessionId: 'sess-mem-restore', title: '压缩测试任务', anchor: '继续完成压缩任务' })
  memCapture.noteUserMessage('sess-mem-restore', '记住：压缩后还要看这个细节', { seq: 1 })
  const handlers = {}
  const disposers = []
  const engineCtx = {
    agents: {},
    llm: {},
    get: (name) => (name === 'tools' ? { register: () => {} } : undefined),
    on: (name, fn) => { handlers[name] = fn },
    effect: (fn) => {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
    },
    logger: { warn: () => {} },
  }
  indexMod.apply({ inject: (_deps, cb) => cb(engineCtx) })
  try {
    handlers['session/event']({ id: 'sess-mem-restore' }, {
      type: 'compaction/summary',
      seq: 2,
      data: { compactionId: 'cmp-1', summary: '摘要：旧对话已被压缩' },
    })
    const decision = await handlers['agent/pre-step'](
      { agent: { session: { id: 'sess-mem-restore' } }, messages: [] },
      async () => ({ messages: [] }),
    )
    assert.equal(decision.messages.length, 1)
    const msg = decision.messages[0]
    assert.equal(msg.source.kind, 'autospec')
    assert.equal(msg.source.form, 'memory')
    assert.match(msg.content[0].text, /上下文压缩后的记忆恢复/)
    assert.match(msg.content[0].text, /压缩测试任务/)
    assert.match(msg.content[0].text, /压缩后还要看这个细节/)
    const second = await handlers['agent/pre-step'](
      { agent: { session: { id: 'sess-mem-restore' } }, messages: [] },
      async () => ({ messages: [] }),
    )
    assert.equal(second.messages.length, 0)
  } finally {
    for (const d of disposers) {
      try { d() } catch { /* ignore */ }
    }
  }
})

test('mem_search records explicitly consulted success-cases for later failure downgrade', async () => {
  const kbStore = await import('../lib/kb/store.js')
  const spec = makeSpec({ id: 'spec-consult', sessionId: 'sess-consult', title: '按钮颜色', anchor: '把按钮改成蓝色' })
  const entry = kbStore.writeEntry({
    projectType: '通用',
    contentType: '成功案例',
    title: '蓝色按钮做法',
    summary: '按钮蓝色更清楚',
    body: '按钮改用深蓝色，边框保持浅色。',
    tags: ['按钮', '蓝色'],
    source: 'test',
    status: 'active',
    failCount: 0,
    failedSpecs: [],
  })
  const defs = memTools.createMemoryToolDefinitions()
  const search = defs.find((d) => d.name === 'mem_search')
  const result = await search.execute({ query: '按钮 深蓝色', scope: 'global' }, { agent: { session: { id: 'sess-consult' } } })
  assert.ok(result.text.includes(entry.id))
  const updated = store.loadSpec(spec.id)
  assert.ok(updated.kbInjected.some((x) => x.id === entry.id))
})
