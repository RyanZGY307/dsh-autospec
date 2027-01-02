// Idle lightweight evolution: one optional small model call, no probes, never adopts a harness.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { audit, listSpecs, loadState, mutateState, reportInternalError } from '../store.js'
import { generateJson } from '../llm.js'
import { parseModelJson } from '../prompts.js'
import { configOf, ensureRsiDirs, pendingRoot } from './store.js'
import { loadIndex, writeEntry, entryHash } from '../kb/store.js'

function clip(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

function lastAttemptAt(spec) {
  const a = Array.isArray(spec?.attempts) ? spec.attempts : []
  let t = 0
  for (const x of a) if (Number.isFinite(x?.at)) t = Math.max(t, x.at)
  return t
}

export async function runLightPass(shared, { now = Date.now(), allowModel = true, signal = null } = {}) {
  const snapshot = loadState()
  const cfg = configOf(snapshot)
  const last = Number(snapshot.rsi.lastLightAt) || 0
  const lastOutcome = Number(snapshot.rsi.lastOutcomeAt) || 0
  const route = snapshot.rsi.lastRoute?.provider && snapshot.rsi.lastRoute?.model
    ? { provider: snapshot.rsi.lastRoute.provider, model: snapshot.rsi.lastRoute.model }
    : null
  if (!lastOutcome || lastOutcome <= last) {
    return { ran: false, reason: 'no-new-outcomes' }
  }
  const specs = listSpecs()
    .filter((s) => ['accepted', 'failed', 'reopened', 'abandoned'].includes(s.status))
    .filter((s) => lastAttemptAt(s) > last)
    .sort((a, b) => lastAttemptAt(b) - lastAttemptAt(a))
    .slice(0, 5)
  if (!specs.length) {
    return { ran: false, reason: 'no-recent-specs' }
  }

  const lines = []
  for (const s of specs) {
    const review = [...(s.attempts || [])].reverse().find((a) => a.kind === 'review')
    lines.push(`- [${s.status}] 领域=${s.domain || '通用'}《${clip(s.title, 40)}》结果：${clip(review?.summary || s.anchor, 160)}`)
  }

  let knowledgeAdded = 0
  let proposalNote = ''
  const calls = Number(cfg.idle?.maxCallsPerPass) || 0
  if (allowModel && calls > 0 && shared.engine?.llm && route) {
    try {
      const raw = await generateJson({
        llm: shared.engine.llm,
        agents: shared.engine.agents,
        route,
        system: [
          '你是后台的轻量反思器。根据刚完成的任务结果，提炼可复用的经验。',
          '只输出一个 JSON 对象，不要解释：',
          '{"knowledge":[{"contentType":"踩坑经历|经验说明|工具与Skill建议|理论分析|技术建议|项目研究","title":"不超过30字","summary":"不超过80字","body":"不超过300字"}],"proposal":"一句不超过200字的 harness 改进建议"}',
          'knowledge 最多 2 条；只用已有证据，不要编造；没有值得记的就给空数组。不要生成成功案例（成功案例由任务验收自动写入）。',
        ].join('\n'),
        user: `最近任务结果：\n${lines.join('\n')}`,
        temperature: 0.2,
        maxTokens: 500,
        timeoutMs: 30_000,
        signal,
      })
      if (signal?.aborted) return { ran: false, reason: 'aborted' }
      const obj = parseModelJson(raw)
      for (const item of Array.isArray(obj?.knowledge) ? obj.knowledge.slice(0, 2) : []) {
        const contentType = ['踩坑经历', '经验说明', '工具与Skill建议', '理论分析', '技术建议', '项目研究'].includes(item?.contentType)
          ? item.contentType
          : '经验说明'
        const record = {
          projectType: '通用',
          contentType,
          title: clip(item?.title || '后台经验', 60),
          summary: clip(item?.summary || '', 120),
          body: String(item?.body || '').slice(0, 600),
          tags: [...new Set([...specs.map((s) => s.domain).filter(Boolean), 'rsi-light'])],
          source: 'rsi-light',
          environment: 'autospec 0.4.1',
          createdAt: new Date(now).toISOString().slice(0, 10),
          status: 'active',
          failCount: 0,
          failedSpecs: [],
        }
        const hash = entryHash(record)
        if (!loadIndex().entries.some((e) => e.hash === hash)) {
          writeEntry({ ...record, hash })
          knowledgeAdded++
        }
      }
      if (typeof obj?.proposal === 'string') proposalNote = clip(obj.proposal, 500)
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'aborted') {
        return { ran: false, reason: 'aborted' }
      }
      // idle work must never break the engine, but failures should stay visible
      audit('idle-light-error', { message: error instanceof Error ? `${error.name}: ${error.message}` : String(error) })
    }
  }
  if (signal?.aborted) return { ran: false, reason: 'aborted' }

  ensureRsiDirs()
  const pending = {
    at: now,
    kind: 'light',
    taskIds: specs.map((s) => s.id),
    knowledgeAdded,
    proposal: proposalNote,
  }
  try {
    writeFileSync(join(pendingRoot(), `light-${now}.json`), JSON.stringify(pending, null, 2) + '\n', 'utf8')
  } catch (error) {
    audit('idle-light-pending-write-failed', { message: error instanceof Error ? `${error.name}: ${error.message}` : String(error) })
  }
  // Re-read and merge only the two fields this pass owns: anything written
  // during the model await (sessions, profile, lastRoute, skillIndex) survives.
  mutateState((fresh) => {
    fresh.rsi.pending = [...(fresh.rsi.pending || []), pending].slice(-20)
    fresh.rsi.lastLightAt = now
  })
  return { ran: true, knowledgeAdded, proposalNote, tasks: specs.map((s) => s.id) }
}

export function startIdleWatcher(shared, { intervalMs = 60_000 } = {}) {
  let lightRunning = false
  const tick = async () => {
    if (lightRunning) return
    const state = loadState()
    const cfg = configOf(state)
    if (cfg.idle?.enabled === false) return
    if (!shared.engine) return
    if (shared.activity?.busy?.size) return
    const afterMs = Math.max(1, Number(cfg.idle?.afterMinutes) || 10) * 60_000
    if (Date.now() - (shared.activity?.lastAt || 0) < afterMs) return
    const running = [...(shared.rsiJobs?.values() || [])].filter((j) => j.status === 'running')
    if (running.length) return
    lightRunning = true
    const controller = new AbortController()
    shared.lightAbort = controller
    try {
      await runLightPass(shared, { signal: controller.signal })
    } catch (error) {
      reportInternalError('idle-watcher', error)
    } finally {
      if (shared.lightAbort === controller) shared.lightAbort = null
      lightRunning = false
    }
  }
  const timer = setInterval(() => {
    tick().catch((error) => reportInternalError('idle-tick', error))
  }, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
