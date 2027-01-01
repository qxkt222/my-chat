/**
 * Converter: work conversations (sled `conversations`/`messages` + LS chat metadata) → mychat_chat
 * records + session jobs. LS (02 §3.5): fav/arc convs, chat_projects, conv_active_*, conv_kb, quick_replies, prompt_chains.
 * Accounting: every `messages` line is one source item — valid (dst after verified log), invalid (unparsable JSON / unknown role → rawArchived), or orphan.
 */
import type { MigrateEnv } from './env'
import { clone, isObjectJson, parseJsonSafe, putTyped, setGlobalIdempotent, treeLines } from './env'
import { normalizeWorkConversation, normalizeWorkMessageForCompare, prepareMessages, sessionIdFor } from '../session/model'
import { buildSessionEvents } from '../session/build'
import { canonicalEqual, canonicalJson, isPlainObject, k, sha256Hex } from '../util'

function parseStringArray(raw: string | undefined): string[] | null {
  if (raw === undefined) return []
  const parsed = parseJsonSafe(raw)
  if (parsed.ok && Array.isArray(parsed.value) && parsed.value.every((v: unknown) => typeof v === 'string')) return parsed.value as string[]
  return null
}

function messageConvId(line: { key: string; value: string }, parsed: { ok: boolean; value?: any }): string | null {
  if (parsed.ok && parsed.value !== null && typeof parsed.value === 'object' && typeof parsed.value.conv_id === 'string' && parsed.value.conv_id !== '') {
    return parsed.value.conv_id
  }
  if (line.key.startsWith('m:')) {
    const rest = line.key.slice(2)
    const sep = rest.lastIndexOf(':')
    if (sep > 0) return rest.slice(0, sep)
  }
  return null
}

