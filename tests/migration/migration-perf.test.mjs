/**
 * tests/migration/migration-perf.test.mjs — performance READING ONLY (never gated), design/02 §11.3-7.
 *
 *   MYCHAT_RUN_PERF=1 node --test tests/migration/migration-perf.test.mjs
 *
 * Generates a synthetic legacy root with 10,000 messages (200 conversations × 50 messages) plus
 * 200 knowledge chunks, runs the full harness `all` pipeline and prints:
 *   - wall-clock of the whole pipeline (preflight → dump → collect → register_ls → convert → verify)
 *   - Rust harness process peak working set (the node.exe migrate child is a separate process and is
 *     NOT included in that number — noted in the reading)
 * Reference (inference, not a gate): 10k messages < 60 s, peak memory < 1 GB.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { it } from 'node:test'

import { readMigrationArtifacts, cleanEnv, locateHarnessExe, locateMigrateCli, HARNESS_TEST_NAME, RESULT_MARKER } from './lib/harness.mjs'

const sha256 = s => createHash('sha256').update(s).digest('hex')

function buildPerfSled(sledDir) {
  mkdirSync(sledDir, { recursive: true })
  const write = (tree, lines) => writeFileSync(path.join(sledDir, `${tree}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n') + '\n', 'utf8')
  const convs = []
  const msgs = []
  const CONVS = 200
  const PER = 50
  for (let c = 0; c < CONVS; c++) {
    const cid = `perf-conv-${String(c).padStart(3, '0')}`
    convs.push({
      key: `c:${cid}`,
      value: JSON.stringify({
        id: cid,
        title: `性能会话 ${c}`,
        model_name: 'Perf Model',
        system_prompt: 'You are a performance fixture assistant.',
        created_at: '2026-03-01T08:00:00.000Z',
        updated_at: '2026-03-01T09:00:00.000Z',
        character_id: '',
        persona_id: '',
        summary: '',
        summary_msg_count: 0,
        work_mode: 'work',
      }),
    })
    for (let m = 1; m <= PER; m++) {
      const mid = `p-${c}-${m}`
      const role = m % 2 === 1 ? 'user' : 'assistant'
      const ts = new Date(Date.UTC(2026, 2, 1, 8, Math.floor(m / 60), m % 60)).toISOString()
      msgs.push({
        key: `m:${cid}:${mid}`,
        value: JSON.stringify({
          id: mid,
          conv_id: cid,
          role,
          content: `性能夹具消息 ${c}/${m}：这是一段用于测量迁移吞吐的合成正文，长度约六十字，不含任何真实数据或密钥信息。`,
          timestamp: ts,
          token_count: 32,
          model: role === 'assistant' ? 'Perf Model' : '',
          reasoning: '',
          seq: m,
          error: '',
          error_kind: '',
          bookmarked: false,
        }),
      })
    }
  }
  write('conversations', convs)
  write('messages', msgs)
  write('models', [
    { key: 'm:Perf Model', value: JSON.stringify({ name: 'Perf Model', provider: 'openai', api_url: 'http://127.0.0.1:8143/v1', api_key_encrypted: '', model: 'perf-1', params_json: '{}' }) },
  ])
  write('settings', [
    { key: 's:active_model', value: 'Perf Model' },
    { key: 's:debug_x', value: 'perf' },
  ])
  write('db_meta', [{ key: 'meta:version', value: '3' }])
  return { conversations: convs.length, messages: msgs.length }
}

function runHarnessAllWithMemory(exe, env, outFile, errFile) {
  // PowerShell wrapper: same env, measures the Rust harness process's PeakWorkingSet64 after exit.
  const envSetup = Object.entries(env)
    .filter(([k]) => k.startsWith('MYCHAT_') || k === 'DSH_TELEMETRY_DISABLED' || k === 'NODE_ENV')
    .map(([k, v]) => `$env:${k}='${String(v).replace(/'/g, "''")}';`)
    .join(' ')
  const ps = `${envSetup} $p = Start-Process -FilePath '${exe.replace(/'/g, "''")}' -ArgumentList '${HARNESS_TEST_NAME}','--nocapture','--test-threads=1' -PassThru -NoNewWindow -RedirectStandardOutput '${outFile.replace(/'/g, "''")}' -RedirectStandardError '${errFile.replace(/'/g, "''")}'; $p.WaitForExit(); Write-Output ('PEAK=' + $p.PeakWorkingSet64)`
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 20 * 60 * 1000 })
}

it('10k-message synthetic migration: record wall-clock + harness peak working set (no gate)', t => {
  if (process.env.MYCHAT_RUN_PERF !== '1') return t.skip('perf reading is opt-in: set MYCHAT_RUN_PERF=1')
  const h = locateHarnessExe()
  if (!h.exe) return t.skip(`依赖未就绪 (Rust harness): ${h.reason}`)
  const cli = locateMigrateCli()
  if (!cli.available) return t.skip(`依赖未就绪 (kernel-migrate CLI): ${cli.reason}`)

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'mychat-w4c-perf-'))
  try {
    const oldRoot = path.join(tmp, 'com.my-chat')
    const newRoot = path.join(oldRoot, 'v6')
    mkdirSync(oldRoot, { recursive: true })
    const counts = buildPerfSled(path.join(tmp, 'sled-src'))
    const lsFile = path.join(tmp, 'ls.json')
    writeFileSync(lsFile, JSON.stringify([{ key: 'theme', value: 'dark' }, { key: 'locale', value: 'zh' }]), 'utf8')

    const baseEnv = cleanEnv({
      MYCHAT_OLD_ROOT: oldRoot,
      MYCHAT_NEW_ROOT: newRoot,
      MYCHAT_HARNESS_SLED_SRC: path.join(tmp, 'sled-src'),
      ...(process.env.MYCHAT_KERNEL_DIR ? { MYCHAT_KERNEL_DIR: process.env.MYCHAT_KERNEL_DIR } : {}),
    })
    // seed
    let r = spawnSync(h.exe, [HARNESS_TEST_NAME, '--nocapture', '--test-threads=1'], { encoding: 'utf8', env: { ...baseEnv, MYCHAT_W4_HARNESS: 'seed_sled' }, maxBuffer: 64 * 1024 * 1024, cwd: process.cwd() })
    assert.ok(String(r.stdout ?? '').includes('"ok":true'), `seed_sled ok: ${String(r.stdout ?? '').slice(-300)}`)

    const outFile = path.join(tmp, 'harness.out')
    const errFile = path.join(tmp, 'harness.err')
    const t0 = Date.now()
    const ps = runHarnessAllWithMemory(h.exe, { ...baseEnv, MYCHAT_W4_HARNESS: 'all', MYCHAT_HARNESS_LS_FILE: lsFile }, outFile, errFile)
    const wallMs = Date.now() - t0
    assert.equal(ps.status, 0, `ps wrapper exit: ${ps.stderr ?? ''}`)
    const stdout = readFileSync(outFile, 'utf8')
    const markerAt = stdout.indexOf(RESULT_MARKER)
    const line = markerAt >= 0 ? stdout.slice(markerAt, stdout.indexOf('\n', markerAt) === -1 ? undefined : stdout.indexOf('\n', markerAt)) : null
    assert.ok(line, `harness result line present: ${stdout.slice(-500)}`)
    const lineClean = line.replace(/\r$/, '')
    const parsed = JSON.parse(lineClean.slice(RESULT_MARKER.length))
    const peakMatch = /PEAK=(\d+)/.exec(String(ps.stdout ?? ''))
    const peakBytes = peakMatch ? Number(peakMatch[1]) : null

    const art = readMigrationArtifacts(newRoot)
    assert.equal(art.state?.phase, 'complete', `perf run completed (report status ${art.report?.status})`)
    const reading = {
      fixture: { conversations: counts.conversations, messages: counts.messages },
      ok: parsed.ok,
      wallMs,
      harnessPeakWorkingSetBytes: peakBytes,
      harnessPeakWorkingSetMB: peakBytes ? Math.round((peakBytes / 1024 / 1024) * 10) / 10 : null,
      note: 'wall = whole harness `all` (Rust + migrate CLI child); harness peak excludes the node.exe CLI child; readings only, NO gate (02 §11.3-7 reference: 10k messages < 60s, < 1GB)',
    }
    console.log(`[perf] ${JSON.stringify(reading)}`)
    t.diagnostic(JSON.stringify(reading))
    // sanity only (not a performance gate): the synthetic 10k-message run must land complete
    assert.equal(parsed.ok, true, 'perf run ok')
    assert.equal(art.report?.status, 'complete')
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* ignore */
    }
  }
})

void sha256
