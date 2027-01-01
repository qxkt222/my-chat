/** Converters: skills (sled `skills` → mychat_skills + SKILL.md projections) and memories (sled `memories` → mychat_memory). */
import path from 'node:path'
import type { MigrateEnv } from './env'
import { clone, isObjectJson, putTyped, setGlobalIdempotent, treeLines, writeFileIfChanged } from './env'
import {
  normalizeSourceMemory,
  normalizeSourceSkill,
  reconstructMemory,
  reconstructSkill,
} from '../inverse/domains'
import {
  asString,
  byteArrayFrom,
  canonicalEqual,
  encodeEmbedding,
  isPlainObject,
  k,
  sha1Hex,
  slugify,
} from '../util'

export function parseStringArrayOrRaw(text: unknown): { list: string[] | null; raw?: string } {
  const rawText = typeof text === 'string' ? text : ''
  try {
    const parsed = JSON.parse(rawText)
    if (Array.isArray(parsed) && parsed.every(v => typeof v === 'string')) return { list: parsed as string[] }
  } catch {
    /* not JSON */
  }
  return { list: null, raw: rawText }
}

function yamlJson(value: unknown): string {
  return JSON.stringify(value)
}

/** SKILL.md projection for `dsh-skill-filesystem` (02 §4.7): one-way, regenerated from the domain. */
export function renderSkillMarkdown(record: any): string {
  const lines: string[] = ['---', `name: ${record.slug}`, `description: ${yamlJson(record.description !== '' ? record.description : record.name !== '' ? record.name : record.slug)}`]
  if (typeof record.category === 'string' && record.category !== '') lines.push(`whenToUse: ${yamlJson(record.category)}`)
  lines.push('metadata:')
  lines.push(
    `  mychat: ${yamlJson({ legacyId: record.id, tags: record.tags ?? [], liteEnabled: record.liteEnabled === true, tools: record.tools ?? [], memoryTags: record.memoryTags ?? [] })}`,
  )
  lines.push('---', '', typeof record.systemPrompt === 'string' ? record.systemPrompt : '', '')
  return lines.join('\n')
}

