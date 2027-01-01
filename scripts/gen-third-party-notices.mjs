#!/usr/bin/env node
/**
 * gen-third-party-notices.mjs — generate THIRD_PARTY_NOTICES.txt from sidecar/vendor-manifest.json (00-FREEZE F16, 01 §2.6).
 *
 *   node scripts/gen-third-party-notices.mjs                 # sidecar/vendor-manifest.json → sidecar/THIRD_PARTY_NOTICES.txt
 *   node scripts/gen-third-party-notices.mjs --out <path>
 *
 * Inputs: sidecar/vendor-manifest.json + the vendored package directories (for LICENSE/NOTICE/COPYING texts).
 * Output sections:
 *   1. Header (my-chat 0.6.0 bundles portions of DeepSeek Harness 0.4.0-rc.2, MIT, link, build commit)
 *   2. Summary by SPDX license
 *   3. LGPL-3.0-or-later special section (@img/sharp-win32-x64 / libvips) with the full LGPL-3.0-or-later text
 *      (sidecar/licenses/LGPL-3.0-or-later.txt, taken from SPDX license-list data)
 *   4. Packages grouped by license (name@version)
 *   5. Unique license/notice texts, deduplicated by content, each listing the packages it applies to
 *
 * Output is deterministic (sorted, no timestamps). Not legal advice: it aggregates the license files
 * shipped inside the vendored packages; packages without their own license file reuse the text of
 * another package under the same SPDX id (MIT/Apache-2.0) and are listed as `borrowed`.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}
function normalizeText(text) {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trimEnd()
}
function isLicenseLike(name) {
  return /^(LICEN[CS]E|COPYING|NOTICE)/i.test(name)
}

/**
 * Per-package license texts: [{name, version, license, texts:[{file, text}]}] where texts includes
 * the package's own license-like root files plus those of nested packages under its node_modules.
 */
