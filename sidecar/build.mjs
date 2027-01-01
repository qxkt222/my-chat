#!/usr/bin/env node
/**
 * Build my-chat kernel plugins (sidecar/plugins/<name>/src/*.ts → lib/*.js, ESM).
 *
 *   node sidecar/build.mjs                 build every plugin under sidecar/plugins
 *   node sidecar/build.mjs kernel-chat …   build only the named plugin directories
 *
 * Rules (00-FREEZE §2.1 / §11):
 *  - esbuild bundles each entry, format ESM, platform node, target esnext;
 *  - every bare import (`@deepseek-ai/*`, `@mychat/*`, third-party, `node:*`) stays EXTERNAL and is
 *    resolved at runtime from the assembled `resources/kernel/app/node_modules` (DSH deps) or from
 *    `sidecar/node_modules` (my-chat's own runtime deps: fast-xml-parser, linkedom, …);
 *  - sources are plain TypeScript without TC39 decorators (esbuild does not transform them); the
 *    kernel stubs write DSH's Remote method descriptor directly (see kernel-*\/src/remote-marker.ts);
 *  - packages without `src/` (e.g. dsh-kernel-bundle, which only ships cordis.patch.yml) are skipped;
 *  - a package may declare extra entries in its package.json:
 *        "mychat": { "build": { "entries": ["src/cli.ts"] } }
 *    besides the default `src/index.ts` → `lib/index.js`.
 *
 * `lib/**` is a build artifact (not hand-edited; assemble-kernel.mjs copies it into the kernel).
 */
import { build } from 'esbuild'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SIDECAR_DIR = path.dirname(fileURLToPath(import.meta.url))
const PLUGINS_DIR = path.join(SIDECAR_DIR, 'plugins')
export const DEFAULT_PLUGINS_DIR = PLUGINS_DIR

function log(message) {
  console.log(`[build:sidecar] ${message}`)
}

/** Discover build targets: [{dir, name, entries:[{entry,name}]}]. */
export function discoverPlugins(pluginsDir = PLUGINS_DIR) {
  const targets = []
  for (const dirName of readdirSync(pluginsDir).sort()) {
    const dir = path.join(pluginsDir, dirName)
    const manifestPath = path.join(dir, 'package.json')
    if (!existsSync(manifestPath) || !statSync(dir).isDirectory()) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const extra = manifest?.mychat?.build?.entries
    const entries = []
    if (existsSync(path.join(dir, 'src', 'index.ts'))) entries.push({ entry: path.join(dir, 'src', 'index.ts'), name: 'index' })
    if (Array.isArray(extra)) {
      for (const rel of extra) {
        if (typeof rel !== 'string' || !rel.endsWith('.ts')) throw new Error(`${manifestPath}: mychat.build.entries must list .ts files, got ${JSON.stringify(rel)}`)
        const abs = path.join(dir, rel)
        if (!existsSync(abs)) throw new Error(`${manifestPath}: missing entry source ${rel}`)
        entries.push({ entry: abs, name: path.basename(rel, '.ts') })
      }
    }
    if (entries.length === 0) continue
    targets.push({ dir, name: manifest.name ?? dirName, entries })
  }
  return targets
}

/** Build every plugin (or only `only` directory names). Returns [{name, outputs}]. */
export async function buildAll({ pluginsDir = PLUGINS_DIR, only = [] } = {}) {
  const filter = new Set(only)
  const targets = discoverPlugins(pluginsDir).filter(target => filter.size === 0 || filter.has(path.basename(target.dir)))
  if (filter.size > 0 && targets.length !== filter.size) {
    const found = new Set(targets.map(t => path.basename(t.dir)))
    throw new Error(`unknown plugin(s): ${[...filter].filter(n => !found.has(n)).join(', ')}`)
  }
  const results = []
  for (const target of targets) {
    const libDir = path.join(target.dir, 'lib')
    rmSync(libDir, { recursive: true, force: true })
    mkdirSync(libDir, { recursive: true })
    const outputs = []
    for (const { entry, name } of target.entries) {
      const outfile = path.join(libDir, `${name}.js`)
      await build({
        entryPoints: [entry],
        outfile,
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'esnext',
        packages: 'external',
        absWorkingDir: SIDECAR_DIR,
        logLevel: 'silent',
        charset: 'utf8',
        legalComments: 'none',
        banner: { js: `// @mychat kernel plugin build output (sidecar/build.mjs, esbuild). Do not edit: edit src/${path.basename(entry)}.` },
      })
      outputs.push(outfile)
    }
    results.push({ name: target.name, dir: target.dir, outputs })
  }
  return results
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const args = process.argv.slice(2).filter(a => !a.startsWith('-'))
  const t0 = Date.now()
  const results = await buildAll({ only: args })
  for (const result of results) {
    for (const output of result.outputs) {
      log(`${result.name} → ${path.relative(SIDECAR_DIR, output)} (${(statSync(output).size / 1024).toFixed(1)} KB)`)
    }
  }
  log(`${results.length} plugin(s) built in ${Date.now() - t0} ms`)
}