export async function convertSkills(env: MigrateEnv): Promise<void> {
  const lines = treeLines(env, 'skills')
  const stat = env.report.stat('skills', 'sled:skills')
  const domain = await env.store.openDomain('mychat_skills')
  try {
    // Slug assignment first (name/id normalised; collisions get -<sha1(id)[:4]>).
    const parsedLines: Array<{ line: any; raw: Record<string, any> | null; id: string }> = []
    const slugById = new Map<string, string>()
    const taken = new Set<string>()
    for (const line of lines) {
      const id = line.key.startsWith('sk:') ? line.key.slice(3) : line.key
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        parsedLines.push({ line, raw: null, id })
        continue
      }
      const raw = parsed.value
      const realId = typeof raw.id === 'string' && raw.id !== '' ? raw.id : id
      parsedLines.push({ line, raw, id: realId })
      if (slugById.has(realId)) continue
      let slug = slugify(asString(raw.name) || realId, 'skill', 64)
      if (taken.has(slug)) slug = `${slug}-${sha1Hex(realId).slice(0, 4)}`
      let n = 2
      const base = slug
      while (taken.has(slug)) slug = `${base}-${n++}`
      taken.add(slug)
      slugById.set(realId, slug)
    }

    const total = lines.length
    let done = 0
    for (const item of parsedLines) {
      stat.srcCount += 1
      if (item.raw === null) {
        stat.rawArchived += 1
        env.report.warn('corrupt-json', 'skills/' + item.line.key)
        done += 1
        env.progress.tick('skills', done, total, item.line.key)
        continue
      }
      const raw = item.raw
      const id = item.id
      const slug = slugById.get(id) ?? slugify(id, 'skill', 64)
      const tags = parseStringArrayOrRaw(raw.tags_json)
      const tools = parseStringArrayOrRaw(raw.tools_json)
      const memoryTags = parseStringArrayOrRaw(raw.memory_tags)
      const record: Record<string, unknown> = {
        id,
        name: asString(raw.name),
        slug,
        description: asString(raw.description),
        systemPrompt: asString(raw.system_prompt),
        model: asString(raw.model),
        temperature: typeof raw.temperature === 'number' ? raw.temperature : null,
        category: asString(raw.category),
        tags: tags.list ?? [],
        ...(tags.list === null ? { tagsRaw: tags.raw ?? '' } : {}),
        tools: tools.list ?? [],
        ...(tools.list === null ? { toolsRaw: tools.raw ?? '' } : {}),
        memoryTags: memoryTags.list ?? [],
        ...(memoryTags.list === null ? { memoryTagsRaw: memoryTags.raw ?? '' } : {}),
        liteEnabled: raw.lite_enabled === true,
        createdAt: asString(raw.created_at),
        updatedAt: asString(raw.updated_at),
        dshSkillFile: `skills/${slug}/SKILL.md`,
        legacy: clone(raw),
      }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_skills', 'skills', key, record)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        const stored = domain.table('skills').get(key)
        if (canonicalEqual(reconstructSkill(stored), normalizeSourceSkill(raw))) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('skills', id, 'd2-roundtrip', 'reconstructed skill differs from source')
        }
        try {
          writeFileIfChanged(path.join(env.paths.skillsRoot, slug, 'SKILL.md'), renderSkillMarkdown(stored))
        } catch (error) {
          env.report.fail('skills', id, 'skill-projection-failed', String((error as Error)?.message ?? error))
        }
      } catch (error) {
        env.report.fail('skills', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('skills', done, total, id)
    }
    await setGlobalIdempotent(env, domain, 'mychat_skills', { schemaVersion: 1 })
    env.progress.tick('skills', done, total, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
}

export async function convertMemories(env: MigrateEnv): Promise<void> {
  const lines = treeLines(env, 'memories')
  const stat = env.report.stat('memories', 'sled:memories')
  const domain = await env.store.openDomain('mychat_memory')
  try {
    const total = lines.length
    let done = 0
    for (const line of lines) {
      stat.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        stat.rawArchived += 1
        env.report.warn('corrupt-json', 'memories/' + line.key)
        done += 1
        env.progress.tick('memories', done, total, line.key)
        continue
      }
      const raw = parsed.value
      const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.startsWith('mem:') ? line.key.slice(4) : line.key
      const tags = parseStringArrayOrRaw(raw.tags_json)
      const bytes = byteArrayFrom(raw.embedding)
      const record: Record<string, unknown> = {
        id,
        content: asString(raw.content),
        tags: tags.list ?? [],
        ...(tags.list === null ? { tagsRaw: tags.raw ?? '' } : {}),
        enabled: raw.enabled === true,
        createdAt: asString(raw.created_at),
        updatedAt: asString(raw.updated_at),
        weight: typeof raw.weight === 'number' && Number.isFinite(raw.weight) ? raw.weight : 0,
        ...(bytes === null ? {} : { embedding: encodeEmbedding(bytes, 'keyword') }),
      }
      const key = k(id)
      try {
        const result = await putTyped(env, domain, 'mychat_memory', 'memories', key, record)
        stat.dstCount += 1
        if (result === 'skipped') stat.skipped += 1
        const stored = domain.table('memories').get(key)
        if (canonicalEqual(reconstructMemory(stored), normalizeSourceMemory(raw))) stat.roundtripOk += 1
        else {
          stat.roundtripFail += 1
          env.report.fail('memories', id, 'd2-roundtrip', 'reconstructed memory differs from source')
        }
      } catch (error) {
        env.report.fail('memories', id, 'write-failed', String((error as Error)?.message ?? error))
      }
      done += 1
      env.progress.tick('memories', done, total, id)
    }
    await setGlobalIdempotent(env, domain, 'mychat_memory', { schemaVersion: 1 })
    env.progress.tick('memories', done, total, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
}

void isPlainObject
