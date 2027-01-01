import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'wish-engine-test-'))
process.env.DSH_HOME = home

const P = await import('../lib/prompts.js')
const policy = await import('../lib/policy.js')
const profile = await import('../lib/profile.js')
const store = await import('../lib/store.js')
const kernel = await import('../lib/kernel.js')
const skills = await import('../lib/skills.js')
const context = await import('../lib/context.js')

test.after(() => {
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

test('prompts: parse JSON object out of fences/text', () => {
  const parsed = P.parseModelJson('好的：\n```json\n{"a":1,"b":"x"}\n```\n完')
  assert.deepEqual(parsed, { a: 1, b: 'x' })
  assert.equal(P.parseModelJson('no json'), null)
})

test('prompts: contract requires falsifiable check per criterion', () => {
  const bad = P.normalizeContract({ criteria: [{ text: '更好用' }], firstStep: '先做' }, '让软件更好用', true)
  assert.equal(bad, null)
  const ok = P.normalizeContract(
    { title: '提速', interpretation: '我理解你要更快', deliverable: '把启动时间降到 2 秒内', criteria: [{ text: '启动 2 秒内', check: '运行 time 命令记录', type: 'command' }], firstStep: '先测当前耗时', nonGoals: ['不改界面'], assumptions: ['只改冷启动'] },
    '让软件更快',
    true,
  )
  assert.ok(ok)
  assert.equal(ok.criteria[0].type, 'command')
  assert.equal(ok.criteria.length, 1)
})

test('prompts: fallback contract and rendering stay within insert budget', () => {
  const c = P.fallbackContract('我想要一个能记录每天喝水的小工具，简单点', true)
  c.title = '喝水记录'
  assert.ok(c.criteria.length >= 1)
  for (const cr of c.criteria) assert.ok(cr.check)
  const text = P.renderWishPrompt(c, '我想要一个能记录每天喝水的小工具，简单点', true)
  assert.ok(text.length > 0 && text.length <= 2000)
  assert.match(text, /我的理解/)
  assert.match(text, /wish_review/)
})

test('prompts: spark fallback is deterministic per seed/seq and changes with seq', () => {
  const a = P.fallbackSpark('hello', 1, true)
  const b = P.fallbackSpark('hello', 1, true)
  assert.deepEqual(a, b)
  assert.ok(a.operator && a.spark && a.step)
  const set = new Set([1, 2, 3, 4, 5, 6].map((n) => P.fallbackSpark('hello', n, true).operator))
  assert.ok(set.size >= 2)
})

test('prompts: blindspot filter drops boilerplate and unverifiable items', () => {
  const list = P.normalizeBlindspotList({
    items: [
      { text: '多沟通', verify: '多聊聊', severity: 'high' },
      { text: '输入为空时会报错', verify: '提交空表单试试', severity: 'mid', scenario: '用户没填数据' },
    ],
  }, true)
  assert.equal(list.length, 1)
  assert.match(list[0].text, /输入为空/)
})

test('profile: unknown domains default to novice and parents are inherited', () => {
  const state = store.defaultState()
  assert.equal(profile.getLevel(state, '编程/Android'), 0)
  profile.setLevel(state, '编程', 2, { by: 'manual' })
  assert.equal(profile.getLevel(state, '编程/Android'), 2)
  assert.equal(profile.getLevel(state, '金融'), 0)
  assert.equal(profile.getLevel(state, '编程/前端'), 2)
})

test('profile: explicit signals and terminology bump conservatively', () => {
  const state = store.defaultState()
  profile.inferFromText(state, '我是新手，完全不懂这个', '编程')
  assert.equal(profile.getLevel(state, '编程'), 0)
  profile.inferFromText(state, '闭包和依赖注入有什么区别', '编程')
  assert.equal(profile.getLevel(state, '编程'), 1)
  // cooldown: a second term turn does not bump again immediately
  profile.inferFromText(state, '死锁和递归怎么排查', '编程')
  assert.equal(profile.getLevel(state, '编程'), 1)
  profile.setLevel(state, '设计', 4, { by: 'manual' })
  assert.equal(profile.getLevel(state, '设计'), 4)
})

test('policy: mining picks wanted rules and candidate promotes after trials beat baseline', () => {
  const state = { policy: policy.defaultPolicy() }
  const failed = Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, status: 'failed', anchor: '这是一个超过八十个字符的非常非常长的愿望，'.repeat(6) }))
  const fb = policy.recentFeedback(failed)
  assert.equal(fb.failed, 6)
  const wanted = policy.wantedAuto(fb)
  assert.ok(wanted.includes('halve-scope'))
  assert.ok(wanted.includes('evidence-check'))
  assert.ok(wanted.includes('shorten-wish'))

  const started = policy.startCandidate(state, failed, { now: 1000 })
  assert.equal(started.status, 'started')
  assert.equal(state.policy.version, 2)
  const candidateVersion = state.policy.candidate.version
  const trialWish = { id: 'w1', status: 'accepted', policyVersion: candidateVersion, anchor: 'x' }
  let last
  for (let i = 0; i < 3; i++) {
    last = policy.noteOutcome(state, [trialWish, ...failed], trialWish, 'accepted', 2000 + i)
  }
  assert.equal(state.policy.candidate, null)
  assert.equal(state.policy.version, 2)
  assert.ok(last.some((e) => e.status === 'promoted'))
})

