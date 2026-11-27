// Restore files from a step-0 backup made by backup.mjs.
// Default is a dry run that lists what would change. --apply writes. --target-root <dir> maps every original
// absolute path to <dir>/<drive>/<path> (used for restore drills). --only <label,...> restricts the scope
// (claude, codex, gemini, agents, pm_server, policies, ledger). ~/.claude.json is merged: only its top-level
// "mcpServers" is restored into the current file, unless --claude-json whole is given or the target is missing.
// Exit code 0 when every restored file matches its manifest hash.
// Usage: node restore.mjs --backup <dir> [--target-root <dir>] [--only a,b] [--claude-json mcp|whole] [--apply]
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const args = process.argv.slice(2)
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt }
const backup = opt('--backup')
if (!backup) throw new Error('usage: node restore.mjs --backup <dir> [--target-root <dir>] [--only a,b] [--claude-json mcp|whole] [--apply]')
const targetRoot = opt('--target-root')
const only = opt('--only') ? new Set(opt('--only').split(',')) : null
const claudeJsonMode = opt('--claude-json', 'mcp')
const apply = args.includes('--apply')

const manifest = JSON.parse(fs.readFileSync(path.join(backup, 'manifest.json'), 'utf8'))
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const destOf = (f) => (targetRoot ? path.join(targetRoot, f.rel) : f.src)
const isClaudeJson = (f) => path.resolve(f.src).toLowerCase() === path.join(manifest.home, '.claude.json').toLowerCase()

let planned = 0, unchanged = 0, written = 0, merged = 0, bad = 0
for (const f of manifest.files) {
  if (only && !only.has(f.label)) continue
  const src = path.join(backup, 'files', f.rel)
  const dest = destOf(f)
  const exists = fs.existsSync(dest)
  if (exists && !isClaudeJson(f) && sha256(dest) === f.sha256) { unchanged++; continue }
  planned++
  if (!apply) { console.log(`${exists ? 'overwrite' : 'create   '} ${dest}`); continue }
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  if (isClaudeJson(f) && claudeJsonMode === 'mcp' && exists) {
    const current = JSON.parse(fs.readFileSync(dest, 'utf8'))
    const saved = JSON.parse(fs.readFileSync(src, 'utf8'))
    current.mcpServers = saved.mcpServers
    const tmp = `${dest}.restore-${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2))
    fs.renameSync(tmp, dest)
    merged++
    continue
  }
  fs.copyFileSync(src, dest)
  if (sha256(dest) !== f.sha256) { bad++; console.error(`HASH MISMATCH ${dest}`) } else written++
}
console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', targetRoot: targetRoot || null, planned, unchanged, written, merged, hash_mismatches: bad }))
process.exit(bad ? 2 : 0)
