/**
 * @mychat/kernel-prefs — `prefs` Remote namespace (00-FREEZE R17, §5.1 #17/#15, §5.2 #6; owner W5-E).
 *
 * Owns the new-shell preference domain `mychat_shell` (single layout, table `shell`, key `default`) and
 * opens the migrated `mychat_prefs` snapshot read-only for the one-time legacy import (`importLegacy`,
 * R17) and the legacy compat layer. All rules live in ./core.ts.
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { markRemoteMethods } from './remote-marker'
import { createPrefsCore, PACKAGE, SHELL_RECORD_KEY } from './core'
import type { PrefsCore } from './core'

const globalV1 = z.object({ schemaVersion: z.literal(1) }).passthrough()
const initialV1 = { schemaVersion: 1 as const }

/** `mychat_shell` spec (new domain, 00-FREEZE §5.1 #17 / R17): strict new-shell record. */
export const shellDomainSpec = defineDomain({
  name: 'mychat_shell',
  version: 1,
  tables: {
    shell: domainTable(
      z
        .object({
          spaceLayout: z.record(z.string(), z.any()).nullable(),
          pinned: z.array(z.string()),
          recent: z.array(z.string()),
          keymap: z.record(z.string(), z.string()),
          layout: z.object({
            space: z.enum(['work', 'entertain']).nullable(),
            navPanel: z.string().nullable(),
            sidebarCollapsed: z.boolean(),
            chatConvlistCollapsed: z.boolean(),
            inspectorOpen: z.boolean(),
          }),
          appearance: z.object({
            theme: z.enum(['light', 'dark', 'system']),
            accent: z.enum(['blue', 'cyan', 'purple', 'orange', 'green']),
            accentHue: z.number().nullable(),
            fontSize: z.enum(['small', 'medium', 'large']),
            locale: z.enum(['zh', 'en']),
          }),
          codePrefs: z.record(z.string(), z.any()).nullable(),
          importedFromPrefsAt: z.string().nullable(),
          importedFromPrefs: z
            .object({ source: z.literal('mychat_prefs'), at: z.string(), keys: z.array(z.string()) })
            .nullable(),
          createdAt: z.string().nullable(),
          updatedAt: z.string().nullable(),
        })
        .strict(),
    ),
  },
  global: { schema: globalV1, initial: initialV1 },
})

/** `mychat_prefs` spec — identical to kernel-migrate's 02 §4.15 spec so the migrated snapshot opens as-is (read-only). */
export const legacyPrefsDomainSpec = defineDomain({
  name: 'mychat_prefs',
  version: 1,
  tables: {
    prefs: domainTable(z.object({ key: z.string(), value: z.string(), used: z.boolean() }).passthrough()),
  },
  global: { schema: globalV1, initial: initialV1 },
})


/** Re-throw a core validation error as a RemoteError so the gateway keeps its stable `code`. */
function asRemote<T>(promise: Promise<T>): Promise<T> {
  return Promise.resolve(promise).catch((error: any) => {
    if (error && error.isDSHRemoteError === true) throw error
    const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'prefs/internal'
    throw new RemoteError(code, String(error?.message ?? error), {})
  })
}

export class PrefsKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private core!: PrefsCore

  constructor(ctx: Context) {
    super(ctx, 'prefs')
  }

  async [Service.init]() {
    const ctx = this.ctx as any
    const shellDomain = await ctx.storageDomain.open(shellDomainSpec)
    let legacyDomain: any
    try {
      legacyDomain = await ctx.storageDomain.open(legacyPrefsDomainSpec)
    } catch (error) {
      await shellDomain.close()
      throw error
    }
    ctx.effect(() => async () => {
      await shellDomain.close()
      await legacyDomain.close()
    }, 'kernel-prefs.domainClose')
    const shellTable = shellDomain.table('shell')
    const parsedShell = {
      get: (key: string) => {
        const value = shellTable.get(key)
        return value === undefined ? undefined : shellDomainSpec.tables.shell.valueSchema.parse(value)
      },
      put: (key: string, value: any) => shellTable.put(key, shellDomainSpec.tables.shell.valueSchema.parse(value)),
      delete: (key: string) => shellTable.delete(key),
      entries: () => shellTable.entries(),
    }
    this.core = createPrefsCore({
      shell: parsedShell,
      prefs: legacyDomain.table('prefs'),
      global: shellDomain.global,
    })
  }

  /** Liveness probe (W3 S1 contract): `{pong, namespace, package}`. */
  ping() {
    return { pong: true, namespace: 'prefs', package: PACKAGE, recordKey: SHELL_RECORD_KEY }
  }

  getShell() {
    return this.core.getShell()
  }

  patchShell(patch: Record<string, unknown>) {
    return asRemote(this.core.patchShell(patch))
  }

  /** One-shot legacy import from `mychat_prefs` (R17); later calls return `{imported:false, alreadyImported:true}`. */
  importLegacy() {
    return this.core.importLegacy()
  }

  listLegacyPrefs() {
    return this.core.listLegacyPrefs()
  }

  getLegacyPref(key: string) {
    return asRemote(this.core.getLegacyPref(key))
  }

  getLegacyShell() {
    return this.core.getLegacyShell()
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'getShell', invocation: { kind: 'direct' } },
      { method: 'patchShell', invocation: { kind: 'direct' } },
      { method: 'importLegacy', invocation: { kind: 'direct' } },
      { method: 'listLegacyPrefs', invocation: { kind: 'direct' } },
      { method: 'getLegacyPref', invocation: { kind: 'direct' } },
      { method: 'getLegacyShell', invocation: { kind: 'direct' } },
    ])
  }
}

export default PrefsKernel
