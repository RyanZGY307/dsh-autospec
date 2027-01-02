import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'autospec-lang-'))
process.env.DSH_HOME = home
process.env.DSH_AUTOSPEC_KB_ROOT = join(home, 'kb')

const auto = await import('../lib/auto.js')
const { detectLang, prefersZh } = await import('../lib/lang.js')
const store = await import('../lib/store.js')
const indexMod = await import('../lib/index.js')

test.after(() => {
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {
    // ignore test-home cleanup failure
  }
})

function userMessage(id, text) {
  return {
    id,
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  }
}

test('lang: detectLang recognises the ten supported languages', () => {
  const samples = [
    ['zh', '帮我做一个工具'],
    ['en', 'build me a todo app'],
    ['ja', 'アプリを作って'],
    ['ko', '앱을 만들어줘'],
    ['es', 'Quiero crear una aplicación'],
    ['fr', 'Je voudrais créer une application'],
    ['de', 'Bitte erstelle eine Anwendung'],
    ['pt', 'Quero criar uma aplicação'],
    ['it', 'Voglio creare una applicazione'],
    ['ru', 'Создай приложение'],
  ]
  for (const [expected, text] of samples) {
    assert.equal(detectLang(text), expected, text)
  }
  assert.equal(prefersZh('帮我做一个工具'), true)
  assert.equal(prefersZh('アプリを作って'), false)
  assert.equal(prefersZh('123'), true)
})

test('auto: task requests are recognised in ten languages', () => {
  const tasks = [
    ['zh', '帮我做一个记账小工具'],
    ['zh', '麻烦帮我把这个页面的样式调一下'],
    ['zh', '我想要一个记账工具'],
    ['en', 'build me a todo app'],
    ['en', 'add a dark mode toggle to the settings page'],
    ['en', 'I want a todo app'],
    ['ja', 'TODOアプリを作ってください'],
    ['ja', 'レポートを作成して'],
    ['ja', 'アプリがほしい'],
    ['ko', '앱을 만들어줘'],
    ['ko', '로그인 버그를 고쳐주세요'],
    ['ko', '앱이 필요해'],
    ['es', 'Quiero crear una aplicación web'],
    ['es', 'Necesito que arregles la página de registro'],
    ['fr', 'Peux-tu créer une application web ?'],
    ['fr', 'Refais cette page'],
    ['fr', 'Je voudrais un outil de suivi'],
    ['de', 'Bitte erstelle eine Anwendung'],
    ['de', 'Kannst du den Fehler beheben?'],
    ['pt', 'Quero criar uma aplicação web'],
    ['pt', 'Preciso de um relatório'],
    ['it', "Voglio creare un'applicazione web"],
    ['it', 'Crea una pagina di login'],
    ['ru', 'Пожалуйста создай приложение'],
    ['ru', 'Исправь ошибку входа'],
  ]
  for (const [lang, text] of tasks) {
    assert.equal(auto.looksLikeSpec(text), true, `${lang}: ${text}`)
  }
})

test('auto: greetings, thanks and plain statements stay out of the task flow', () => {
  const notTasks = [
    '谢谢', 'hello', 'hi there', 'today is nice', 'I like this app', '为什么天空是蓝的？',
    '提醒我喝水', '今天好累',
    'こんにちは', 'ありがとう',
    '안녕하세요', '감사합니다',
    'hola', 'gracias',
    'bonjour', 'merci',
    'hallo', 'danke',
    'olá', 'obrigado',
    'ciao', 'grazie',
    'привет', 'спасибо',
  ]
  for (const text of notTasks) {
    assert.equal(auto.looksLikeSpec(text), false, text)
  }
})