export async function convertChat(env: MigrateEnv): Promise<void> {
  const statConvs = env.report.stat('conversations', 'sled:conversations')
  const statMsgs = env.report.stat('messages', 'sled:messages')
  const statLs = env.report.stat('chat_ls', 'localstorage:chat_*')

  // ── localStorage inputs ───────────────────────────────────────────────────
  const favRaw = env.staging.lsMap.get('fav_convs')
  const favList = parseStringArray(favRaw)
  if (favRaw !== undefined) env.state.lsOutcome.set('fav_convs', favList !== null)
  if (favRaw !== undefined && favList === null) env.report.warn('chat-ls-bad-json', 'fav_convs')
  const arcRaw = env.staging.lsMap.get('arc_convs')
  const arcList = parseStringArray(arcRaw)
  if (arcRaw !== undefined) env.state.lsOutcome.set('arc_convs', arcList !== null)
  if (arcRaw !== undefined && arcList === null) env.report.warn('chat-ls-bad-json', 'arc_convs')

  let projectsMap: Record<string, string> | null = {}
  const projectsRaw = env.staging.lsMap.get('chat_projects')
  if (projectsRaw !== undefined) {
    const parsed = parseJsonSafe(projectsRaw)
    if (parsed.ok && isPlainObject(parsed.value)) {
      projectsMap = {}
      for (const [convId, name] of Object.entries(parsed.value)) if (typeof name === 'string') projectsMap[convId] = name
      env.state.lsOutcome.set('chat_projects', true)
    } else {
      projectsMap = null
      env.state.lsOutcome.set('chat_projects', false)
      env.report.warn('chat-ls-bad-json', 'chat_projects')
    }
  }
  const activeWork = env.staging.lsMap.has('conv_active_work') ? (env.staging.lsMap.get('conv_active_work') as string) : null
  const activeChat = env.staging.lsMap.has('conv_active_chat') ? (env.staging.lsMap.get('conv_active_chat') as string) : null
  if (activeWork !== null) env.state.lsOutcome.set('conv_active_work', true)
  if (activeChat !== null) env.state.lsOutcome.set('conv_active_chat', true)

  const parseList = (lsKey: string): any[] | null => {
    const raw = env.staging.lsMap.get(lsKey)
    if (raw === undefined) return []
    const parsed = parseJsonSafe(raw)
    if (!parsed.ok || !Array.isArray(parsed.value)) {
      env.report.warn('chat-ls-bad-json', lsKey)
      return null
    }
    const list = parsed.value.filter((item: unknown) => isPlainObject(item) && typeof item.id === 'string' && item.id !== '')
    if (list.length !== parsed.value.length) env.report.warn('chat-ls-bad-entry', lsKey)
    env.state.lsOutcome.set(lsKey, list.length === parsed.value.length)
    return list
  }
  const quickRepliesRaw = env.staging.lsMap.get('quick_replies')
  const quickReplies = parseList('quick_replies')
  const promptChainsRaw = env.staging.lsMap.get('prompt_chains')
  const promptChains = parseList('prompt_chains')

  // ── sled trees ────────────────────────────────────────────────────────────
  const convLines = treeLines(env, 'conversations')
  const msgLines = treeLines(env, 'messages')
  const convIds = new Set<string>()
  for (const line of convLines) {
    const parsed = isObjectJson(line.value)
    if (parsed.ok) convIds.add(typeof parsed.value.id === 'string' && parsed.value.id !== '' ? parsed.value.id : line.key.replace(/^c:/, ''))
  }
  const messagesByConv = new Map<string, Array<{ parsed: boolean; raw?: any }>>()
  let orphanMessageCount = 0
  for (const line of msgLines) {
    const parsed = isObjectJson(line.value)
    if (!parsed.ok) env.report.warn('corrupt-json', 'messages/' + line.key)
    const convId = messageConvId(line, parsed)
    if (convId === null || !convIds.has(convId)) {
      statMsgs.srcCount += 1
      statMsgs.rawArchived += 1
      orphanMessageCount += 1
      continue
    }
    let bucket = messagesByConv.get(convId)
    if (bucket === undefined) {
      bucket = []
      messagesByConv.set(convId, bucket)
    }
    bucket.push(parsed.ok ? { parsed: true, raw: parsed.value, key: line.key } : { parsed: false, key: line.key })
  }
  if (orphanMessageCount > 0) env.report.warn('messages-orphan', `${orphanMessageCount} message(s) without a known conversation`)

  const domain = await env.store.openDomain('mychat_chat')
  try {
    const favSet = new Set(favList ?? [])
    const arcSet = new Set(arcList ?? [])
    let wroteAnything = false
    let done = 0
    const total = convLines.length

    for (const line of convLines) {
      statConvs.srcCount += 1
      const parsed = isObjectJson(line.value)
      if (!parsed.ok) {
        statConvs.rawArchived += 1
        env.report.warn('corrupt-json', 'conversations/' + line.key)
        done += 1
        env.progress.tick('conversations', done, total, line.key)
        continue
      }
      const raw = parsed.value
      const legacyId = typeof raw.id === 'string' && raw.id !== '' ? raw.id : line.key.replace(/^c:/, '')
      const sessionId = sessionIdFor('work', legacyId)
      const normalizedConv = normalizeWorkConversation(raw)
      const bucket = messagesByConv.get(legacyId) ?? []
      const parsedCount = bucket.filter(m => m.parsed).length
      const prepared = prepareMessages(
        'work',
        bucket.filter(m => m.parsed).map(m => m.raw),
        sessionId,
      )
      const invalidRaw = (bucket.length - parsedCount) + prepared.invalid.length
      const parsedEntries = bucket.filter(m => m.parsed)
      for (const inv of prepared.invalid) env.report.warn('messages-invalid', 'messages/' + (parsedEntries[inv.index]?.key ?? String(inv.index)))
      statMsgs.srcCount += bucket.length
      statMsgs.rawArchived += invalidRaw
      const project = projectsMap !== null && typeof projectsMap[legacyId] === 'string' && projectsMap[legacyId] !== '' ? projectsMap[legacyId]! : null
      const record: Record<string, any> = {
        id: sessionId,
        legacyId,
        kind: 'work',
        title: normalizedConv.title,
        workMode: normalizedConv.work_mode,
        modelName: normalizedConv.model_name,
        characterId: normalizedConv.character_id,
        personaId: normalizedConv.persona_id,
        ...(Array.isArray(normalizedConv.lorebookIds) ? { lorebookIds: normalizedConv.lorebookIds } : {}),
        summary: normalizedConv.summary,
        summaryMsgCount: normalizedConv.summary_msg_count,
        createdAt: normalizedConv.created_at,
        updatedAt: normalizedConv.updated_at,
        pinned: favSet.has(legacyId),
        archived: arcSet.has(legacyId),
        project,
        messageCount: prepared.messages.length,
        agentPreset: 'mychat-work',
        legacy: clone(raw),
      }
      const key = k(sessionId)
      try {
        const result = await putTyped(env, domain, 'mychat_chat', 'conversations', key, record)
        statConvs.dstCount += 1
        if (result === 'written') wroteAnything = true
        const bookmarks = new Set<string>()
        for (const msg of prepared.messages) {
          if (msg.bookmarked) {
            bookmarks.add(msg.id)
            await putTyped(env, domain, 'mychat_chat', 'bookmarks', k(msg.id), { sessionId, bookmarked: true })
          }
        }
        const built = buildSessionEvents({
          kind: 'work',
          legacyId,
          sessionId,
          cwd: env.paths.workspaceRoot,
          conversation: raw,
          messages: prepared.messages,
          resolveRoute: name => env.state.modelRoutes.get(name) ?? null,
          nowMs: env.nowMs,
        })
        const sourceMessages = prepared.messages.map(m => normalizeWorkMessageForCompare(m, legacyId))
        env.state.sessionJobs.push({
          kind: 'work',
          legacyId,
          sessionId,
          header: built.header,
          events: built.events,
          convRecord: record,
          bookmarks,
          sourceMessages,
          sourceConversation: normalizedConv,
          srcSha256: sha256Hex(canonicalJson({ conversation: normalizedConv, messages: sourceMessages })),
          entities: { conv: 'conversations', msg: 'messages' },
        })
      } catch (error) {
        env.report.fail('conversations', legacyId, 'write-failed', String((error as Error)?.message ?? error))
        env.report.fail('messages', legacyId, 'conversation-write-failed', 'conversation record was not written', prepared.messages.length)
      }
      done += 1
      env.progress.tick('conversations', done, total, legacyId)
    }

    // ── projects ──────────────────────────────────────────────────────────
    if (projectsMap !== null) {
      const names = [...new Set(Object.values(projectsMap).filter(name => name !== ''))]
      names.sort((a, b) => a.localeCompare(b, 'zh-CN'))
      // members = every convId the old localStorage map put in that project (source insertion order),
      // including ids that have no conversation record (orphans) so the projection round-trips exactly.
      const membersByProject = new Map<string, string[]>()
      for (const [convId, name] of Object.entries(projectsMap)) {
        if (name === '') continue
        const list = membersByProject.get(name)
        if (list === undefined) membersByProject.set(name, [convId])
        else list.push(convId)
      }
      for (let i = 0; i < names.length; i += 1) {
        await putTyped(env, domain, 'mychat_chat', 'projects', k(names[i]!), { name: names[i]!, order: i, members: membersByProject.get(names[i]!) ?? [] })
      }
    }
    // ── quick replies / prompt chains ─────────────────────────────────────
    if (quickReplies !== null) {
      for (const item of quickReplies) await putTyped(env, domain, 'mychat_chat', 'quick_replies', k(item.id), clone(item))
    }
    if (promptChains !== null) {
      for (const item of promptChains) await putTyped(env, domain, 'mychat_chat', 'prompt_chains', k(item.id), clone(item))
    }
    // ── conv_kb:<convId> ──────────────────────────────────────────────────
    for (const entry of env.staging.lsEntries) {
      if (!entry.key.startsWith('conv_kb:')) continue
      const convId = entry.key.slice('conv_kb:'.length)
      const parsed = parseJsonSafe(entry.value)
      if (!parsed.ok || !Array.isArray(parsed.value) || !parsed.value.every((v: unknown) => typeof v === 'string')) {
        env.report.warn('chat-ls-bad-json', entry.key.slice(0, 80))
        env.state.lsOutcome.set(entry.key, false)
        continue
      }
      const sessionId = sessionIdFor('work', convId)
      try {
        await putTyped(env, domain, 'mychat_chat', 'conv_kb', k(sessionId), { kbIds: parsed.value as string[] })
        env.state.lsOutcome.set(entry.key, true)
      } catch (error) {
        env.report.fail('chat_ls', entry.key, 'write-failed', String((error as Error)?.message ?? error))
      }
    }

    const global = {
      schemaVersion: 1 as const,
      active: { work: activeWork, chat: activeChat },
      pinnedOrder: favList ?? [],
      archivedOrder: arcList ?? [],
      updatedAt: null as string | null,
    }
    if ((await setGlobalIdempotent(env, domain, 'mychat_chat', global)) === 'written') wroteAnything = true

    // ── chat_ls round-trip accounting ─────────────────────────────────────
    const lsItems: Array<{ name: string; ok: boolean }> = []
    const pinnedReconstructed = [...domain.table('conversations').entries()].filter(([, r]: any) => r.pinned === true).map(([, r]: any) => r.legacyId as string)
    const archivedReconstructed = [...domain.table('conversations').entries()].filter(([, r]: any) => r.archived === true).map(([, r]: any) => r.legacyId as string)
    if (favRaw !== undefined) lsItems.push({ name: 'fav_convs', ok: favList !== null && canonicalEqual(pinnedReconstructed.slice().sort(), favList.slice().sort()) })
    if (arcRaw !== undefined) lsItems.push({ name: 'arc_convs', ok: arcList !== null && canonicalEqual(archivedReconstructed.slice().sort(), arcList.slice().sort()) })
    if (projectsRaw !== undefined) {
      const reconstructed: Record<string, string> = {}
      for (const [, proj] of domain.table('projects').entries() as any) {
        for (const member of Array.isArray(proj.members) ? proj.members : []) reconstructed[member] = proj.name
      }
      // conversations whose project is set but not listed in members (defensive; should not happen)
      for (const [, r] of domain.table('conversations').entries() as any) {
        if (r.project !== null && reconstructed[r.legacyId] === undefined) reconstructed[r.legacyId] = r.project
      }
      const expected = projectsMap === null ? null : Object.fromEntries(Object.entries(projectsMap).filter(([, v]) => v !== ''))
      lsItems.push({ name: 'chat_projects', ok: expected !== null && canonicalEqual(reconstructed, expected) })
    }
    if (activeWork !== null) lsItems.push({ name: 'conv_active_work', ok: domain.global.get().active.work === activeWork })
    if (activeChat !== null) lsItems.push({ name: 'conv_active_chat', ok: domain.global.get().active.chat === activeChat })
    if (quickRepliesRaw !== undefined) {
      const stored = [...domain.table('quick_replies').entries()].map(([, r]: any) => r)
      const expected = quickReplies === null ? null : quickReplies
      lsItems.push({ name: 'quick_replies', ok: expected !== null && canonicalEqual(stored, expected) })
    }
    if (promptChainsRaw !== undefined) {
      const stored = [...domain.table('prompt_chains').entries()].map(([, r]: any) => r)
      const expected = promptChains === null ? null : promptChains
      lsItems.push({ name: 'prompt_chains', ok: expected !== null && canonicalEqual(stored, expected) })
    }
    for (const entry of env.staging.lsEntries) {
      if (!entry.key.startsWith('conv_kb:')) continue
      const outcome = env.state.lsOutcome.get(entry.key) === true
      const convId = entry.key.slice('conv_kb:'.length)
      const stored = domain.table('conv_kb').get(k(sessionIdFor('work', convId)))
      const parsed = parseJsonSafe(entry.value)
      lsItems.push({ name: entry.key.slice(0, 80), ok: outcome && stored !== undefined && parsed.ok && canonicalEqual(stored.kbIds, parsed.value) })
    }
    for (const item of lsItems) {
      statLs.srcCount += 1
      if (item.ok) {
        statLs.dstCount += 1
        statLs.roundtripOk += 1
        if (!wroteAnything) statLs.skipped += 1
      } else {
        env.report.fail('chat_ls', item.name, 'ls-projection-mismatch', 'localStorage projection does not round-trip')
      }
    }
    env.progress.tick('conversations', done, total, undefined, true)
    env.progress.tick('messages', 0, statMsgs.srcCount, undefined, true)
  } finally {
    await env.store.closeDomain(domain)
  }
}
