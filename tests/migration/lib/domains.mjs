/**
 * tests/migration/lib/domains.mjs — read-only readers for the new storage under <v6>/dsh-home/data.
 *
 * On-disk layout (vendored @deepseek-ai/dsh-storage-json, root = STORAGE_ROOT = v6/dsh-home/data):
 *   single     : <root>/<domain>.json               { unit:{name,version}, global, tables:{table:{key:value}} }
 *   per-record : <root>/<domain>/<table>/<k(key)>.json  { version, record }   + <root>/<domain>/global.json
 * k(key) = keep [A-Za-z0-9-]; every other UTF-16 code unit (including '_') → "_" + 4 uppercase hex
 * (design/02-data-migration.md §4, 00-FREEZE §5.1).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

/** Per-record key escaping k() from design/02 §4. */
export function storageKey(raw) {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    const code = raw.charCodeAt(i)
    if (ch === '-' || (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) out += ch
    else out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

export function storageRoot(newRoot) {
  return path.join(newRoot, 'dsh-home', 'data')
}

export function singleDomainPath(newRoot, domain) {
  return path.join(storageRoot(newRoot), `${domain}.json`)
}

export function perRecordDomainDir(newRoot, domain) {
  return path.join(storageRoot(newRoot), domain)
}

/** Read a single-layout domain; returns null when the file does not exist. */
export function readSingle(newRoot, domain) {
  const p = singleDomainPath(newRoot, domain)
  if (!existsSync(p)) return null
  const doc = JSON.parse(readFileSync(p, 'utf8'))
  return { path: p, unit: doc.unit, global: doc.global, tables: doc.tables ?? {}, doc }
}

/** List the record keys present in `<domain>/<table>/` (escaped file names, `.json` stripped). */
export function listPerRecordKeys(newRoot, domain, table) {
  const dir = path.join(perRecordDomainDir(newRoot, domain), table)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => f.slice(0, -'.json'.length))
    .sort()
}

/** Read one per-record record by its RAW key (applies k()). Returns undefined when absent. */
export function readRecord(newRoot, domain, table, rawKey) {
  return readEscapedRecord(newRoot, domain, table, storageKey(rawKey))
}

/** Read one per-record record by its ESCAPED storage key. */
export function readEscapedRecord(newRoot, domain, table, escapedKey) {
  const p = path.join(perRecordDomainDir(newRoot, domain), table, `${escapedKey}.json`)
  if (!existsSync(p)) return undefined
  const doc = JSON.parse(readFileSync(p, 'utf8'))
  return doc && typeof doc === 'object' && 'record' in doc ? doc.record : doc
}

/** Read the global slot of a per-record domain (undefined when absent). */
export function readGlobal(newRoot, domain) {
  const p = path.join(perRecordDomainDir(newRoot, domain), 'global.json')
  if (!existsSync(p)) return undefined
  const doc = JSON.parse(readFileSync(p, 'utf8'))
  return doc && typeof doc === 'object' && 'record' in doc ? doc.record : doc
}

/** All records of a per-record table as [{key (escaped), record}]. */
export function readTable(newRoot, domain, table) {
  return listPerRecordKeys(newRoot, domain, table).map(key => ({ key, record: readEscapedRecord(newRoot, domain, table, key) }))
}

/** Snapshot of a single-layout domain table as a plain object. */
export function singleTable(newRoot, domain, table) {
  const d = readSingle(newRoot, domain)
  return d?.tables?.[table] ?? {}
}