test('policy: candidate that loses rolls back and two rollbacks freeze', () => {
  const state = { policy: policy.defaultPolicy() }
  const succeeded = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, status: 'accepted', anchor: 'x' }))
  const started = policy.startCandidate(state, succeeded, { now: 1000 })
  assert.equal(started.status, 'started')
  const candidateVersion = state.policy.candidate.version
  const badWish = { id: 'w', status: 'failed', policyVersion: candidateVersion, anchor: 'x' }
  let events
  for (let i = 0; i < 3; i++) {
    events = policy.noteOutcome(state, [badWish], badWish, 'failed', 2000 + i)
  }
  assert.ok(events.some((e) => e.status === 'rolled-back'))
  assert.equal(state.policy.candidate, null)
  assert.equal(state.policy.rollbackStreak, 1)

  // simulate a second candidate after the daily cooldown
  state.policy.lastCandidateAt = 0
  const started2 = policy.startCandidate(state, succeeded, { now: 4000 })
  assert.equal(started2.status, 'started')
  const v2 = state.policy.candidate.version
  const bad2 = { id: 'w2', status: 'failed', policyVersion: v2, anchor: 'x' }
  for (let i = 0; i < 3; i++) policy.noteOutcome(state, [bad2], bad2, 'failed', 5000 + i)
  assert.equal(state.policy.frozen, true)
})

test('policy: manual rollback restores previous rules', () => {
  const state = { policy: policy.defaultPolicy() }
  const failed = Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, status: 'failed', anchor: 'x' }))
  policy.startCandidate(state, failed, { now: 1000 })
  assert.ok(state.policy.rules.length > 3)
  const res = policy.manualRollback(state)
  assert.ok(res)
  assert.equal(state.policy.rules.length, 3)
})

test('store: wish create/save/load and latest active', () => {
  const state = store.defaultState()
  const date = Date.now()
  const w = store.emptyWish({ sessionId: 's1', text: '帮我整理照片', title: '整理照片', policyVersion: state.policy.version })
  w.status = 'contracted'
  store.saveWish(w)
  const loaded = store.loadWish(w.id)
  assert.equal(loaded.anchor, '帮我整理照片')
  assert.equal(store.latestActiveWish(store.listWishes(), 's1')?.id, w.id)
  assert.equal(store.latestActiveWish(store.listWishes(), 's2'), null)
})

