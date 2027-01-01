#!/usr/bin/env node
/**
 * tests/migration/run.mjs — convenience runner for the W4 migration integration suite.
 *
 *   node tests/migration/run.mjs               # all *.test.mjs as separate files (node --test glob)
 *   node tests/migration/run.mjs --serial      # one process through index.js (same as `node --test tests/migration/`)
 *   node tests/migration/run.mjs --perf        # additionally run the (non-gating) 10k-message perf reading
 *   node tests/migration/run.mjs --require-ready  # exit 1 instead of skipping when W4-A/B are not built yet
 *
 * Requirements per test file (each skips with an explicit reason when missing):
 *   - tests/fixtures/**                      pure Node (+ Windows DPAPI for the builder test) — always runnable
 *   - tests/migration/migration-cli-contract.test.mjs   needs the assembled kernel with kernel-migrate/lib/cli.js
 *                                             (`node sidecar/build.mjs kernel-migrate && node scripts/assemble-kernel.mjs`)
 *   - the other migration-*.test.mjs        need W4-A's Rust harness (cargo test --lib, `w4_harness_entry`)
 *                                             AND the assembled kernel CLI above
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const serial = args.includes('--serial')
const perf = args.includes('--perf')
const requireReady = args.includes('--require-ready')

const env = { ...process.env, ...(perf ? { MYCHAT_RUN_PERF: '1' } : {}) }
const forwarded = args.filter(a => !['--serial', '--perf', '--require-ready'].includes(a))

const node = process.execPath
let cmd
let cmdArgs
if (serial) {
  cmd = node
  cmdArgs = ['--test', path.join(DIR, 'index.js'), ...forwarded]
} else {
  const files = readdirSync(DIR)
    .filter(f => f.endsWith('.test.mjs') && (perf || f !== 'migration-perf.test.mjs'))
    .sort()
    .map(f => path.join(DIR, f))
  cmd = node
  cmdArgs = ['--test', ...files, ...forwarded]
}

if (requireReady) {
  const cli = path.join(DIR, '..', '..', 'src-tauri', 'resources', 'kernel', 'app', 'node_modules', '@mychat', 'kernel-migrate', 'lib', 'cli.js')
  if (!existsSync(cli)) {
    console.error(`[tests/migration] --require-ready: assembled kernel-migrate CLI missing (${cli})`)
    process.exit(1)
  }
}

console.log(`[tests/migration] ${cmd} ${cmdArgs.map(a => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`)
const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit', env, cwd: path.resolve(DIR, '..', '..') })
process.exit(r.status ?? 1)
