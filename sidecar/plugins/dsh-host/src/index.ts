/**
 * @mychat/dsh-host — the kernel bundle's first row (`mychat-host`).
 *
 * Two jobs (00-FREEZE F3, §3.2, S2):
 *  1. Print the readiness line on stdout once the Loader tree settled and the startup audit passed:
 *       mychat-ready {"protocol":1,"origin":"http://127.0.0.1:<dshPort>","token":"<43 chars base64url>",
 *                     "pid":<n>,"kernel":"0.4.0-rc.2","profile":"mychat","home":"<DSH_HOME>","generation":"<n>"}
 *     This mirrors `announceReady` of `@deepseek-ai/dsh-web-app` (which my-chat does not vendor):
 *     wait for `loader.await()`, run `auditStartupEntries`, then collect the authenticated entry URL
 *     that `dsh-host-authentication-token` publishes on the `webserver/entry-url` event. The token is
 *     never logged.
 *  2. Provide the process-wide NDJSON host pipe as the `mychatHost` service (see ./pipe.ts), with a
 *     built-in `kernel.ping` handler (S4).
 *
 * `apply` is the exact hook timing of dsh-web-app; the DSH launcher commits `appReady` right after
 * `boot()` returns, which is when the API gateway registers the `/api/remote.mux` WebSocket route.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { auditStartupEntries } from '@deepseek-ai/dsh-app-boot'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { Context } from '@deepseek-ai/cordis'
import { createHostPipe, PREFIX_READY, writeProtocolLine } from './pipe'

export const name = 'mychat-host'
export const inject = ['webServer']

/** If the ready line has not been emitted by then, fail loudly (Rust times out at 30 s anyway). */
const READY_TIMEOUT_MS = 25_000

function readKernelVersion(): string {
  try {
    const require = createRequire(import.meta.url)
    const manifestPath = require.resolve('@deepseek-ai/dsh/package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : 'unknown'
  } catch {
    return 'unknown'
  }
}

export function apply(ctx: any): void {
  const pipe = createHostPipe()
  // Expose the host pipe to sibling kernel plugins (e.g. @mychat/kernel-credentials reads it via
  // ctx.get('mychatHost')).
  ctx.provide('mychatHost', pipe)
  ctx.effect(() => pipe.handle('kernel.ping', () => ({ pong: true, pid: process.pid, ts: Date.now() })))

  let announced = false
  const timer = setTimeout(() => {
    process.stderr.write(`mychat-host: ready line was not emitted within ${READY_TIMEOUT_MS} ms\n`)
    process.exit(3)
  }, READY_TIMEOUT_MS)
  timer.unref?.()

  const announce = (): void => {
    if (announced) return
    if (ctx.get('webServer') === undefined) throw new Error('webServer service disappeared before readiness')
    const entries: Array<{ label?: string; url?: string; open?: boolean }> = []
    ctx.emit(ctx.webServer, 'webserver/entry-url', `${String(ctx.webServer.getOrigin())}/`, entries)
    const entry = entries.find(item => item.label === 'dsh web') ?? entries.find(item => item.open) ?? entries[0]
    if (entry?.url === undefined) {
      throw new Error('no webserver entry URL was announced (is the authentication-token row mounted?)')
    }
    const url = new URL(entry.url)
    const token = url.searchParams.get('token')
    if (token === null || token.length === 0) throw new Error('webserver entry URL carries no token parameter')
    announced = true
    clearTimeout(timer)
    // Never log the URL/token: the payload goes to stdout only.
    writeProtocolLine(PREFIX_READY, {
      protocol: 1,
      origin: url.origin,
      token,
      pid: process.pid,
      kernel: readKernelVersion(),
      profile: typeof ctx.get('profileContext')?.name === 'string' ? ctx.get('profileContext').name : 'mychat',
      home: resolveDshHome(),
      generation: process.env.MYCHAT_GENERATION ?? '',
    })
  }

  const fail = (error: unknown): void => {
    clearTimeout(timer)
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    process.stderr.write(`mychat-host: not ready: ${detail}\n`)
  }

  const root = ctx[Context.root]
  const afterSettle = async (): Promise<void> => {
    await auditStartupEntries(root, 'mychat', () => {})
    announce()
  }
  const settled = ctx.get('loader')?.await()
  if (settled === undefined) {
    void afterSettle().catch(fail)
  } else {
    void settled.then(afterSettle).catch(fail)
  }
}
