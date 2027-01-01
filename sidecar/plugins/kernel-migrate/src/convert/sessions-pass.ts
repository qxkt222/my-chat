/**
 * Sessions pass: validate + write every session job through the vendored jsonl persistence (create → append → flush → close → read-back), idempotently. Identical log → skipped; committed PREFIX of the
 * desired events (crash mid-batch) → discard + rewrite identically; anything else → failure, no write. D2: stored log is inverted via `toLegacy` and compared against the normalised source.
 */
import type { MigrateEnv } from './env'
import { toLegacy } from '../session/inverse'
import { normalizeMessage, normalizeTavernMessageForCompare, normalizeWorkConversation, normalizeWorkMessageForCompare } from '../session/model'
import { eventsHash, headerMatches, readExistingSession, writeSessionLog } from '../session/write'
import { canonicalEqual, canonicalJson, sha256Hex } from '../util'

/** Delete a session artifact left by an interrupted own convert run (official persistence deletion API). */
async function discardPartialSession(persistence: any, sessionId: string): Promise<void> {
  if (typeof persistence.reserveDeletion === 'function') {
    const reservation = await persistence.reserveDeletion(sessionId)
    try {
      await reservation.delete()
    } finally {
      try {
        await reservation.release?.()
      } catch {
        /* already released after delete */
      }
    }
    return
  }
  throw new Error('persistence backend cannot discard a partial session log')
}

function isPrefixOf(existing: readonly any[], desired: readonly any[]): boolean {
  if (existing.length > desired.length) return false
  if (existing.length === 0) return true
  return eventsHash(existing as any[]) === sha256Hex(canonicalJson(desired.slice(0, existing.length)))
}

export async function writeAllSessions(env: MigrateEnv): Promise<void> {
  const persistence = env.store.persistence
  const jobs: any[] = env.state.sessionJobs
  const total = jobs.length
  let done = 0
  for (const job of jobs) {
    const stConv = env.report.stat(job.entities.conv)
    const stMsg = env.report.stat(job.entities.msg)
    try {
      let existing: { exists: boolean; header?: any; events?: any[] } | null = null
      let torn = false
      try {
        existing = await readExistingSession(persistence, job.sessionId)
      } catch {
        // an unreadable/torn artifact from an interrupted own run: treated like a partial prefix below
        torn = true
      }
      let events: any[] = job.events
      let wroteFresh = false
      if (existing !== null && existing.exists) {
        const sameHeader = headerMatches(existing.header, job.header)
        if (sameHeader && eventsHash(existing.events!) === eventsHash(job.events)) {
          events = existing.events!
          stConv.skipped += 1
          stMsg.skipped += job.sourceMessages.length
        } else if (sameHeader && isPrefixOf(existing.events!, job.events)) {
          // The previous convert was interrupted mid-batch and left a committed PREFIX of this very log
          // (never ledger-recorded). Discard through the persistence deletion API and rewrite identically.
          await discardPartialSession(persistence, job.sessionId)
          const written = await writeSessionLog(persistence, job.header, job.events)
          events = job.events
          wroteFresh = true
          env.ledger.append('sessions', {
            id: job.sessionId,
            srcSha256: job.srcSha256,
            events: written.eventCount,
            outBytes: written.outBytes ?? null,
            resumedFrom: existing.events!.length,
            readBackSha256: written.readBackSha256,
          })
        } else {
          env.report.fail(job.entities.conv, job.sessionId, 'session-exists-different', 'committed session log differs from the converted source; refusing to overwrite')
          env.report.fail(job.entities.msg, job.sessionId, 'session-exists-different', 'committed session log differs', job.sourceMessages.length)
          done += 1
          env.progress.tick('sessions', done, total, job.sessionId)
          continue
        }
      } else if (torn) {
        await discardPartialSession(persistence, job.sessionId)
        const written = await writeSessionLog(persistence, job.header, job.events)
        events = job.events
        wroteFresh = true
        env.ledger.append('sessions', {
          id: job.sessionId,
          srcSha256: job.srcSha256,
          events: written.eventCount,
          outBytes: written.outBytes ?? null,
          resumedFrom: 'torn',
          readBackSha256: written.readBackSha256,
        })
      } else {
        const written = await writeSessionLog(persistence, job.header, job.events)
        events = job.events
        wroteFresh = true
        env.ledger.append('sessions', {
          id: job.sessionId,
          srcSha256: job.srcSha256,
          events: written.eventCount,
          outBytes: written.outBytes ?? null,
          readBackSha256: written.readBackSha256,
        })
      }
      void wroteFresh

      // ── D2 through the inverse function ───────────────────────────────────
      const legacy = toLegacy(events, { kind: job.kind, legacyId: job.legacyId, record: job.convRecord, bookmarks: job.bookmarks })
      let convOk: boolean
      if (job.kind === 'work') {
        convOk = canonicalEqual(normalizeWorkConversation(legacy.conversation), job.sourceConversation)
      } else {
        const convFields = { ...legacy.conversation }
        delete convFields.messages
        convOk = canonicalEqual(convFields, job.sourceConversation)
      }
      if (convOk) stConv.roundtripOk += 1
      else {
        stConv.roundtripFail += 1
        env.report.fail(job.entities.conv, job.legacyId, 'd2-roundtrip', 'reconstructed conversation differs from source')
      }

      const sourceMessages: any[] = job.sourceMessages
      const reconstructed = legacy.messages as any[]
      let okCount = 0
      let failCount = 0
      for (let i = 0; i < sourceMessages.length; i += 1) {
        const rawMsg = reconstructed[i]
        if (rawMsg === undefined) {
          failCount += 1
          env.report.fail(job.entities.msg, `${job.legacyId}#${i}`, 'd2-roundtrip', 'message missing after reconstruction')
          continue
        }
        const normalized = normalizeMessage(job.kind, rawMsg, i)
        if ('invalid' in normalized) {
          failCount += 1
          env.report.fail(job.entities.msg, `${job.legacyId}#${i}`, 'd2-roundtrip', 'reconstructed message is invalid')
          continue
        }
        const compare = job.kind === 'work' ? normalizeWorkMessageForCompare(normalized, job.legacyId) : normalizeTavernMessageForCompare(normalized)
        if (canonicalEqual(compare, sourceMessages[i])) okCount += 1
        else {
          failCount += 1
          env.report.fail(job.entities.msg, normalized.id !== '' ? normalized.id : `${job.legacyId}#${i}`, 'd2-roundtrip', 'reconstructed message differs from source')
        }
      }
      if (reconstructed.length > sourceMessages.length) {
        failCount += reconstructed.length - sourceMessages.length
        env.report.fail(job.entities.msg, job.legacyId, 'd2-roundtrip', 'log produced extra messages', reconstructed.length - sourceMessages.length)
      }
      stMsg.roundtripOk += okCount
      stMsg.roundtripFail += failCount
      stMsg.dstCount += sourceMessages.length
    } catch (error) {
      env.report.fail(job.entities.conv, job.sessionId, 'session-write-failed', String((error as Error)?.message ?? error))
      env.report.fail(job.entities.msg, job.sessionId, 'session-write-failed', 'session log was not written', job.sourceMessages.length)
    }
    done += 1
    env.progress.tick('sessions', done, total, job.sessionId)
  }
  env.progress.tick('sessions', done, total, undefined, true)
}