test('auto: negative and positive feedback is recognised per language', () => {
  const negatives = [
    ['zh', '没生效'], ['zh', '还是报错了'],
    ['en', 'not great'], ['en', "didn't fix it"],
    ['ja', '動かない'], ['ko', '안 돼'],
    ['es', 'no funciona'], ['fr', 'ne fonctionne pas'],
    ['de', 'funktioniert nicht'], ['pt', 'nao funciona'],
    ['it', 'non funziona'], ['ru', 'не работает'],
  ]
  for (const [lang, text] of negatives) {
    assert.equal(auto.inferSentiment(text), 'negative', `${lang}: ${text}`)
  }
  const positives = [
    ['zh', '解决了'], ['en', 'works now'],
    ['ja', 'ありがとう'], ['ko', '잘 됐어'],
    ['es', 'funciona'], ['fr', 'ça marche'],
    ['de', 'funktioniert'], ['pt', 'funcionou'],
    ['it', 'funziona'], ['ru', 'работает'],
  ]
  for (const [lang, text] of positives) {
    assert.equal(auto.inferSentiment(text), 'positive', `${lang}: ${text}`)
  }
})

test('auto: topic switches are recognised per language', () => {
  const switches = [
    'never mind, new task',
    '换个话题',
    'cambia de tema',
    'change de sujet',
    'anderes thema',
    'mudar de assunto',
    'cambia argomento',
    'сменим тему',
    '話題を変え',
    '화제를 바꿔',
  ]
  for (const text of switches) {
    assert.equal(auto.isTopicSwitch(text), true, text)
  }
  assert.equal(auto.isTopicSwitch('打算了解一下这个项目'), false)
  assert.equal(auto.isTopicSwitch('plan to change the theme'), false)
})

test('autoSpecStep: a Spanish task is recorded with lang=es and English-template notes', async () => {
  store.saveState(store.defaultState())
  const note = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-lang-es' } }, messages: [userMessage('es-1', 'Quiero crear una aplicación web')] },
  )
  assert.ok(note)
  assert.match(note, /\[AutoSpec · Contract active/)
  assert.doesNotMatch(note, /自动任务协议/)
  const spec = store.listSpecs().find((w) => w.sessionId === 's-lang-es')
  assert.ok(spec)
  assert.equal(spec.lang, 'es')
})

