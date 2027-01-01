/**
 * Minimal DSH runtime for the migrate CLI (02 §7.4 / C2): a bare cordis Context mounting ONLY storage-json (<DSH_HOME>/data), storage-domain, session-persistence-jsonl (zstd, v4) and attachment-local. No LLM/network/telemetry.
 */
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as storageJson from '@deepseek-ai/dsh-storage-json'
import * as storageDomain from '@deepseek-ai/dsh-storage-domain'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { MIGRATION_DOMAINS } from './domains/specs'
import type { MigratePaths } from './paths'

export interface MigrateStore {
  ctx: any
  persistence: any
  attachments: any
  openDomain(name: keyof typeof MIGRATION_DOMAINS): Promise<any>
  closeDomain(domain: any): Promise<void>
  close(): Promise<void>
}

export async function openMigrateStore(paths: MigratePaths): Promise<MigrateStore> {
  const ctx = new Context()
  await ctx.plugin(Storage as any)
  await ctx.plugin(storageJson as any, { root: paths.dataRoot })
  await ctx.plugin(storageDomain as any, { backend: 'json' })
  await ctx.plugin(JsonlPersistence as any, { root: paths.sessionsRoot, compression: 'zstd' })
  await ctx.plugin(LocalAttachmentStore as any, { dshHome: paths.dshHome })
  const persistence = ctx.get('sessionPersistence')
  const attachments = ctx.get('attachments')
  if (persistence === undefined) throw new Error('migrate store: session persistence did not mount')
  if (attachments === undefined) throw new Error('migrate store: attachment store did not mount')
  return {
    ctx,
    persistence,
    attachments,
    async openDomain(name) {
      const spec = MIGRATION_DOMAINS[name]
      if (spec === undefined) throw new Error(`migrate store: unknown domain ${String(name)}`)
      return ctx.storageDomain.open(spec)
    },
    async closeDomain(domain) {
      if (domain !== undefined && domain !== null) await domain.close()
    },
    async close() {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best-effort teardown */
      }
    },
  }
}
