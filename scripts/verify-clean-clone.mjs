#!/usr/bin/env node
/**
 * scripts/verify-clean-clone.mjs — 在干净 clone（强制 core.autocrlf=true）里复跑构建 / 装配 / 环境敏感测试。
 *
 * 目的：抓「本地门禁全绿、干净 checkout / CI 挂」这一类问题——.gitignore 误伤导致文件未入库、
 * Windows CRLF 归一化破坏字节哈希、构建依赖本机未跟踪产物、路径/环境敏感测试。
 * 背景：2027-01-02 0.6.0 首次推送后 CI 两连红，5 个根因本地 gate all 全部没抓到（见 HANDOFF）。
 *
 *   node scripts/verify-clean-clone.mjs          # 默认流程（约 2–4 分钟）
 *   node scripts/verify-clean-clone.mjs --full   # 额外跑完整 vitest（npm test）
 *   node scripts/verify-clean-clone.mjs --keep   # 保留临时 clone 供排查（失败时默认保留）
 *
 * 步骤：
 *   1. 从当前已提交的 HEAD 克隆到临时目录（`-c core.autocrlf=true` 模拟 Windows 默认检出行为）
 *   2. 字节一致性：本地工作树 vs clone 的关键目录（sidecar/vendor、tests/fixtures 等）——抓未入库/被转换的文件
 *   3. npm ci → npm run build → sidecar npm ci → fetch-runtimes --node → assemble-kernel → assemble-kernel --check
 *   4. 环境敏感检查：tests/migration/fixtures.test.mjs、SettingsPanel.test.tsx；--full 时 npm test
 *   5. 断言 clone 的 `git status --porcelain` 为空（构建/装配不得改动已跟踪文件）
 *
 * 只验证已提交内容：工作树不干净时会给警告（未提交改动不会被 clone）。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FLAGS = new Set(process.argv.slice(2))
const KEEP = FLAGS.has('--keep')
const FULL = FLAGS.has('--full')
const IS_WIN = process.platform === 'win32'
const T0 = Date.now()

/** 必须与本地工作树逐字节一致的路径（文件或目录）。 */
const PARITY_PATHS = [
  'sidecar/vendor',
  'sidecar/vendor-manifest.json',
  'sidecar/THIRD_PARTY_NOTICES.txt',
  'sidecar/plugins/dsh-kernel-bundle/cordis.patch.yml',
  'src-tauri/resources/kernel/THIRD_PARTY_NOTICES.txt',
  'tests/fixtures',
]

function log(message) {
  console.log(`[verify-clean] ${message}`)
}

/** Git Bash / npm run 下 PATH 可能是 POSIX 冒号格式（/d/...:/usr/bin），cmd.exe 读不懂；转成 Windows 格式。 */
function windowsPathFromPosix(envPath) {
  return envPath
    .split(':')
    .map(entry => {
      const m = /^\/(?:cygdrive\/)?([a-zA-Z])(?:\/(.*))?$/.exec(entry)
      return m ? `${m[1].toUpperCase()}:\\${(m[2] ?? '').replace(/\//g, '\\')}` : entry
    })
    .join(';')
}

/**
 * Windows 下 `shell: true` 起的是 cmd.exe。npm run 启动本脚本时 PATH 是 POSIX 冒号格式，
 * 直接传给 cmd 会找不到 npm/node；需要转成 Windows 格式。进程 env 里可能同时存在
 * `Path` 与 `PATH` 两种大小写（npm 会再加一个），必须全部删掉再设唯一的 PATH。
 */
function shellEnv() {
  if (!IS_WIN) return undefined
  const current = process.env.PATH ?? process.env.Path ?? ''
  if (current.includes(';')) return undefined // 已是原生 Windows 格式，不覆盖
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key]
  env.PATH = windowsPathFromPosix(current)
  return env
}

