// Paths and adopted-harness helpers for the RSI subsystem.
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { rootDir } from '../store.js'
import { rsiMachineRoot, safeSegment, kbRoot } from '../kb/store.js'
import { readTree, writeTree, seedTree, validateTree, alwaysOnText, diffTrees } from './surface.js'
import { rsiConfig } from './config.js'

export function rsiRoot() {
  return join(rootDir(), 'rsi')
}

export function runsRoot() {
  return join(rsiRoot(), 'runs')
}

export function tasksRoot() {
  return join(rsiRoot(), 'tasks')
}

export function pendingRoot() {
  return join(rsiRoot(), 'pending')
}

export function taskDir(taskId) {
  return join(tasksRoot(), safeSegment(taskId, 'task'))
}

export function runDir(runId) {
  return join(runsRoot(), safeSegment(runId, 'run'))
}

export function seedDir() {
  return join(rsiMachineRoot(), 'seed')
}

export function domainDirName(domain) {
  return safeSegment(domain || 'general', 'general')
}

export function harnessDir(domain) {
  return join(rsiMachineRoot(), 'harness', domainDirName(domain))
}

export function libraryRoot() {
  return join(rsiMachineRoot(), 'library')
}

export function libraryDomainDir(domain) {
  return join(libraryRoot(), domainDirName(domain))
}

export function ensureRsiDirs() {
  for (const d of [rsiRoot(), runsRoot(), tasksRoot(), pendingRoot(), seedDir(), libraryRoot(), join(rsiMachineRoot(), 'harness')]) {
    mkdirSync(d, { recursive: true })
  }
  mkdirSync(kbRoot(), { recursive: true })
}

export function configOf(state) {
  return rsiConfig(state?.rsi?.config || {})
}

export function readAdoptedTree(domain) {
  const dir = harnessDir(domain)
  if (!existsSync(dir)) return null
  const { tree, rejected } = readTree(dir)
  if (!tree['system.md']) return null
  const valid = validateTree(tree, { checkScripts: false })
  if (!valid.ok || rejected.length) return null
  return tree
}

export function storeAdoptedTree(domain, tree) {
  ensureRsiDirs()
  writeTree(harnessDir(domain), tree)
}

export function baseHarness(state, domain, zh = true) {
  return readAdoptedTree(domain) || seedTree(state?.rsi?.legacyRules || [], zh)
}

export function harnessTextFor(state, domain, zh = true) {
  const tree = baseHarness(state, domain, zh)
  return alwaysOnText(tree)
}

export function harnessVersionFor(state, domain) {
  const v = state?.rsi?.adopted?.[domain]?.version
  return Number.isInteger(v) ? v : Number(state?.rsi?.version) || 1
}

export function rememberAdopted(state, domain, { version, runId }) {
  state.rsi = state.rsi || {}
  state.rsi.adopted = state.rsi.adopted || {}
  state.rsi.adopted[domain] = { version, runId, at: Date.now() }
  state.rsi.version = Math.max(Number(state.rsi.version) || 1, version)
  state.rsi.stats = state.rsi.stats || { runs: 0, adopted: 0, failedRuns: 0 }
  state.rsi.stats.adopted = (state.rsi.stats.adopted || 0) + 1
  return state.rsi.adopted[domain]
}

export function readHarnessMeta(domain, state) {
  const adopted = state?.rsi?.adopted?.[domain]
  return {
    domain,
    adopted: Boolean(adopted),
    version: harnessVersionFor(state, domain),
    adoptedAt: adopted?.at || null,
    runId: adopted?.runId || null,
    harnessDir: harnessDir(domain),
    seedDir: seedDir(),
    libraryDir: libraryDomainDir(domain),
  }
}

export function testHarnessDiff(a, b) {
  return diffTrees(a, b)
}
