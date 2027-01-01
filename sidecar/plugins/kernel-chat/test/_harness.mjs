/**
 * Package-test harness for the W5-D kernel plugins (`@mychat/kernel-mcp`, `@mychat/kernel-chat`,
 * `@mychat/kernel-characters`).
 *
 * The built `lib/*.js` files keep `zod` external and resolve it (and DSH packages) from the assembled
 * kernel's `app/node_modules` (src-tauri/resources/kernel, git-ignored, produced by
 * `node scripts/assemble-kernel.mjs`). Integration tests therefore stage a throw-away directory whose
 * `node_modules` links the assembled packages (junctions on Windows) and holds a copy of the tested
 * package's `lib`. When the kernel is not assembled those tests skip with an explicit reason; pure
 * tests import `lib/pure.js` directly and never need the assembled tree.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
export const PLUGINS_DIR = path.join(REPO_ROOT, 'sidecar', 'plugins')
export const KERNEL_APP_NM = path.join(REPO_ROOT, 'src-tauri', 'resources', 'kernel', 'app', 'node_modules')

export function dshModulesAvailable() {
  return (
    existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'cordis')) &&
    existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'dsh-storage-domain')) &&
    existsSync(path.join(KERNEL_APP_NM, '@deepseek-ai', 'dsh-tools')) &&
    existsSync(path.join(KERNEL_APP_NM, 'zod'))
  )
}

export const SKIP_REASON = dshModulesAvailable() ? false : 'assembled kernel missing (run `node scripts/assemble-kernel.mjs`)'

/**
 * Other W5 owners re-run `scripts/assemble-kernel.mjs` in the same worktree, which wipes and rewrites
 * `resources/kernel` for a few seconds. Wait until the assembled tree is present and has stopped
 * changing (size sample stable for ~600 ms), bounded by `timeoutMs`.
 */
export async function waitForKernel(timeoutMs = 90_000) {
  const marker = path.join(KERNEL_APP_NM, '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
  const deadline = Date.now() + timeoutMs
  let last = ''
  let stableSince = 0
  for (;;) {
    let sample = ''
    try {
      if (dshModulesAvailable() && existsSync(marker)) {
        const st = statSync(marker)
        sample = `${statSync(KERNEL_APP_NM).mtimeMs}:${st.size}`
      }
    } catch {
      sample = ''
    }
    if (sample !== '') {
      if (sample === last) {
        if (Date.now() - stableSince >= 600) return true
      } else {
        last = sample
        stableSince = Date.now()
      }
    } else {
      last = ''
    }
    if (Date.now() > deadline) return false
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}

/** Stage a throw-away app node_modules with the given @mychat packages (by directory name) copied from lib/. */
export function makeHarness(packages) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mychat-w5d-'))
  const nm = path.join(dir, 'node_modules')
  mkdirSync(path.join(nm, '@mychat'), { recursive: true })
  for (const name of readdirSync(KERNEL_APP_NM)) {
    if (name === '@mychat') continue
    try {
      symlinkSync(path.join(KERNEL_APP_NM, name), path.join(nm, name), 'junction')
    } catch {
      /* already linked */
    }
  }
  for (const pkg of packages) {
    const srcDir = path.join(PLUGINS_DIR, pkg)
    const dstDir = path.join(nm, '@mychat', pkg)
    mkdirSync(path.join(dstDir, 'lib'), { recursive: true })
    copyFileSync(path.join(srcDir, 'package.json'), path.join(dstDir, 'package.json'))
    for (const file of readdirSync(path.join(srcDir, 'lib'))) copyFileSync(path.join(srcDir, 'lib', file), path.join(dstDir, 'lib', file))
  }
  return {
    dir,
    nm,
    url: rel => pathToFileURL(path.join(nm, ...rel.split('/'))).href,
    /**
     * Import one module from the staged tree. Another W5 owner may be running `assemble-kernel.mjs`
     * concurrently (it wipes and rewrites `resources/kernel`), so a transient ERR_MODULE_NOT_FOUND
     * through our junction links is retried until the reassembly settles.
     */
    async load(rel) {
      const url = pathToFileURL(path.join(nm, ...rel.split('/'))).href
      let lastError
      for (let attempt = 0; attempt < 45; attempt += 1) {
        if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 1000))
        try {
          return await import(url)
        } catch (error) {
          if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
          lastError = error
          if (attempt > 0) await waitForKernel(60_000)
        }
      }
      throw lastError
    },
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        /* best effort on Windows locks */
      }
    },
  }
}