test('autoSpecStep: a Spanish clarify round keeps its language on a short answer', async () => {
  store.saveState(store.defaultState())
  const state = store.loadState()
  const spec = store.emptySpec({ sessionId: 's-lang-es-2', text: 'Quiero una aplicación', title: 'Aplicación', policyVersion: state.rsi.version })
  spec.status = 'clarify'
  spec.lang = 'es'
  spec.clarifyQuestions = ['¿Qué tecnología prefieres?']
  store.saveSpec(spec)

  const note = await indexMod.autoSpecStep(
    { engine: null },
    { agent: { session: { id: 's-lang-es-2' } }, messages: [userMessage('es-2', 'Option B')] },
  )
  assert.ok(note)
  assert.match(note, /\[AutoSpec · Contract active/)
  assert.doesNotMatch(note, /自动任务协议/)
  assert.equal(store.loadSpec(spec.id).lang, 'es')
  assert.equal(store.loadSpec(spec.id).status, 'contracted')
})

test('auto: Traditional Chinese requests, feedback and topic switches work', () => {
  assert.equal(auto.looksLikeSpec('幫我做一個記帳工具'), true)
  assert.equal(auto.looksLikeSpec('麻煩幫我把這個頁面的樣式調一下'), true)
  assert.equal(auto.looksLikeSpec('幫我修一下登入頁'), true)
  assert.equal(auto.looksLikeSpec('謝謝'), false)
  assert.equal(auto.inferSentiment('不對，重做'), 'negative')
  assert.equal(auto.inferSentiment('還是報錯了'), 'negative')
  assert.equal(auto.inferSentiment('謝謝，可以了'), 'positive')
  assert.equal(auto.isTopicSwitch('算了，換個話題'), true)
  assert.equal(auto.isTopicSwitch('放棄這個'), true)
  assert.equal(detectLang('幫我做一個記帳工具'), 'zh')
})

test('auto: colloquial and question-style Chinese/English requests are recognised', () => {
  const tasks = [
    '能帮我做个页面吗',
    '这个页面怎么改',
    '登录页打不开了',
    '麻烦处理一下这个 bug',
    '把这个脚本优化一下',
    '我想做一个类似 Notion 的笔记工具',
    '有没有办法让这个脚本跑起来',
    '我要写个爬虫',
    '推荐一个好用的记账工具',
    '这个接口报错了',
    '这个应用崩溃了',
    '这个按钮没反应',
    '如何做一个网站',
    '这个函数怎么重构',
    '我要写一个总结',
    '帮我翻译这段话',
    '给这段代码加注释',
    '帮我优化下性能',
    '把这段代码里的 bug 修一下',
    '帮我看下这个报错',
    'how do I fix this bug',
    'would it be possible to add a dark mode',
    'I was wondering if you could fix the login bug',
    'the login page is broken',
    'can we add a dark mode',
    "I'm looking for a tool that tracks expenses",
    'we should refactor this module',
    'any chance you can fix this bug',
    'the app crashes on startup',
    'there is an error in the code',
    'could you take a look at this bug',
    'how to build a website',
    'I could use a script for this',
    'it is time to refactor this module',
    'we need to fix the broken build',
    'please help me with the login page',
    'the settings page is missing a save button',
    'this function is broken',
    'fix up this page',
  ]
  for (const text of tasks) {
    assert.equal(auto.looksLikeSpec(text), true, text)
  }
})

test('auto: indirect requests and problem reports work in the other languages', () => {
  const tasks = [
    '¿Cómo puedo crear una aplicación?',
    'La página de inicio no funciona',
    '¿Me ayudas a corregir este error?',
    '¿Se puede crear una aplicación?',
    'Comment faire pour créer une application ?',
    'Est-ce que tu peux corriger le bug ?',
    'La page ne fonctionne pas',
    'Comment puis-je créer une application ?',
    'Wie kann ich eine Anwendung erstellen?',
    'Die Seite funktioniert nicht',
    'Kannst du mir helfen, den Fehler zu beheben?',
    'Wie kann man ein Tool bauen?',
    'Como posso criar uma aplicação?',
    'A página não funciona',
    'Você poderia corrigir o erro de login?',
    'Tem como criar um script?',
    'Come posso creare una applicazione?',
    'La pagina non funziona',
    'Potresti aiutarmi a correggere il bug?',
    'Come si fa una pagina di login?',
    'Как создать приложение?',
    'Приложение не работает',
    'Помоги исправить ошибку входа',
    'Как мне настроить сервер?',
    'このページを直すにはどうすればいいですか',
    'ページが動かない',
    'このエラーを修正してください',
    'どうやってアプリを作るの？',
    '어떻게 앱을 만들어?',
    '앱이 작동하지 않아',
    '이 오류를 고쳐줘',
    '보고서를 어떻게 작성해?',
  ]
  for (const text of tasks) {
    assert.equal(auto.looksLikeSpec(text), true, text)
  }
})

test('auto: plain questions and everyday statements are still not tasks', () => {
  const notTasks = [
    '为什么天空是蓝的？',
    '这个功能怎么用',
    '这个视频不好看',
    'I like this app',
    'how does an app work',
    'what is the weather like',
    '这个颜色不对',
    '今天好累',
    'I need a break',
    '我要去吃饭',
    '我想吃饭',
    '给他说一下',
  ]
  for (const text of notTasks) {
    assert.equal(auto.looksLikeSpec(text), false, text)
  }
})

test('auto: more topic-switch phrasings are recognised', () => {
  const switches = [
    'Oublie ça, nouvelle tâche',
    'olvidalo, otro tema',
    'anderes Thema',
    'cambia argomento',
    'новая тема',
    '別の話題',
    '다른 주제',
  ]
  for (const text of switches) {
    assert.equal(auto.isTopicSwitch(text), true, text)
  }
})