function run(cmd, args, { cwd = ROOT, shell = false } = {}) {
  const env = shell ? shellEnv() : undefined
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell, env, maxBuffer: 64 * 1024 * 1024 })
  if (res.error) throw new Error(`无法执行 ${cmd} ${args.join(' ')}: ${res.error.message}`)
  if (res.status !== 0) {
    const tail = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim().split(/\r?\n/).slice(-30).join('\n')
    throw new Error(`${cmd} ${args.join(' ')} 失败（exit ${res.status}）\n${tail}`)
  }
  return res.stdout ?? ''
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** rel → sha256（只收普通文件；目录递归）。 */
function hashTree(root, rel) {
  const map = new Map()
  const abs = path.join(root, rel)
  if (!existsSync(abs)) return map
  if (statSync(abs).isFile()) {
    map.set(rel, sha256File(abs))
    return map
  }
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.isFile()) map.set(path.relative(root, p).split(path.sep).join('/'), sha256File(p))
    }
  }
  walk(abs)
  return map
}

/** 本地工作树 vs clone：关键路径必须逐字节一致（抓未入库 / CRLF 被转换 / 本地残留）。 */
function checkParity(clone) {
  const problems = []
  for (const rel of PARITY_PATHS) {
    const host = hashTree(ROOT, rel)
    const copy = hashTree(clone, rel)
    for (const [f, hash] of host) {
      if (!copy.has(f)) problems.push(`仅本地存在（未入库或被 .gitignore 忽略）: ${f}`)
      else if (copy.get(f) !== hash) problems.push(`字节不一致（CRLF/内容被改写）: ${f}`)
    }
    for (const f of copy.keys()) if (!host.has(f)) problems.push(`仅 clone 存在（本地缺失）: ${f}`)
  }
  if (problems.length > 0) {
    throw new Error(`关键路径字节一致性检查失败（${problems.length} 处）：\n  - ${problems.slice(0, 30).join('\n  - ')}`)
  }
  log(`字节一致性 OK（${PARITY_PATHS.length} 个关键路径与本地工作树逐字节相同）`)
}

/** 准备内核 Node（.runtime-cache，gitignored）：优先本机缓存，否则按钉值从 nodejs.org 下载。 */
async function prepareNodePin(clone) {
  if (!IS_WIN) {
    log('非 Windows：跳过内核 Node / assemble-kernel（内核 sidecar 仅 Windows 打包）')
    return false
  }
  const pin = JSON.parse(readFileSync(path.join(clone, 'scripts', 'runtime-pins.json'), 'utf8')).runtimes.node
  const rel = path.join('.runtime-cache', pin.cacheDir, pin.file)
  const dst = path.join(clone, rel)
  const valid = file =>
    existsSync(file) && statSync(file).size === pin.sizeBytes && sha256File(file) === pin.sha256
  if (valid(dst)) return true
  const hostCopy = path.join(ROOT, rel)
  if (valid(hostCopy)) {
    mkdirSync(path.dirname(dst), { recursive: true })
    copyFileSync(hostCopy, dst)
    log(`内核 Node ${pin.version}：从本机 .runtime-cache 复制（size+sha256 校验通过）`)
    return true
  }
  const url = `https://nodejs.org/dist/v${pin.version}/win-x64/${pin.file}`
  log(`内核 Node ${pin.version}：本机无缓存，下载 ${url}`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`下载 ${url} 失败: HTTP ${res.status}`)
  mkdirSync(path.dirname(dst), { recursive: true })
  writeFileSync(dst, Buffer.from(await res.arrayBuffer()))
  if (!valid(dst)) throw new Error(`下载的 ${pin.file} 与 runtime-pins.json 的 size/sha256 不一致`)
  log(`内核 Node ${pin.version}：下载完成并校验通过`)
  return true
}

const TMP = path.join(os.tmpdir(), `mychat-verify-clean-${process.pid}-${Math.random().toString(16).slice(2, 8)}`)
const CLONE = path.join(TMP, 'repo')