function collectComponents(vendorDir, manifestPackages) {
  const components = []
  for (const pkg of [...manifestPackages].sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = path.join(vendorDir, ...pkg.name.split('/'))
    const texts = []
    const readRoot = (root, ownerLabel) => {
      let entries
      try {
        entries = readdirSync(root, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isFile() && isLicenseLike(entry.name)) {
          texts.push({ file: ownerLabel === pkg.name ? entry.name : `${ownerLabel}/${entry.name}`, text: normalizeText(readFileSync(path.join(root, entry.name), 'utf8')) })
        }
      }
    }
    readRoot(dir, pkg.name)
    // nested copies under node_modules/** (flattened vendor keeps a few nested packages inside parents)
    const visitNested = (root, prefix) => {
      const nm = path.join(root, 'node_modules')
      if (!existsSync(nm) || !statSync(nm).isDirectory()) return
      for (const entry of readdirSync(nm, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory()) continue
        if (entry.name.startsWith('@')) {
          for (const scoped of readdirSync(path.join(nm, entry.name), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (!scoped.isDirectory()) continue
            const sub = path.join(nm, entry.name, scoped.name)
            if (existsSync(path.join(sub, 'package.json'))) {
              readRoot(sub, `${prefix}/node_modules/${entry.name}/${scoped.name}`)
              visitNested(sub, `${prefix}/node_modules/${entry.name}/${scoped.name}`)
            }
          }
        } else {
          const sub = path.join(nm, entry.name)
          if (existsSync(path.join(sub, 'package.json'))) {
            readRoot(sub, `${prefix}/node_modules/${entry.name}`)
            visitNested(sub, `${prefix}/node_modules/${entry.name}`)
          }
        }
      }
    }
    visitNested(dir, pkg.name)
    components.push({ ...pkg, texts })
  }
  return components
}

function isLgpl(license) {
  return /LGPL/i.test(String(license ?? ''))
}

/** Generate the notices text and write it to `outPath`. */
export function generateNotices({ manifestPath = path.join(ROOT, 'sidecar', 'vendor-manifest.json'), vendorDir = path.join(ROOT, 'sidecar', 'vendor'), outPath = path.join(ROOT, 'sidecar', 'THIRD_PARTY_NOTICES.txt'), lgplTextPath = path.join(ROOT, 'sidecar', 'licenses', 'LGPL-3.0-or-later.txt') } = {}) {
  if (!existsSync(manifestPath)) throw new Error(`missing vendor manifest: ${manifestPath} (run scripts/vendor-kernel.mjs first)`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const packages = manifest.packages ?? []
  const components = collectComponents(vendorDir, packages)

  // Deduplicated texts by content hash.
  const unique = new Map() // hash -> {text, kind, appliesTo:Set<string>, files:Set<string>}
  for (const component of components) {
    for (const { file, text } of component.texts) {
      if (text.length < 20) continue
      const hash = sha256(text)
      if (!unique.has(hash)) unique.set(hash, { text, kind: /NOTICE/i.test(path.basename(file)) ? 'notice' : 'license', appliesTo: new Set(), files: new Set() })
      unique.get(hash).appliesTo.add(`${component.name}@${component.version}`)
      unique.get(hash).files.add(file)
    }
  }

  // Packages without their own license text borrow the text of a package under the same SPDX id.
  const borrowed = []
  for (const component of components) {
    if (component.texts.some(t => t.text.length >= 20)) continue
    const donor = [...unique.values()].find(entry => {
      for (const label of entry.appliesTo) {
        const donorPkg = components.find(c => `${c.name}@${c.version}` === label)
        if (donorPkg !== undefined && donorPkg.license === component.license) return true
      }
      return false
    })
    if (donor !== undefined) {
      donor.appliesTo.add(`${component.name}@${component.version}`)
      borrowed.push(`${component.name}@${component.version} (${component.license}) → reuses text from same-SPDX package`)
    } else {
      borrowed.push(`${component.name}@${component.version} (${component.license}) — NO TEXT FOUND`)
    }
  }

  // Sort unique texts: notices after licenses; by first applicable package name.
  const sortedTexts = [...unique.entries()].map(([hash, entry]) => ({ hash, ...entry, appliesTo: [...entry.appliesTo].sort() }))
    .sort((a, b) => (a.kind === b.kind ? a.appliesTo[0].localeCompare(b.appliesTo[0]) : a.kind === 'license' ? -1 : 1))

  // License groups.
  const groups = new Map()
  for (const pkg of [...packages].sort((a, b) => a.name.localeCompare(b.name))) {
    const key = String(pkg.license ?? 'UNKNOWN')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(pkg)
  }

  const out = []
  const line = '='.repeat(80)
  out.push(line)
  out.push('THIRD-PARTY NOTICES — my-chat 0.6.0 kernel (DSH sidecar)')
  out.push('='.repeat(80))
  out.push('')
  out.push('my-chat 0.6.0 bundles portions of DeepSeek Harness 0.4.0-rc.2 (MIT, Copyright (c) 2026 DeepSeek)')
  out.push('  https://github.com/deepseek-ai/deepseek-harness')
  out.push(`  DSH runtime version: ${manifest.kernelRuntimeVersion ?? '0.4.0-rc.2'}   build commit: ${manifest.dshBuildCommit ?? 'unknown'}`)
  out.push('')
  out.push('The files under resources/kernel/app/node_modules/ are vendored, unmodified except for documentation/')
  out.push('source-map trimming, from that distribution. This file is generated by scripts/gen-third-party-notices.mjs')
  out.push('from sidecar/vendor-manifest.json and the LICENSE/NOTICE/COPYING files shipped inside each vendored package.')
  out.push(`Packages: ${packages.length} (${packages.filter(p => p.name.startsWith('@deepseek-ai/')).length} @deepseek-ai + ${packages.filter(p => !p.name.startsWith('@deepseek-ai/')).length} third-party).`)
  out.push('')
  out.push(line)
  out.push('1. SUMMARY BY LICENSE')
  out.push(line)
  out.push('')
  for (const key of [...groups.keys()].sort()) {
    out.push(`  ${String(groups.get(key).length).padStart(4)}  ${key}`)
  }
  out.push('')

  // ---- LGPL special section ------------------------------------------------
  const lgplPackages = packages.filter(p => isLgpl(p.license))
  out.push(line)
  out.push('2. LGPL-3.0-or-later COMPONENTS (special section)')
  out.push(line)
  out.push('')
  if (lgplPackages.length === 0) {
    out.push('  (no LGPL component is vendored in this build)')
    out.push('')
  } else {
    for (const pkg of lgplPackages) {
      out.push(`  ${pkg.name}@${pkg.version} — SPDX license: "${pkg.license}"`)
    }
    out.push('')
    out.push('  @img/sharp-win32-x64 is the prebuilt sharp/libvips image-processing native addon. It is distributed')
    out.push('  unmodified, as standalone files, at:')
    out.push('      resources/kernel/app/node_modules/@img/sharp-win32-x64/')
    out.push('  (lib/*.dll and lib/*.node). It links against libvips, which is licensed LGPL-3.0-or-later; the')
    out.push('  package as a whole is Apache-2.0 AND LGPL-3.0-or-later. In accordance with the LGPL:')
    out.push('    - you may replace those shared-library files with a compatible, separately built version;')
    out.push('    - the source of sharp is at https://github.com/lovell/sharp and of libvips at')
    out.push('      https://github.com/libvips/libvips;')
    out.push('    - the Apache-2.0 notice of @img/sharp-win32-x64 is included below with the other license texts;')
    out.push('    - the full GNU Lesser General Public License v3.0 (which incorporates GNU GPL v3.0) follows.')
    out.push('')
    if (existsSync(lgplTextPath)) {
      out.push('-'.repeat(80))
      out.push('GNU LESSER GENERAL PUBLIC LICENSE, Version 3, 29 June 2007 (LGPL-3.0-or-later)')
      out.push('-'.repeat(80))
      out.push('')
      out.push(normalizeText(readFileSync(lgplTextPath, 'utf8')))
      out.push('')
    } else {
      out.push(`  [LGPL-3.0-or-later full text missing: ${path.relative(ROOT, lgplTextPath)}]`)
      out.push('  See https://www.gnu.org/licenses/lgpl-3.0.txt and https://www.gnu.org/licenses/gpl-3.0.txt')
      out.push('')
    }
  }

  // ---- packages by license -------------------------------------------------
  out.push(line)
  out.push('3. PACKAGES BY LICENSE')
  out.push(line)
  out.push('')
  for (const key of [...groups.keys()].sort()) {
    out.push(`## ${key} (${groups.get(key).length})`)
    for (const pkg of groups.get(key)) out.push(`  ${pkg.name}@${pkg.version}`)
    out.push('')
  }

  // ---- license texts -------------------------------------------------------
  out.push(line)
  out.push('4. LICENSE AND NOTICE TEXTS (deduplicated by content)')
  out.push(line)
  out.push('')
  sortedTexts.forEach((entry, index) => {
    out.push(line)
    out.push(`TEXT ${String(index + 1).padStart(3, '0')} [${entry.kind}] — applies to ${entry.appliesTo.length} package(s):`)
    const preview = entry.appliesTo.slice(0, 12).join(', ') + (entry.appliesTo.length > 12 ? `, … (+${entry.appliesTo.length - 12} more)` : '')
    out.push(`  ${preview}`)
    out.push(line)
    out.push('')
    out.push(entry.text)
    out.push('')
  })

  const text = out.join('\n').replace(/\n+$/, '\n')
  writeFileSync(outPath, text)
  return {
    bytes: Buffer.byteLength(text),
    uniqueTexts: sortedTexts.length,
    missingText: borrowed.filter(b => b.includes('NO TEXT FOUND')).length,
    borrowed,
    lgplComponents: lgplPackages.map(p => `${p.name}@${p.version}`),
  }
}

/**
 * Appendix for the assembled THIRD_PARTY_NOTICES.txt: third-party npm packages that my-chat's own
 * sidecar plugins import at runtime (sidecar/package.json `dependencies` + their transitive deps,
 * copied by assemble-kernel.mjs into resources/kernel/app/node_modules/@mychat/node_modules/).
 * Returns a text section (empty when sidecar/node_modules is not installed).
 */
export function generateSidecarDepsNotices({ sidecarDir = path.join(ROOT, 'sidecar') } = {}) {
  const nm = path.join(sidecarDir, 'node_modules')
  const manifestPath = path.join(sidecarDir, 'package.json')
  if (!existsSync(nm) || !existsSync(manifestPath)) return ''
  const rootManifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const closure = new Map()
  const queue = []
  for (const dep of Object.keys(rootManifest.dependencies ?? {})) {
    if (!closure.has(dep)) {
      closure.set(dep, { via: 'sidecar/package.json', declaredAs: 'dependencies' })
      queue.push(dep)
    }
  }
  while (queue.length > 0) {
    const name = queue.shift()
    const p = path.join(nm, name, 'package.json')
    if (!existsSync(p)) continue
    const m = JSON.parse(readFileSync(p, 'utf8'))
    for (const field of ['dependencies', 'optionalDependencies']) {
      for (const dep of Object.keys(m[field] ?? {})) {
        if (closure.has(dep)) continue
        if (existsSync(path.join(nm, dep, 'package.json'))) {
          closure.set(dep, { via: name, declaredAs: field })
          queue.push(dep)
        }
      }
    }
  }
  const packages = []
  const unique = new Map()
  for (const name of [...closure.keys()].sort()) {
    const dir = path.join(nm, name)
    const m = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
    const texts = []
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile() && isLicenseLike(entry.name)) texts.push(normalizeText(readFileSync(path.join(dir, entry.name), 'utf8')))
    }
    packages.push({ name, version: m.version ?? '0.0.0', license: m.license ?? 'UNKNOWN', texts })
    for (const text of texts) {
      if (text.length < 20) continue
      const hash = sha256(text)
      if (!unique.has(hash)) unique.set(hash, { text, kind: 'license', appliesTo: new Set() })
      unique.get(hash).appliesTo.add(`${name}@${m.version ?? '0.0.0'}`)
    }
  }
  const out = []
  const line = '='.repeat(80)
  out.push(line)
  out.push('5. MY-CHAT SIDECAR RUNTIME DEPENDENCIES (third-party npm packages)')
  out.push(line)
  out.push('')
  out.push('my-chat kernel plugins (sidecar/plugins) import the following third-party packages at runtime.')
  out.push('They are installed from the npm registry (see sidecar/package-lock.json) and copied into')
  out.push('resources/kernel/app/node_modules/@mychat/node_modules/ by scripts/assemble-kernel.mjs.')
  out.push('')
  for (const pkg of packages) out.push(`  ${pkg.name}@${pkg.version} — ${pkg.license}`)
  out.push('')
  const sorted = [...unique.values()].sort((a, b) => [...a.appliesTo][0].localeCompare([...b.appliesTo][0]))
  sorted.forEach((entry, index) => {
    const applies = [...entry.appliesTo].sort()
    out.push(line)
    out.push(`SIDECAR TEXT ${String(index + 1).padStart(3, '0')} — applies to ${applies.length} package(s): ${applies.slice(0, 12).join(', ')}${applies.length > 12 ? ', …' : ''}`)
    out.push(line)
    out.push('')
    out.push(entry.text)
    out.push('')
  })
  return out.join('\n') + '\n'
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    const outIndex = process.argv.indexOf('--out')
    const outPath = outIndex >= 0 && process.argv[outIndex + 1] ? path.resolve(process.argv[outIndex + 1]) : undefined
    const summary = generateNotices(outPath === undefined ? {} : { outPath })
    console.log(`[notices] wrote ${outPath ?? path.join(ROOT, 'sidecar', 'THIRD_PARTY_NOTICES.txt')}: ${summary.bytes} bytes, ${summary.uniqueTexts} unique texts, LGPL components: ${summary.lgplComponents.join(', ') || 'none'}, missing text: ${summary.missingText}`)
    for (const note of summary.borrowed) console.log(`[notices]   ${note}`)
    if (summary.missingText > 0) process.exit(1)
  } catch (error) {
    console.error('[notices] failed:', error)
    process.exit(1)
  }
}
