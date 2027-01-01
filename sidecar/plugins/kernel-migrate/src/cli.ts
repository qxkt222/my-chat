/**
 * @mychat/kernel-migrate CLI (00-FREEZE C6 / 02 §7): `lib/cli.js --phase convert|verify --old-root
 * <oldRoot> --new-root <v6> [--force]`. stdout: NDJSON progress + one final result line; stderr: logs.
 * convert writes ledger/progress/report; verify writes ONLY verify-node.json.
 */
import { runConvert } from './convert/convert'
import { runVerify } from './verify/verify'
import { emitResult } from './runtime'

interface Args {
  phase?: string
  oldRoot?: string
  newRoot?: string
  force: boolean
  help: boolean
  unknown: string[]
}

function parseArgs(argv: string[]): Args {
  const out: Args = { force: false, help: false, unknown: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    const eq = arg.indexOf('=')
    const name = eq >= 0 ? arg.slice(0, eq) : arg
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined
    const takeValue = (): string | undefined => {
      if (inline !== undefined) return inline
      i += 1
      return argv[i]
    }
    switch (name) {
      case '--phase':
        out.phase = takeValue()
        break
      case '--old-root':
        out.oldRoot = takeValue()
        break
      case '--new-root':
        out.newRoot = takeValue()
        break
      case '--force':
        out.force = true
        break
      case '--help':
      case '-h':
        out.help = true
        break
      default:
        out.unknown.push(arg)
    }
  }
  return out
}

const USAGE = `usage: cli.js --phase convert|verify --old-root <oldRoot> --new-root <v6> [--force]`

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  const phase = args.phase === 'verify' ? 'verify' : 'convert'
  if (args.help) {
    process.stderr.write(USAGE + '\n')
    return 0
  }
  if (args.phase !== 'convert' && args.phase !== 'verify') {
    const error = { code: 'args', message: `--phase must be convert or verify (got ${JSON.stringify(args.phase ?? null)})` }
    process.stderr.write(`[kernel-migrate] ${error.message}\n${USAGE}\n`)
    emitResult({ phase, ok: false, status: 'failed', error })
    return 1
  }
  if (args.unknown.length > 0) {
    const error = { code: 'args', message: `unknown argument(s): ${args.unknown.join(' ')}` }
    process.stderr.write(`[kernel-migrate] ${error.message}\n${USAGE}\n`)
    emitResult({ phase, ok: false, status: 'failed', error })
    return 1
  }
  if (typeof args.oldRoot !== 'string' || args.oldRoot.trim() === '' || typeof args.newRoot !== 'string' || args.newRoot.trim() === '') {
    const error = { code: 'args', message: '--old-root and --new-root are required' }
    process.stderr.write(`[kernel-migrate] ${error.message}\n${USAGE}\n`)
    emitResult({ phase, ok: false, status: 'failed', error })
    return 1
  }
  if (phase === 'verify') {
    const outcome = await runVerify({ oldRoot: args.oldRoot, newRoot: args.newRoot })
    return outcome.exitCode
  }
  const outcome = await runConvert({ oldRoot: args.oldRoot, newRoot: args.newRoot, force: args.force })
  return outcome.exitCode
}

main().then(
  code => {
    process.exitCode = code
    // Safety net: never hang on a stray handle; the outcome line has already been written.
    const timer = setTimeout(() => process.exit(code), 4000)
    timer.unref()
  },
  error => {
    const message = String((error as Error)?.stack ?? error).slice(0, 400)
    process.stderr.write(`[kernel-migrate] fatal: ${message}\n`)
    emitResult({ phase: 'convert', ok: false, status: 'failed', error: { code: 'fatal', message: String((error as Error)?.message ?? error).slice(0, 200) } })
    process.exitCode = 1
  },
)
