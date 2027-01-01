// Per-domain Harness² experience library, stored under the local knowledge base.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { libraryDomainDir, ensureRsiDirs } from './store.js'
import { writeTree, readTree, alwaysOnText } from './surface.js'
import { safeSegment } from '../kb/store.js'

function harnessesDir(domain) {
  return join(libraryDomainDir(domain), 'harnesses')
}

function entryDir(domain, taskId) {
  return join(harnessesDir(domain), safeSegment(taskId, 'task'))
}

export function hasExperience(experience) {
  return Boolean(experience && [experience.cue, experience.lesson, experience.evidence].every((v) => typeof v === 'string' && v.trim()))
}

export function addToLibrary({ domain, taskId, tree, why = '', label = '', runId = '', experience = null }) {
  if (!hasExperience(experience)) return null
  ensureRsiDirs()
  const dir = entryDir(domain, taskId)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  writeTree(join(dir, 'harness'), tree)
  const meta = {
    taskId,
    domain,
    why,
    label,
    runId,
    addedAt: new Date().toISOString(),
    experience,
    alwaysOnChars: alwaysOnText(tree).length,
  }
  writeFileSync(join(dir, 'EXPERIENCE.md'), experienceMarkdown(experience), 'utf8')
  writeFileSync(join(dir, 'experience.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')
  writeFileSync(join(dir, 'adoption.json'), JSON.stringify({ why, label, runId, taskId }, null, 2) + '\n', 'utf8')
  rebuildIndex(domain)
  return { dir, meta }
}

export function experienceMarkdown(exp) {
  return [
    '# EXPERIENCE',
    '',
    `- cue: ${exp.cue || ''}`,
    `- lesson: ${exp.lesson || ''}`,
    `- evidence: ${exp.evidence || ''}`,
    `- confidence: ${exp.confidence || ''}`,
    exp.edits ? `\n## edits\n${exp.edits}` : '',
    '',
  ].join('\n')
}

export function listLibraryEntries(domain) {
  const dir = harnessesDir(domain)
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir)) {
    const d = join(dir, name)
    try {
      if (!statSync(d).isDirectory()) continue
      const meta = JSON.parse(readFileSync(join(d, 'experience.json'), 'utf8'))
      out.push({ id: name, dir: d, ...meta })
    } catch {
      // skip malformed entry
    }
  }
  return out.sort((a, b) => String(a.addedAt || '').localeCompare(String(b.addedAt || '')) || a.id.localeCompare(b.id))
}

export function librarySummary(domain, limit = 8) {
  return listLibraryEntries(domain).slice(-limit).map((e) => ({
    id: e.id,
    taskId: e.taskId,
    cue: e.experience?.cue || '',
    lesson: e.experience?.lesson || '',
    evidence: e.experience?.evidence || '',
    confidence: e.experience?.confidence || '',
    alwaysOnChars: e.alwaysOnChars || 0,
    dir: e.dir,
  }))
}

export function rebuildIndex(domain) {
  ensureRsiDirs()
  const entries = listLibraryEntries(domain)
  const lines = ['# Harness² 经验库', '', `领域：${domain}`, '', '| 任务 | cue | lesson |', '|---|---|---|']
  for (const e of entries) {
    lines.push(`| ${String(e.taskId).replace(/\|/g, '/')} | ${String(e.experience?.cue || '').replace(/\|/g, '/').replace(/\n/g, ' ')} | ${String(e.experience?.lesson || '').replace(/\|/g, '/').replace(/\n/g, ' ')} |`)
  }
  writeFileSync(join(libraryDomainDir(domain), 'INDEX.md'), lines.join('\n') + '\n', 'utf8')
}

export function copyLibraryForContext(domain, dest, limit = 8) {
  if (!existsSync(libraryDomainDir(domain))) return 0
  const entries = listLibraryEntries(domain).slice(-limit)
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  for (const e of entries) {
    cpSync(e.dir, join(dest, safeSegment(e.id, 'entry')), { recursive: true })
  }
  if (entries.length) cpSync(join(libraryDomainDir(domain), 'INDEX.md'), join(dest, 'INDEX.md'))
  return entries.length
}

export function readLibraryTree(domain, taskId) {
  const dir = entryDir(domain, taskId)
  if (!existsSync(join(dir, 'harness'))) return null
  const { tree } = readTree(join(dir, 'harness'))
  return tree
}

export function libraryEntryFor(domain, taskId) {
  const metaFile = join(entryDir(domain, taskId), 'experience.json')
  try {
    return JSON.parse(readFileSync(metaFile, 'utf8'))
  } catch {
    return null
  }
}
