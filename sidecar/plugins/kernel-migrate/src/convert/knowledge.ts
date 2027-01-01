/**
 * Converter: knowledge (sled knowledge_bases/files/chunks + `knowledge/<kb>/<file>` originals + LS `kb_meta` → mychat_knowledge + attachment-local originals via `saveFile`, 02 §4.5/§9.3).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { MigrateEnv } from './env'
import { isObjectJson, parseJsonSafe, putTyped, setGlobalIdempotent, treeLines } from './env'
import {
  normalizeSourceKnowledgeBase,
  normalizeSourceKnowledgeChunk,
  reconstructKnowledgeBase,
  reconstructKnowledgeChunk,
  reconstructKnowledgeFile,
} from '../inverse/domains'
import { decodeUtf8Strict } from './raw'
import {
  asString,
  byteArrayFrom,
  canonicalEqual,
  canonicalJson,
  k,
  recordKey,
  sha256Hex,
  toPosix,
} from '../util'

interface DiskFile {
  kbId: string
  filename: string
  abs: string
  bytes: Buffer
}

function walkKnowledgeDir(env: MigrateEnv): { dirs: string[]; files: DiskFile[] } {
  const root = path.join(env.paths.oldRoot, 'knowledge')
  const dirs: string[] = []
  const files: DiskFile[] = []
  if (!existsSync(root) || !statSync(root).isDirectory()) return { dirs, files }
  const walk = (abs: string, kbId: string, rel: string): void => {
    let names: string[]
    try {
      names = readdirSync(abs).sort()
    } catch {
      return
    }
    for (const name of names) {
      const child = path.join(abs, name)
      const childRel = rel === '' ? name : `${rel}/${name}`
      let info
      try {
        info = statSync(child)
      } catch {
        continue
      }
      if (info.isDirectory()) walk(child, kbId, childRel)
      else if (info.isFile()) {
        try {
          files.push({ kbId, filename: toPosix(childRel), abs: child, bytes: readFileSync(child) })
        } catch {
          /* unreadable file: skipped with warning by caller via missing doc check */
        }
      }
    }
  }
  for (const name of readdirSync(root).sort()) {
    const abs = path.join(root, name)
    let info
    try {
      info = statSync(abs)
    } catch {
      continue
    }
    if (!info.isDirectory()) continue
    dirs.push(name)
    walk(abs, name, '')
  }
  return { dirs, files }
}

