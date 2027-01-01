/**
 * App event emission (shared contract with `@mychat/kernel-workflows`, FC-07 AppEventName).
 *
 * PRIMARY: `ctx.emit('mychat/app-event', { name, payload, at })`.
 * ALSO (best-effort): `ctx.emit(name, payload)` with the SAME payload object reference so listeners on the
 * dot-name channel fire too (kernel-workflows dedupes by payload identity). Every emit is isolated: a throwing
 * listener must never break the calling RPC.
 */
export const APP_EVENT_CHANNEL = 'mychat/app-event'

export function emitAppEvent(ctx: any, name: string, payload: Record<string, unknown>, at?: string): boolean {
  if (ctx === null || ctx === undefined || typeof ctx.emit !== 'function') return false
  const stamp = at ?? new Date().toISOString()
  let ok = false
  try {
    ctx.emit(APP_EVENT_CHANNEL, { name, payload, at: stamp })
    ok = true
  } catch {
    /* listener failure must never break the RPC */
  }
  try {
    ctx.emit(name, payload)
    ok = true
  } catch {
    /* listener failure must never break the RPC */
  }
  return ok
}