async function main() {
  const tmp = TMP
  const clone = CLONE

  const dirty = run('git', ['status', '--porcelain']).trim()
  if (dirty !== '') log('警告：工作树有未提交改动；本次只验证已提交的 HEAD（未提交改动不会被 clone）')

  const head = run('git', ['rev-parse', '--short', 'HEAD']).trim()
  mkdirSync(tmp, { recursive: true })
  log(`clone HEAD ${head} → ${clone}（core.autocrlf=true）`)
  run('git', ['clone', '--quiet', '-c', 'core.autocrlf=true', ROOT, clone], { cwd: tmp })
  if (run('git', ['config', '--get', 'core.autocrlf'], { cwd: clone }).trim() !== 'true') {
    throw new Error('clone 的 core.autocrlf 不是 true（未能模拟 Windows 默认检出）')
  }

  checkParity(clone)

  // 根包唯一需要 install 脚本的是 tesseract.js 的 opencollective 捐赠提示（`opencollective-postinstall || true`，
  // Windows cmd 下 `true` 不可用会失败），与构建无关；fsevents 是 macOS optional。用 --ignore-scripts 跳过。
  log('npm ci（根，--ignore-scripts）...')
  run('npm', ['ci', '--ignore-scripts'], { cwd: clone, shell: IS_WIN })
  log('npm run build ...')
  run('npm', ['run', 'build'], { cwd: clone, shell: IS_WIN })

  // sidecar 的 esbuild 走 optionalDependencies（@esbuild/win32-x64 自带二进制），postinstall 只做校验；
  // 同样用 --ignore-scripts，避免 npm 生命周期子 cmd 对 PATH 的依赖。
  log('npm ci（sidecar，--ignore-scripts）...')
  run('npm', ['ci', '--ignore-scripts'], { cwd: path.join(clone, 'sidecar'), shell: IS_WIN })

  if (await prepareNodePin(clone)) {
    log('fetch-runtimes --node ...')
    run(process.execPath, ['scripts/fetch-runtimes.mjs', '--node'], { cwd: clone })
    log('assemble-kernel ...')
    run(process.execPath, ['scripts/assemble-kernel.mjs'], { cwd: clone })
    log('assemble-kernel --check ...')
    run(process.execPath, ['scripts/assemble-kernel.mjs', '--check'], { cwd: clone })
  }

  log('gen-fixtures --check ...')
  run(process.execPath, ['tests/fixtures/authoring/gen-fixtures.mjs', '--check'], { cwd: clone })

  if (IS_WIN) {
    log('tests/migration/fixtures.test.mjs ...')
    run(process.execPath, ['--test', 'tests/migration/fixtures.test.mjs'], { cwd: clone })
  }

  log('vitest SettingsPanel.test.tsx ...')
  run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'src/panels/settings/SettingsPanel.test.tsx'], { cwd: clone })

  if (FULL) {
    log('npm test（完整 vitest）...')
    run('npm', ['test'], { cwd: clone, shell: IS_WIN })
  }

  const after = run('git', ['status', '--porcelain'], { cwd: clone }).trim()
  if (after !== '') {
    throw new Error(`构建/装配后 clone 工作树不干净（生成物与入库内容不一致或产生了未跟踪文件）：\n${after}`)
  }
  log('git status 干净（构建/装配未改动已跟踪文件）')
}

let passed = false
try {
  await main()
  passed = true
  log(`PASS（${((Date.now() - T0) / 1000).toFixed(1)}s）`)
} catch (error) {
  process.exitCode = 1
  console.error(`[verify-clean] FAIL: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  // 成功默认清理；失败或 --keep 时保留临时 clone 供排查。
  if (passed && !KEEP) {
    try {
      rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch (error) {
      log(`清理临时目录失败（可手动删除）：${TMP} — ${error instanceof Error ? error.message : String(error)}`)
    }
  } else if (existsSync(TMP)) {
    console.error(`[verify-clean] 临时 clone 保留在：${CLONE}`)
  }
}
