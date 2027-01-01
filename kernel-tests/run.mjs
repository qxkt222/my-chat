#!/usr/bin/env node
/**
 * kernel-tests/run.mjs — kernel-smoke entry for the assembled my-chat kernel (00-FREEZE §10.2).
 *
 *   node kernel-tests/run.mjs                      # skip (exit 0, printed reason) when the kernel is not assembled; else run all kernel-tests
 *   node kernel-tests/run.mjs --require-assembled  # missing assembled kernel → exit 1 (CI Windows job sets this)
 *   node kernel-tests/run.mjs --test-name-pattern='W3 kernel smoke'   # extra flags are forwarded to `node --test`
 *
 * Runs every `kernel-tests/w<N>-*.test.mjs` (W3: w3-smoke, w3-network, w3-protocol-args; later waves add w4-…);
 * each file spawns its own kernel from `src-tauri/resources/kernel` with a throw-away DSH_HOME under os.tmpdir().
 * Equivalent direct form (without the skip message): `node --test "kernel-tests/*.test.mjs"`.
 * (Note: `node --test kernel-tests/` does NOT work on Node 22 Windows — positional args are files/globs, not directories.)
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(DIR, '..')
const KERNEL_NODE = path.join(ROOT, 'src-tauri', 'resources', 'kernel', 'node', 'node.exe')
const KERNEL_BIN = path.join(ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')

const rawArgs = process.argv.slice(2)
const requireAssembled = rawArgs.includes('--require-assembled') || process.env.MYCHAT_KERNEL_SMOKE_REQUIRED === '1'
const forwarded = rawArgs.filter(arg => arg !== '--require-assembled')

if (!existsSync(KERNEL_NODE) || !existsSync(KERNEL_BIN)) {
  const reason = `assembled kernel missing (expected ${path.relative(ROOT, KERNEL_NODE)} and ${path.relative(ROOT, KERNEL_BIN)}); run \`node scripts/assemble-kernel.mjs\` first`
  if (requireAssembled) {
    console.error(`[kernel-smoke] FAIL: ${reason}`)
    process.exit(1)
  }
  console.log(`[kernel-smoke] SKIP: ${reason}`)
  process.exit(0)
}

const files = readdirSync(DIR)
  .filter(name => /^w\d+-.*\.test\.mjs$/.test(name))
  .sort()
  .map(name => path.join(DIR, name))
if (files.length === 0) {
  console.log('[kernel-smoke] SKIP: no w<N>-*.test.mjs files in kernel-tests/')
  process.exit(0)
}

console.log(`[kernel-smoke] running ${files.length} test file(s) with ${process.execPath}`)
const result = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...forwarded, ...files], {
  stdio: 'inherit',
  cwd: ROOT,
  env: { ...process.env, MYCHAT_KERNEL_DIR: path.join(ROOT, 'src-tauri', 'resources', 'kernel') },
})
if (result.error) {
  console.error(`[kernel-smoke] failed to launch node --test: ${result.error.message}`)
  process.exit(1)
}
process.exit(result.status ?? 1)
