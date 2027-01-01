/**
 * W10-C perf reading — 10k-message synthetic legacy root (200 conversations × 50 messages), design/02 §11.3-7.
 * Same fixture generator as tests/migration/migration-perf.test.mjs; runs the full harness `all`
 * (preflight → dump_sled → collect_files → register_ls → run → verify). Readings only, NO gate.
 *
 * Only touches os.tmpdir() throw-away dirs and evidence/W10/migration/{logs,reports}.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const EVID = path.resolve(__dirname, '..')
const REPO = path.resolve(EVID, '..', '..', '..')
const LOG_DIR = path.join(EVID, 'logs')
const REP_DIR = path.join(EVID, 'reports')
mkdirSync(LOG_DIR, { recursive: true })
mkdirSync(REP_DIR, { recursive: true })
const imp = rel => import(pathToFileURL(path.join(REPO, rel)).href)
const { cleanEnv, walkFiles, readMigrationArtifacts } = await imp('tests/migration/lib/harness.mjs')
const { entityTable } = await imp('tests/migration/lib/checks.mjs')
const sha256 = s => createHash('sha256').update(s).digest('hex')

function findHarnessExe() {
  const deps = path.join(REPO, 'src-tauri', 'target', 'debug', 'deps')
  for (const f of readdirSync(deps).filter(f => /^my_chat_lib-[0-9a-f]+\.exe$/.test(f)).map(f => path.join(deps, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)) {
    if (String(spawnSync(f, ['--list'], { encoding: 'utf8', env: cleanEnv(), timeout: 60000 }).stdout ?? '').includes('w4_harness_entry: test')) return f
  }
  throw new Error('harness exe not found')
}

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
      value: JSON.stringify({ id: cid, title: `性能会话 ${c}`, model_name: 'Perf Model', system_prompt: 'You are a performance fixture assistant.', created_at: '2026-03-01T08:00:00.000Z', updated_at: '2026-03-01T09:00:00.000Z', character_id: '', persona_id: '', summary: '', summary_msg_count: 0, work_mode: 'work' }),
    })
    for (let m = 1; m <= PER; m++) {
      const mid = `p-${c}-${m}`
      const role = m % 2 === 1 ? 'user' : 'assistant'
      const ts = new Date(Date.UTC(2026, 2, 1, 8, Math.floor(m / 60), m % 60)).toISOString()
      msgs.push({ key: `m:${cid}:${mid}`, value: JSON.stringify({ id: mid, conv_id: cid, role, content: `性能夹具消息 ${c}/${m}：这是一段用于测量迁移吞吐的合成正文，长度约六十字，不含任何真实数据或密钥信息。`, timestamp: ts, token_count: 32, model: role === 'assistant' ? 'Perf Model' : '', reasoning: '', seq: m, error: '', error_kind: '', bookmarked: false }) })
    }
  }
  write('conversations', convs)
  write('messages', msgs)
  write('models', [{ key: 'm:Perf Model', value: JSON.stringify({ name: 'Perf Model', provider: 'openai', api_url: 'http://127.0.0.1:8143/v1', api_key_encrypted: '', model: 'perf-1', params_json: '{}' }) }])
  write('settings', [{ key: 's:active_model', value: 'Perf Model' }, { key: 's:debug_x', value: 'perf' }])
  write('db_meta', [{ key: 'meta:version', value: '3' }])
  return { conversations: convs.length, messages: msgs.length }
}

const summary = { tool: 'W10-C perf10k', startedAt: new Date().toISOString(), host: { cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model ?? '', totalMemMB: Math.round(os.totalmem() / 1048576), freeMemMB: Math.round(os.freemem() / 1048576) } }
let tmp = null
try {
  const exe = findHarnessExe()
  summary.harness = { exe, exeSha256: sha256(readFileSync(exe)), exeMtime: statSync(exe).mtime.toISOString() }
  tmp = mkdtempSync(path.join(os.tmpdir(), 'mychat-w10c-perf-'))
  const oldRoot = path.join(tmp, 'com.my-chat')
  const newRoot = path.join(oldRoot, 'v6')
  mkdirSync(oldRoot, { recursive: true })
  const counts = buildPerfSled(path.join(tmp, 'sled-src'))
  const lsFile = path.join(tmp, 'ls.json')
  writeFileSync(lsFile, JSON.stringify([{ key: 'theme', value: 'dark' }, { key: 'locale', value: 'zh' }]), 'utf8')
  // pinned kernel (copy of the assembled app tree + node.exe), same pinning approach as rehearse.mjs
  const srcKernel = path.join(REPO, 'src-tauri', 'resources', 'kernel')
  const pinned = path.join(tmp, 'kernel-pinned')
  const rb = spawnSync('robocopy.exe', [path.join(srcKernel, 'app'), path.join(pinned, 'app'), '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:1'], { encoding: 'utf8', timeout: 300000 })
  if (!(rb.status !== null && rb.status < 8)) throw new Error('pin kernel app failed: ' + rb.status)
  mkdirSync(path.join(pinned, 'node'), { recursive: true })
  copyFileSync(path.join(srcKernel, 'node', 'node.exe'), path.join(pinned, 'node', 'node.exe'))
  summary.kernelPinned = {
    nodeSha256: sha256(readFileSync(path.join(pinned, 'node', 'node.exe'))),
    cliSha256: sha256(readFileSync(path.join(pinned, 'app', 'node_modules', '@mychat', 'kernel-migrate', 'lib', 'cli.js'))),
    appFiles: walkFiles(path.join(pinned, 'app')).length,
  }
  // record machine load right before starting (other agents W10-A/W10-D are running in parallel)
  const load = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-Process cargo,rustc,node,node,tauri,msbuild -ErrorAction SilentlyContinue | Group-Object Name | ForEach-Object { $_.Name + '=' + $_.Count + ' wsMB=' + [math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum)/1MB) }"], { encoding: 'utf8', timeout: 60000 })
  summary.loadBefore = { text: String(load.stdout ?? '').trim().split(/\r?\n/), freeMemMB: Math.round(os.freemem() / 1048576) }

  const baseEnv = cleanEnv({
    MYCHAT_OLD_ROOT: oldRoot,
    MYCHAT_NEW_ROOT: newRoot,
    MYCHAT_KERNEL_DIR: pinned,
    MYCHAT_HARNESS_SLED_SRC: path.join(tmp, 'sled-src'),
    DSH_TELEMETRY_DISABLED: '1',
    NODE_ENV: 'production',
  })
  // 1) seed sled
  let r = spawnSync(exe, ['w4_harness_entry', '--nocapture', '--test-threads=1'], { encoding: 'utf8', env: { ...baseEnv, MYCHAT_W4_HARNESS: 'seed_sled' }, maxBuffer: 64 * 1024 * 1024, cwd: REPO, timeout: 300000 })
  if (!String(r.stdout ?? '').includes('"ok":true')) throw new Error('seed_sled failed: ' + String(r.stdout ?? '').slice(-400))
  summary.fixture = { conversations: counts.conversations, messages: counts.messages, sledSourceBytes: walkFiles(path.join(tmp, 'sled-src')).reduce((a, f) => a + statSync(path.join(tmp, 'sled-src', ...f.split('/'))).size, 0) }

  // 2) measured `all`
  const envFile = path.join(tmp, 'harness.env')
  const envOut = { ...baseEnv, MYCHAT_W4_HARNESS: 'all', MYCHAT_HARNESS_LS_FILE: lsFile }
  writeFileSync(envFile, Object.entries(envOut).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', 'utf8')
  const outFile = path.join(tmp, 'harness.out')
  const errFile = path.join(tmp, 'harness.err')
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'run-measure.ps1'), '-Exe', exe, '-OutFile', outFile, '-ErrFile', errFile, '-EnvFile', envFile, '-WorkDir', REPO], { encoding: 'utf8', timeout: 20 * 60 * 1000 })
  const psOut = String(ps.stdout ?? '')
  const get = k => {
    const m = new RegExp(`${k}=(\\d+)`).exec(psOut)
    return m ? Number(m[1]) : null
  }
  summary.wallMs = get('WALL_MS')
  summary.memory = {
    harnessPeakSampledBytes: get('PEAK_HARNESS_SAMPLED_BYTES'),
    harnessPeakAfterExitBytes: get('PEAK_HARNESS_AFTER_BYTES'),
    treePeakSampledBytes: get('PEAK_TREE_SAMPLED_BYTES'),
    samples: get('SAMPLES'),
    harnessExit: get('HARNESS_EXIT'),
    note: 'tree = Rust harness + node.exe migrate child (Win32_Process WorkingSetSize sampled every ~100 ms + CIM latency); harness-only peak excludes the CLI child',
  }
  const mb = b => (b === null ? null : Math.round((b / 1048576) * 10) / 10)
  summary.memory.harnessPeakSampledMB = mb(summary.memory.harnessPeakSampledBytes)
  summary.memory.harnessPeakAfterExitMB = mb(summary.memory.harnessPeakAfterExitBytes)
  summary.memory.treePeakSampledMB = mb(summary.memory.treePeakSampledBytes)
  summary.loadAfter = { text: String(spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$p = Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 5 Name,Id,@{n='wsMB';e={[math]::Round($_.WorkingSet64/1MB)}}; $p | ForEach-Object { $_.Name + '#' + $_.Id + ' wsMB=' + $_.wsMB }"], { encoding: 'utf8', timeout: 60000 }).stdout ?? '').trim().split(/\r?\n/) }

  const stdout = existsSync(outFile) ? readFileSync(outFile, 'utf8') : ''
  const stderr = existsSync(errFile) ? readFileSync(errFile, 'utf8') : ''
  writeFileSync(path.join(LOG_DIR, 'perf10k-harness.stdout.log'), stdout)
  writeFileSync(path.join(LOG_DIR, 'perf10k-harness.stderr.log'), stderr)
  writeFileSync(path.join(LOG_DIR, 'perf10k-measure.ps1.out.log'), psOut + '\n--- ps stderr ---\n' + String(ps.stderr ?? ''))
  const at = stdout.indexOf('MYCHAT_HARNESS_RESULT ')
  let parsed = null
  if (at >= 0) {
    const nl = stdout.indexOf('\n', at)
    parsed = JSON.parse(stdout.slice(at + 'MYCHAT_HARNESS_RESULT '.length, nl === -1 ? undefined : nl).replace(/\r$/, ''))
  }
  summary.harnessOk = parsed?.ok === true
  summary.harnessError = parsed?.error ?? null
  const art = readMigrationArtifacts(newRoot)
  summary.state = art.state ? { v: art.state.v, phase: art.state.phase, runId: art.state.runId } : null
  summary.report = art.report
    ? {
        status: art.report.status,
        checks: art.report.checks,
        secrets: { entries: art.report.secrets?.entries, locked: art.report.secrets?.locked?.length, plaintextLeaks: art.report.secrets?.plaintextLeaks },
        files: art.report.files,
        entityTotals: (art.report.entities ?? []).reduce((a, e) => ({ entities: a.entities + 1, src: a.src + (e.srcCount ?? 0), dst: a.dst + (e.dstCount ?? 0), raw: a.raw + (e.rawArchived ?? 0), dropped: a.dropped + (e.dropped ?? 0) }), { entities: 0, src: 0, dst: 0, raw: 0, dropped: 0 }),
        entityTable: entityTable(art.report),
        rawRow: (art.report.entities ?? []).filter(e => /raw|legacy/i.test(e.entity)),
      }
    : null
  copyIf(path.join(newRoot, 'migration', 'report.json'), path.join(REP_DIR, 'perf10k-report.json'))
  copyIf(path.join(newRoot, 'migration', 'verify-node.json'), path.join(REP_DIR, 'perf10k-verify-node.json'))
  copyIf(path.join(newRoot, 'migration', 'state.json'), path.join(REP_DIR, 'perf10k-state.json'))
  summary.verdict = { complete: art.report?.status === 'complete' && art.state?.phase === 'complete', allD: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].every(k => art.report?.checks?.[k]?.ok === true) }
  console.log(`[perf10k] wall=${summary.wallMs}ms harnessPeak=${summary.memory.harnessPeakSampledMB}MB treePeak=${summary.memory.treePeakSampledMB}MB status=${art.report?.status} verdict=${JSON.stringify(summary.verdict)}`)
} catch (e) {
  summary.fatal = { message: String(e?.message ?? e), stack: String(e?.stack ?? '') }
  console.error('[perf10k] FATAL', summary.fatal.message)
  process.exitCode = 1
} finally {
  summary.finishedAt = new Date().toISOString()
  writeFileSync(path.join(REP_DIR, 'perf10k.json'), JSON.stringify(summary, null, 2))
  try {
    if (tmp) rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    /* ignore */
  }
}
function copyIf(src, dst) {
  if (existsSync(src)) copyFileSync(src, dst)
}