/** Load the DSH runtime pieces used by the W5-D integration tests (from the staged node_modules). */
export async function loadDsh(harness) {
  const cordis = await harness.load('@deepseek-ai/cordis/lib/index.js')
  const storage = await harness.load('@deepseek-ai/dsh-storage/lib/index.js')
  const storageJson = await harness.load('@deepseek-ai/dsh-storage-json/lib/index.js')
  const storageDomain = await harness.load('@deepseek-ai/dsh-storage-domain/lib/index.js')
  const tools = await harness.load('@deepseek-ai/dsh-tools/lib/index.js')
  const nativeRegistry = await harness.load('@deepseek-ai/dsh-tool-registry-native/lib/index.js')
  const scope = await harness.load('@deepseek-ai/dsh-scope/lib/index.js')
  return {
    Context: cordis.Context,
    Storage: storage.default ?? storage.Storage,
    storageJson,
    storageDomain,
    Tools: tools.default ?? tools.ToolsService ?? tools.ToolRuntime,
    defineTool: tools.defineTool,
    nativeRegistry,
    createScope: scope.createScope,
  }
}

/**
 * Mount storage + domains into a fresh cordis Context.
 * @returns {{ctx:any, dataRoot:string, close:()=>Promise<void>}}
 */
export async function mountStorage(dsh, dataRoot) {
  const ctx = new dsh.Context()
  await ctx.plugin(dsh.Storage)
  await ctx.plugin(dsh.storageJson, { root: dataRoot })
  await ctx.plugin(dsh.storageDomain, { backend: 'json' })
  return {
    ctx,
    dataRoot,
    async close() {
      try {
        await ctx.fiber?.dispose?.()
      } catch {
        /* best effort */
      }
    },
  }
}

/** Mount the real dsh-tools registry + native root into a Context (needs a stub systemPrompt service). */
export async function mountTools(dsh, ctx) {
  ctx.provide('systemPrompt', {
    tools() {},
    section() {
      return () => {}
    },
    getSectionOrder() {
      return 0
    },
  })
  await ctx.plugin(dsh.Tools)
  await ctx.plugin(dsh.nativeRegistry)
  return ctx.get('tools')
}

/** Fake host pipe (`ctx.provide('mychatHost', pipe)`): records notify() calls; request() fails unless handled. */
export function fakeHostPipe(onRequest) {
  const pipe = {
    closed: false,
    notifies: [],
    requests: [],
    notify(name, payload) {
      pipe.notifies.push({ name, payload })
    },
    async request(method, params) {
      pipe.requests.push({ method, params })
      if (onRequest) return onRequest(method, params)
      const error = new Error(`no fake handler for ${method}`)
      error.code = 'host/forbidden'
      throw error
    },
    onClose() {
      return () => {}
    },
  }
  return pipe
}

/** Simple stub tool for the dsh-tools pipeline tests. */
export function makeEchoTool(dsh, name, log) {
  return dsh.defineTool({
    name,
    description: `test tool ${name}`,
    parameters: { text: { type: 'string' } },
    output: { schema: { type: 'string' }, render: (_args, value) => value },
    async execute(args) {
      log?.push({ name, args })
      return `${name}:${args.text ?? ''}`
    },
  })
}
