#!/usr/bin/env node
/**
 * `@mychat/kernel-overlay` CLI — pre-start overlay compiler (00-FREEZE R19 / §3.1).
 *
 *   node lib/cli.js --home <DSH_HOME> --data-root <v6> [--stdout]
 *
 * Reads `<DSH_HOME>/data/mychat_models.json`, `<DSH_HOME>/data/mychat_mcp.json` and
 * `<DSH_HOME>/plugins-overlay/*.yml`, then atomically writes `<DSH_HOME>/cordis.patch.yml`
 * (tmp + rename). A missing input file means "empty table set"; a malformed input file aborts the
 * compile with exit 1 and leaves the previous overlay untouched (Rust keeps serving it).
 *
 * `--stdout` prints the generated YAML instead of writing the file (diagnostics/tests; implies
 * `--dry-run`). A one-line JSON summary (ids/counts only — never secret values) is printed to
 * stdout for diagnostics; warnings go to stderr.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileOverlay, OVERLAY_FILENAME, parseStorageDocument, PLUGINS_OVERLAY_DIRNAME } from './overlay'
import type { PluginFragmentInput } from './overlay'

export interface CliOptions {
  home: string
  dataRoot: string
  stdout: boolean
  env: Record<string, string | undefined>
}

export function parseCliArgs(argv: string[], env: Record<string, string | undefined> = process.env): CliOptions {
  let home = ''
  let dataRoot = ''
  let stdout = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--home') {
      home = argv[++i] ?? ''
    } else if (arg.startsWith('--home=')) {
      home = arg.slice('--home='.length)
    } else if (arg === '--data-root') {
      dataRoot = argv[++i] ?? ''
    } else if (arg.startsWith('--data-root=')) {
      dataRoot = arg.slice('--data-root='.length)
    } else if (arg === '--stdout') {
      stdout = true
    } else if (arg === '--help' || arg === '-h') {
      throw new UsageError()
    } else {
      throw new UsageError(`unknown argument: ${arg}`)
    }
  }
  if (home.trim() === '') throw new UsageError()
  const resolvedHome = path.resolve(home)
  const resolvedDataRoot = dataRoot.trim() === '' ? path.dirname(resolvedHome) : path.resolve(dataRoot)
  return { home: resolvedHome, dataRoot: resolvedDataRoot, stdout, env }
}

export class UsageError extends Error {
  constructor(message = 'usage: cli.js --home <DSH_HOME> [--data-root <v6>] [--stdout]') {
    super(message)
    this.name = 'UsageError'
  }
}

function readOptionalText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw error
  }
}

function readPluginFragments(home: string): PluginFragmentInput[] {
  const dir = path.join(home, PLUGINS_OVERLAY_DIRNAME)
  if (!existsSync(dir)) return []
  const fragments: PluginFragmentInput[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) continue
    const id = entry.name.replace(/\.ya?ml$/i, '')
    fragments.push({ id, text: readFileSync(path.join(dir, entry.name), 'utf8') })
  }
  return fragments
}

/** Atomic write: temp sibling (mode 0o600) + rename; temp removed on failure. */
function writeAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* best effort */
    }
    throw error
  }
}

export interface RunResult {
  exitCode: number
  yaml?: string
  summary?: unknown
  warnings: string[]
  error?: string
}

/** Run the compiler for parsed options; never throws (returns exitCode + error text). */
export function runOverlay(options: CliOptions): RunResult {
  const warnings: string[] = []
  try {
    const dataDir = path.join(options.home, 'data')
    let models: Record<string, unknown> | null = null
    let mcp: Record<string, unknown> | null = null
    const modelsText = readOptionalText(path.join(dataDir, 'mychat_models.json'))
    if (modelsText !== null) {
      try {
        models = parseStorageDocument(modelsText)
      } catch (error) {
        return { exitCode: 1, warnings, error: `mychat_models.json is malformed: ${(error as Error)?.message ?? String(error)}` }
      }
    }
    const mcpText = readOptionalText(path.join(dataDir, 'mychat_mcp.json'))
    if (mcpText !== null) {
      try {
        mcp = parseStorageDocument(mcpText)
      } catch (error) {
        return { exitCode: 1, warnings, error: `mychat_mcp.json is malformed: ${(error as Error)?.message ?? String(error)}` }
      }
    }
    const pluginFragments = readPluginFragments(options.home)
    const compiled = compileOverlay({ models, mcp, pluginFragments, dataRoot: options.dataRoot, env: options.env })
    warnings.push(...compiled.warnings)
    if (!options.stdout) writeAtomic(path.join(options.home, OVERLAY_FILENAME), compiled.yaml)
    return { exitCode: 0, yaml: compiled.yaml, summary: compiled.summary, warnings }
  } catch (error) {
    return { exitCode: 1, warnings, error: (error as Error)?.message ?? String(error) }
  }
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  let options: CliOptions
  try {
    options = parseCliArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`kernel-overlay: ${(error as Error)?.message ?? String(error)}\n`)
    process.exit(2)
  }
  const result = runOverlay(options)
  for (const warning of result.warnings) process.stderr.write(`kernel-overlay: warning: ${warning}\n`)
  if (result.exitCode !== 0) {
    process.stderr.write(`kernel-overlay: ${result.error ?? 'compile failed'}\n`)
    process.exit(1)
  }
  if (options.stdout) process.stdout.write(result.yaml ?? '')
  else process.stdout.write(`${JSON.stringify({ ok: true, summary: result.summary })}\n`)
  process.exit(0)
}
