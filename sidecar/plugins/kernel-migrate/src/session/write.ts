/**
 * Session log write / read-back through the vendored DSH persistence API (00-FREEZE C2, §12.10; never hand-writes JSONL/zstd). Committed logs are never overwritten.
 */
import { validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { canonicalJson, sha256Hex } from '../util'

export interface SessionHeaderLike {
  version: 4
  id: string
  createdAt: number
  /** Standard app workspace (`<v6>/workspace`): the DSH session cwd every migrated header records. */
  cwd: string
  isSeeded: false
  agentPreset: string
}

export interface ExistingSession {
  exists: boolean
  header?: any
  events?: any[]
}

/** Read an existing stored session (read-only handle), or report that none exists. */
export async function readExistingSession(persistence: any, sessionId: string): Promise<ExistingSession> {
  const snapshot = await persistence.stat(sessionId)
  if (snapshot === undefined || snapshot === null) return { exists: false }
  const handle = await persistence.open(sessionId, 'read')
  try {
    const result = await handle.read()
    return { exists: true, header: handle.header, events: Array.from(result.events) }
  } finally {
    await handle.close()
  }
}

export function eventsHash(events: readonly any[]): string {
  return sha256Hex(canonicalJson(events))
}

export function headerMatches(a: any, b: SessionHeaderLike): boolean {
  if (a === null || typeof a !== 'object') return false
  return (
    a.version === b.version &&
    a.id === b.id &&
    a.createdAt === b.createdAt &&
    a.cwd === b.cwd &&
    a.isSeeded === b.isSeeded &&
    a.agentPreset === b.agentPreset &&
    a.parentSession === undefined &&
    a.origin === undefined &&
    // the jsonl backend restores an explicit delegationDepth: 0 for top-level sessions
    (a.delegationDepth === undefined || a.delegationDepth === 0)
  )
}

/**
 * Validate + write one session log and read it back.
 * @returns read-back facts; throws on any validation / persistence / read-back mismatch.
 */
export async function writeSessionLog(
  persistence: any,
  header: SessionHeaderLike,
  events: readonly any[],
): Promise<{ outBytes?: number; eventCount: number; readBackSha256: string }> {
  validateSessionLog(header as any, events as any)
  const handle = await persistence.create(header)
  try {
    if (events.length > 0) await handle.append(events)
    await handle.flush()
  } finally {
    await handle.close()
  }
  const back = await readExistingSession(persistence, header.id)
  if (!back.exists || back.events === undefined) throw new Error('session log missing after write')
  if (back.events.length !== events.length) throw new Error(`session read-back event count ${back.events.length} != ${events.length}`)
  if (eventsHash(back.events) !== eventsHash(events)) throw new Error('session read-back event hash mismatch')
  const snapshot = await persistence.stat(header.id)
  return {
    outBytes: typeof snapshot?.sizeBytes === 'number' ? snapshot.sizeBytes : undefined,
    eventCount: back.events.length,
    readBackSha256: eventsHash(back.events),
  }
}