test('kernel: offline compile falls back locally and review never passes without evidence', async () => {
  const state = store.defaultState()
  const wish = store.emptyWish({ sessionId: 's3', text: '做一个记账小工具', title: '记账工具', policyVersion: state.policy.version })
  const compiled = await kernel.buildContract({ text: wish.anchor, zh: true, state, engine: null, sessionId: 's3' })
  assert.equal(compiled.source, 'local')
  assert.ok(compiled.contract.criteria.length >= 1)
  kernel.applyContract(wish, compiled.contract, compiled.source)
  assert.equal(wish.status, 'contracted')
  store.saveWish(wish)

  const review0 = await kernel.reviewWish({ wish, zh: true, state, engine: null, sessionId: 's3' })
  assert.equal(review0.allPass, false)
  assert.equal(wish.status, 'reopened')
  assert.ok(review0.results.every((r) => r.status === 'blocked'))

  wish.status = 'executing'
  const added = kernel.addEvidence(wish, { criterionId: 'C1', kind: 'observed', source: 'manual', summary: '已运行并看到结果' })
  assert.equal(added.ok, true)
  const review1 = await kernel.reviewWish({ wish, zh: true, state, engine: null, sessionId: 's3' })
  assert.equal(review1.allPass, false)
  assert.equal(review1.results[0].status, 'blocked')
})

test('kernel: evidence add requires an existing criterion', () => {
  const state = store.defaultState()
  const wish = store.emptyWish({ sessionId: 's4', text: 'x', title: 'x', policyVersion: 1 })
  kernel.applyContract(wish, P.fallbackContract('x', true), 'local')
  assert.equal(kernel.addEvidence(wish, { criterionId: 'C9', summary: 'x' }).ok, false)
  assert.equal(kernel.addEvidence(wish, { criterionId: 'C1', summary: 'x' }).ok, true)
  assert.equal(wish.criteria[0].evidenceIds.length, 1)
})

test('kernel: claim check flags completion without passed evidence', () => {
  const state = store.defaultState()
  const wish = store.emptyWish({ sessionId: 's5', text: 'x', title: 'x', policyVersion: 1 })
  kernel.applyContract(wish, P.fallbackContract('x', true), 'local')
  assert.ok(kernel.claimCheck(wish, '已经修好了，测试通过', true))
  for (const c of wish.criteria) {
    c.status = 'pass'
    c.evidenceIds = ['ev1']
  }
  assert.equal(kernel.claimCheck(wish, '已经修好了，测试通过', true), null)
})

test('skills: router filters non-model-invocable and returns at most three', () => {
  const list = [
    { name: 'frontend', description: 'build frontend pages with react css', whenToUse: 'frontend tasks', modelInvocable: true },
    { name: 'secret-manual', description: 'frontend react manual only', whenToUse: '', modelInvocable: false },
    { name: 'android', description: 'android kotlin app', whenToUse: '', modelInvocable: true },
    { name: 'review', description: 'review code and tests', whenToUse: '', modelInvocable: true },
    { name: 'spark', description: 'brainstorm creative ideas', whenToUse: '', modelInvocable: true },
    { name: 'other', description: 'unrelated', whenToUse: '', modelInvocable: true },
  ]
  const out = skills.routeSkills(list, { query: '帮我写前端 react 页面', domain: '编程/前端', stage: 'execute', limit: 3 })
  assert.ok(out.length <= 3)
  assert.equal(out.some((s) => s.name === 'secret-manual'), false)
  assert.ok(out.some((s) => s.name === 'frontend'))
})

test('context: vault records text events, searches, and note includes profile + wish + skills', () => {
  const entry = context.recordContextEvent('s6', { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '这是关于缓存（把常用结果放在手边）的说明' }] } } })
  assert.ok(entry)
  const hits = context.searchContext('s6', '缓存')
  assert.equal(hits.length, 1)
  assert.match(hits[0].text, /缓存/)

  const state = store.defaultState()
  state.skillIndex.skills = [{ name: 'demo-skill', description: 'demo', whenToUse: '', modelInvocable: true, source: '', provider: '' }]
  profile.setLevel(state, '编程', 1, { by: 'manual' })
  const wish = store.emptyWish({ sessionId: 's6', text: '写代码', title: '写代码', policyVersion: 1, domain: '编程' })
  wish.status = 'contracted'
  wish.criteria = [{ id: 'C1', text: '能运行', check: '运行命令', type: 'command', status: 'pending', evidenceIds: [] }]
  const note = context.buildContextNote({ state, wishes: [wish], sessionId: 's6', queryText: '写代码 demo-skill', zh: true })
  assert.match(note, /用户画像/)
  assert.match(note, /当前愿望/)
  assert.match(note, /技能候选/)
})