export async function convertKnowledge(env: MigrateEnv): Promise<void> {
  const baseLines = treeLines(env, 'knowledge_bases')
  const fileLines = treeLines(env, 'knowledge_files')
  const chunkLines = treeLines(env, 'knowledge_chunks')
  const statBases = env.report.stat('knowledge_bases', 'sled:knowledge_bases')
  const statFiles = env.report.stat('knowledge_files', 'sled:knowledge_files')
  const statDisk = env.report.stat('knowledge_disk', 'disk:knowledge')
  const statChunks = env.report.stat('knowledge_chunks', 'sled:knowledge_chunks')

  // localStorage kb_meta: { [kbId]: { source_type?, verified?, source_url? } }
  const metaMap = new Map<string, Record<string, any>>()
  const kbMetaRaw = env.staging.lsMap.get('kb_meta')
  if (kbMetaRaw !== undefined) {
    const parsed = parseJsonSafe(kbMetaRaw)
    if (parsed.ok && parsed.value !== null && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      env.state.lsOutcome.set('kb_meta', true)
      for (const [kbId, meta] of Object.entries(parsed.value)) {
        if (meta !== null && typeof meta === 'object' && !Array.isArray(meta)) metaMap.set(kbId, meta as Record<string, any>)
      }
    } else {
      env.state.lsOutcome.set('kb_meta', false)
      env.report.warn('kb-meta-bad-json', 'kb_meta')
    }
  }

  const { dirs, files: diskFiles } = walkKnowledgeDir(env)
  const diskDirSet = new Set(dirs)

  // ── parse sled sources ────────────────────────────────────────────────────
  const bases = new Map<string, { raw: Record<string, any>; lineKey: string }>()
  for (const line of baseLines) {
    statBases.srcCount += 1
    const parsed = isObjectJson(line.value)
    if (!parsed.ok) {
      statBases.rawArchived += 1
      env.report.warn('corrupt-json', 'knowledge_bases/' + line.key)
      continue
    }
    const raw = parsed.value
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.replace(/^kb:/, '')
    if (bases.has(id)) {
      statBases.rawArchived += 1
      env.report.warn('kb-duplicate-id', id)
      continue
    }
    bases.set(id, { raw, lineKey: line.key })
  }
  const kbFileRecs: Array<{ raw: Record<string, any>; id: string; kbId: string; filename: string; lineKey: string }> = []
  const badFileLines: string[] = []
  const fileByPair = new Map<string, { raw: Record<string, any>; id: string; kbId: string; filename: string }>()
  let fileLineCount = 0
  for (const line of fileLines) {
    statFiles.srcCount += 1
    fileLineCount += 1
    const parsed = isObjectJson(line.value)
    if (!parsed.ok) {
      statFiles.rawArchived += 1
      env.report.warn('corrupt-json', 'knowledge_files/' + line.key)
      badFileLines.push(line.key)
      continue
    }
    const raw = parsed.value
    const kbId = asString(raw.kb_id)
    const filename = asString(raw.filename)
    const id = asString(raw.id)
    const rec = { raw, id, kbId, filename }
    kbFileRecs.push({ ...rec, lineKey: line.key })
    fileByPair.set(`${kbId}\u0000${filename}`, rec)
  }

  // ── bases (sled ∪ dir) ────────────────────────────────────────────────────
  const domain = await env.store.openDomain('mychat_knowledge')
  let attach = env.store.attachments
  try {
    const allBaseIds = [...bases.keys()]
    for (const dir of dirs) if (!bases.has(dir)) allBaseIds.push(dir)
    const baseTotal = allBaseIds.length
    let baseDone = 0
    for (const id of allBaseIds) {
      const sled = bases.get(id)
      let record: Record<string, unknown>
      if (sled !== undefined) {
        record = {
          id,
          name: asString(sled.raw.name, id),
          description: asString(sled.raw.description),
          createdAt: asString(sled.raw.created_at),
          ...(diskDirSet.has(id) ? { dirName: id } : {}),
          ...(metaMap.has(id) ? { meta: { ...metaMap.get(id) } } : {}),
          legacy: JSON.parse(JSON.stringify(sled.raw)),
        }
      } else {
        statBases.srcCount += 1
        record = { id, name: id, description: '', createdAt: '', dirName: id, source: 'dir-only' }
        env.report.warn('kb-dir-only', id)
      }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_knowledge', 'bases', key, record)
        statBases.dstCount += 1
        if (result === 'skipped') statBases.skipped += 1
        const stored = domain.table('bases').get(key)
        const ok =
          sled !== undefined
            ? canonicalEqual(reconstructKnowledgeBase(stored), normalizeSourceKnowledgeBase(sled.raw))
            : stored.id === id && stored.name === id && stored.description === '' && stored.createdAt === ''
        if (ok) statBases.roundtripOk += 1
        else {
          statBases.roundtripFail += 1
          env.report.fail('knowledge_bases', id, 'd2-roundtrip', 'reconstructed knowledge base differs from source')
        }
      } catch (error) {
        env.report.fail('knowledge_bases', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      baseDone += 1
      env.progress.tick('knowledge_bases', baseDone, baseTotal, id)
    }
    for (const metaKey of metaMap.keys()) {
      if (!allBaseIds.includes(metaKey)) env.report.warn('kb-meta-orphan', metaKey)
    }
    await setGlobalIdempotent(env, domain, 'mychat_knowledge', { schemaVersion: 1 })
    env.progress.tick('knowledge_bases', baseDone, baseTotal, undefined, true)

    // ── documents + attachments ─────────────────────────────────────────────
    const docPairs = new Set<string>()
    const docByPair = new Map<string, any>()
    const saveAttachment = async (data: Buffer, name: string): Promise<{ blobRef: any; existed: boolean }> => {
      const sha = sha256Hex(data)
      const objectPath = path.join(env.paths.dshHome, 'attachments', 'v1', 'file-objects', sha.slice(0, 2), sha)
      const existed = existsSync(objectPath)
      const ref = await attach.saveFile({ data: new Uint8Array(data), name })
      return { blobRef: { attachmentId: String(ref.attachmentId), name: String(ref.name), bytes: Number(ref.bytes) }, existed }
    }

    let docDone = 0
    const diskTotal = diskFiles.length
    for (const file of diskFiles) {
      statDisk.srcCount += 1
      const pair = `${file.kbId}\u0000${file.filename}`
      docPairs.add(pair)
      const sledRec = fileByPair.get(pair)
      const docId = `${file.kbId}__${k(file.filename)}`
      const diskText = decodeUtf8Strict(file.bytes) ?? file.bytes.toString('utf8')
      const contentSha256 = sha256Hex(file.bytes)
      let blobRef: any
      try {
        const saved = await saveAttachment(file.bytes, file.filename)
        blobRef = saved.blobRef
        if (saved.existed) statDisk.skipped += 1
      } catch (error) {
        statDisk.srcCount -= 1
        statDisk.rawArchived += 1
        env.report.fail('knowledge_disk', file.kbId + '/' + file.filename, 'attachment-save-failed', String((error as Error)?.message ?? error))
        docDone += 1
        env.progress.tick('knowledge_disk', docDone, diskTotal, file.filename)
        continue
      }
      const record: Record<string, unknown> = {
        id: docId,
        kbId: file.kbId,
        filename: file.filename,
        content: diskText,
        contentSha256,
        bytes: file.bytes.byteLength,
        source: sledRec !== undefined ? 'both' : 'disk',
        blobRef,
      }
      if (sledRec !== undefined) {
        record.legacyFileId = sledRec.id
        record.legacyContentSha256 = sha256Hex(Buffer.from(asString(sledRec.raw.content), 'utf8'))
        record.legacyContentMatch = diskText === asString(sledRec.raw.content)
        if (record.legacyContentMatch !== true) env.report.warn('kb-content-mismatch', `${file.kbId}/${file.filename}`)
      }
      const key = k(docId)
      try {
        const result = await putTyped(env, domain, 'mychat_knowledge', 'documents', key, record)
        statDisk.dstCount += 1
        if (result === 'skipped') statDisk.skipped += 1
        docByPair.set(pair, { record, skipped: result === 'skipped' })
        const stored = domain.table('documents').get(key)
        if (stored.contentSha256 === sha256Hex(file.bytes) && stored.content === diskText) statDisk.roundtripOk += 1
        else {
          statDisk.roundtripFail += 1
          env.report.fail('knowledge_disk', file.kbId + '/' + file.filename, 'd2-roundtrip', 'stored document differs from disk bytes')
        }
      } catch (error) {
        env.report.fail('knowledge_disk', file.kbId + '/' + file.filename, 'write-failed', String((error as Error)?.message ?? error))
      }
      docDone += 1
      env.progress.tick('knowledge_disk', docDone, diskTotal, file.filename)
    }
    env.progress.tick('knowledge_disk', docDone, diskTotal, undefined, true)

    // Sled knowledge_files: matched → round-trip against source; unmatched → sled-only documents.
    let kfDone = 0
    for (const rec of kbFileRecs) {
      const pair = `${rec.kbId}\u0000${rec.filename}`
      const diskEntry = docByPair.get(pair) as { record: any; skipped: boolean } | undefined
      const diskDoc = diskEntry === undefined ? undefined : diskEntry.record
      try {
        if (diskDoc !== undefined) {
          const stored = domain.table('documents').get(k(diskDoc.id))
          if (diskEntry !== undefined && diskEntry.skipped === true) statFiles.skipped += 1
          if (diskDoc.legacyContentMatch === true) {
            if (canonicalEqual(reconstructKnowledgeFile(stored), { id: rec.id, kb_id: rec.kbId, filename: rec.filename, content: asString(rec.raw.content) })) {
              statFiles.roundtripOk += 1
              statFiles.dstCount += 1
            } else {
              statFiles.roundtripFail += 1
              env.report.fail('knowledge_files', rec.id || rec.lineKey, 'd2-roundtrip', 'reconstructed knowledge file differs from source')
            }
          } else {
            // Mismatch: disk version is the document body, the sled version lives in the raw archive.
            if (stored.legacyContentSha256 === sha256Hex(Buffer.from(asString(rec.raw.content), 'utf8'))) {
              statFiles.roundtripOk += 1
              statFiles.dstCount += 1
            } else {
              statFiles.roundtripFail += 1
              env.report.fail('knowledge_files', rec.id || rec.lineKey, 'd2-roundtrip', 'sled copy hash differs from stored legacy hash')
            }
          }
          kfDone += 1
          env.progress.tick('knowledge_files', kfDone, fileLineCount, rec.id || rec.lineKey)
          continue
        }
        // sled-only document
        const content = asString(rec.raw.content)
        const data = Buffer.from(content, 'utf8')
        const saved = await saveAttachment(data, rec.filename !== '' ? rec.filename : 'file')
        if (saved.existed) statFiles.skipped += 1
        const docId = `${rec.kbId}__${k(rec.filename)}`
        const record: Record<string, unknown> = {
          id: docId,
          kbId: rec.kbId,
          filename: rec.filename,
          content,
          contentSha256: sha256Hex(data),
          bytes: data.byteLength,
          source: 'sled',
          blobRef: saved.blobRef,
          legacyFileId: rec.id,
          legacyContentSha256: sha256Hex(data),
          legacyContentMatch: true,
        }
        const key = k(docId)
        const result = await putTyped(env, domain, 'mychat_knowledge', 'documents', key, record)
        statFiles.dstCount += 1
        void result
        const stored = domain.table('documents').get(key)
        if (canonicalEqual(reconstructKnowledgeFile(stored), { id: rec.id, kb_id: rec.kbId, filename: rec.filename, content })) statFiles.roundtripOk += 1
        else {
          statFiles.roundtripFail += 1
          env.report.fail('knowledge_files', rec.id || rec.lineKey, 'd2-roundtrip', 'reconstructed sled-only document differs from source')
        }
      } catch (error) {
        env.report.fail('knowledge_files', rec.id || rec.lineKey, 'write-failed', String((error as Error)?.message ?? error))
      }
      kfDone += 1
      env.progress.tick('knowledge_files', kfDone, fileLineCount, rec.id || rec.lineKey)
    }
    env.progress.tick('knowledge_files', kfDone, fileLineCount, undefined, true)

    // ── chunks ──────────────────────────────────────────────────────────────
    const chunkTotal = chunkLines.length
    let chunkDone = 0
    for (const line of chunkLines) {
      statChunks.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statChunks.rawArchived += 1
        env.report.warn('corrupt-json', 'knowledge_chunks/' + line.key)
        chunkDone += 1
        env.progress.tick('knowledge_chunks', chunkDone, chunkTotal, line.key)
        continue
      }
      const raw = parsed.value
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key
      const bytes = byteArrayFrom(raw.embedding)
      let embedding: Record<string, unknown> | undefined
      if (bytes !== null) {
        embedding = {
          encoding: 'f32le-b64',
          dim: typeof raw.embedding_dim === 'number' ? raw.embedding_dim : 256,
          provider: typeof raw.embedding_provider === 'string' && raw.embedding_provider !== '' ? raw.embedding_provider : 'keyword',
          data: Buffer.from(bytes).toString('base64'),
        }
      }
      const record: Record<string, unknown> = {
        id,
        kbId: asString(raw.kb_id),
        fileId: asString(raw.file_id),
        chunkIndex: typeof raw.chunk_index === 'number' ? raw.chunk_index : 0,
        content: asString(raw.content),
        ...(embedding === undefined ? {} : { embedding }),
        metadataJson: asString(raw.metadata_json),
      }
      if (embedding === undefined || !docByPair.has(`${record.kbId}\u0000${record.fileId}`)) {
        if (embedding !== undefined) env.report.warn('kb-orphan-chunk', id.slice(0, 60))
      }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_knowledge', 'chunks', key, record)
        statChunks.dstCount += 1
        if (result === 'skipped') statChunks.skipped += 1
        const stored = domain.table('chunks').get(key)
        if (canonicalEqual(reconstructKnowledgeChunk(stored), normalizeSourceKnowledgeChunk(raw))) statChunks.roundtripOk += 1
        else {
          statChunks.roundtripFail += 1
          env.report.fail('knowledge_chunks', id, 'd2-roundtrip', 'reconstructed chunk differs from source')
        }
      } catch (error) {
        env.report.fail('knowledge_chunks', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      chunkDone += 1
      env.progress.tick('knowledge_chunks', chunkDone, chunkTotal, id)
    }
    env.progress.tick('knowledge_chunks', chunkDone, chunkTotal, undefined, true)
    void attach
    void docPairs
    void canonicalJson
    void recordKey
    void badFileLines
  } finally {
    await env.store.closeDomain(domain)
  }
}
