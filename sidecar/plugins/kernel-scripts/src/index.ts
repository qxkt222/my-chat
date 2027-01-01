/**
 * @mychat/kernel-scripts — `scripts` Remote namespace (00-FREEZE §5.2 #15; FC-08 / FR-SCRIPT-1; owner W6-A).
 *
 * Service `scripts` (cordis TypertRemoteService). Wire surface (`POST /api/scripts/<method>`):
 *   ping() · list() · get(id) · save(input) · delete(id) · setEnabled(id, enabled)
 *   setPermissions(id, permissions) · run(id, hook, input, options) · invoke(name, args, sessionId)
 *   cancelRun(runId) · logs(id, options) · clearLogs(id) · storageList(id) · storageGet(id, key)
 *   listHooks() · templates()
 *
 * In-process helpers on `ctx.get('scripts')`: `runWorkflowStep(scriptId, input, vars)` (called by
 * kernel-workflows `script.run`), `beforeSend(input)`, `afterResponse(input)`, `fireEvent(name, payload)`,
 * `invokeCommand(name, args, sessionId)`, `runScript(...)`.
 *
 * Kernel hooks (registered in [Service.init]):
 *   - `agent/pre-step` (prepend): runs `chat.beforeSend` scripts; `text` replaces the user prompt,
 *     `addContext` is appended as one snapshot user message (≤ 8 KB) — the prompt is never broken;
 *   - `session/event` `assistant/message`: runs `chat.afterResponse` scripts and emits
 *     `mychat/script-after-response {sessionId, messageId, displayText, scriptId}`;
 *   - `mychat/app-event` + the 7 frozen dot-name events: runs `event` scripts (deduped).
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { markRemoteMethods } from './remote-marker'
import { scriptsDomainSpec } from './spec'
import { ScriptsEngine } from './engine'
import type { ScriptsEngineConfig } from './engine'
import { APP_EVENT, HOOKS, LIMITS, PACKAGE, byteLength, errorMessage, isScriptsError, scriptsError, truncateUtf8 } from './core'

const FROZEN_EVENTS = ['task.completed', 'task.created', 'note.saved', 'rss.items.fetched', 'session.finished', 'companion.mood_logged', 'app.start']

const SCRIPT_TEMPLATES = [
  {
    id: 'template-before-send',
    name: '发送前注入提示',
    description: '在用户消息发出前追加一段上下文（≤ 8KB），不修改原消息。',
    hooks: ['chat.beforeSend'],
    permissions: [],
    timeoutMs: 2000,
    source: [
      'export default {',
      '  async "chat.beforeSend"(ctx, { text }) {',
      '    ctx.log("len", text.length);',
      '    return { addContext: "（提示：回答保持简洁）" };',
      '  },',
      '};',
      '',
    ].join('\n'),
  },
  {
    id: 'template-command-llm',
    name: '/命令 调用 LLM 写回输入框',
    description: '/命令 的参数交给辅助模型处理，结果写回输入框（需要 llm 与 ui 权限）。',
    hooks: ['command'],
    command: 'ask',
    permissions: ['llm', 'ui'],
    timeoutMs: 10000,
    source: [
      'export default {',
      '  async command(ctx) {',
      '    const r = await ctx.llm.complete({ messages: [{ role: "user", content: ctx.args }] });',
      '    ctx.ui.setInput(r.text);',
      '  },',
      '};',
      '',
    ].join('\n'),
  },
  {
    id: 'template-after-response',
    name: '回复后处理（展示层）',
    description: '助手消息完成后生成展示文本（不改写会话日志）。',
    hooks: ['chat.afterResponse'],
    permissions: [],
    timeoutMs: 2000,
    source: [
      'export default {',
      '  async "chat.afterResponse"(ctx, { text }) {',
      '    return { displayText: text.trim() };',
      '  },',
      '};',
      '',
    ].join('\n'),
  },
  {
    id: 'template-workflow-step',
    name: '工作流自定义步骤',
    description: '工作流 script.run 步骤的自定义逻辑，返回 { output }（≤ 64KB）。',
    hooks: ['workflow.step'],
    permissions: [],
    timeoutMs: 2000,
    source: [
      'export default {',
      '  async "workflow.step"(ctx, { input }) {',
      '    return { output: "processed: " + String(input).toUpperCase() };',
      '  },',
      '};',
      '',
    ].join('\n'),
  },
]

function isRemoteFailure(error: unknown): error is RemoteError {
  const candidate = error as any
  return candidate !== null && typeof candidate === 'object' && candidate.isDSHRemoteError === true && typeof candidate.code === 'string'
}

function mapError(fallbackCode: string, error: unknown): RemoteError {
  if (isRemoteFailure(error)) return error
  if (isScriptsError(error)) return new RemoteError(error.code, error.message, error.details as any)
  return new RemoteError(fallbackCode, errorMessage(error), {} as any)
}

interface ResolvedPrompt {
  index: number
  text: string
  sessionId: string
}

/** Find the last human-authored user message in a pre-step decision and its text. */
function findUserPrompt(messages: any[]): ResolvedPrompt | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const m = messages[index]
    if (!m || typeof m !== 'object' || m.role !== 'user') continue
    const kind = m.source?.kind
    if (kind !== undefined && kind !== 'user') continue
    const text = messageText(m)
    if (text.trim() === '') continue
    return { index, text, sessionId: '' }
  }
  return null
}

function messageText(message: any): string {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('')
}

/** Replace the text blocks of a user message with `text`, preserving non-text blocks (attachments). */
function withReplacedText(message: any, text: string): any {
  const content = Array.isArray(message.content) ? message.content : []
  const nonText = content.filter((block: any) => !(block && typeof block === 'object' && block.type === 'text'))
  return { ...message, content: [{ type: 'text', text }, ...nonText] }
}

export class ScriptsKernel extends TypertRemoteService {
  static inject: string[] = ['storageDomain']
  private domainPromise: Promise<any> | null = null
  private engine!: ScriptsEngine

  constructor(ctx: Context, config: any = {}) {
    super(ctx, 'scripts')
    const own: any = (this as any).ctx ?? ctx
    this.engine = new ScriptsEngine(own, normalizeEngineConfig(config))
  }

  private openDomain(): Promise<any> {
    if (this.domainPromise !== null) return this.domainPromise
    const ctx: any = (this as any).ctx
    const pending = (async () => {
      const facility = ctx.storageDomain
      if (!facility || typeof facility.open !== 'function') throw scriptsError('scripts/store-unavailable', 'mychat_scripts storage is unavailable')
      const existing = typeof facility.get === 'function' ? facility.get('mychat_scripts') : undefined
      if (existing) return existing
      return facility.open(scriptsDomainSpec)
    })()
    this.domainPromise = pending
    pending.catch(() => {
      if (this.domainPromise === pending) this.domainPromise = null
    })
    return pending
  }

  async [Service.init]() {
    const ctx: any = (this as any).ctx
    try {
      const domain = await this.openDomain()
      try {
        ctx.effect(
          () => async () => {
            try {
              await domain.close()
            } catch {
              /* best effort */
            }
          },
          'kernel-scripts.domainClose',
        )
      } catch {
        /* effect registration is best-effort outside a live fiber */
      }
    } catch (error) {
      ctx.logger?.warn?.(`kernel-scripts: mychat_scripts domain did not open at boot: ${errorMessage(error)}`)
    }
    this.engine.attach(() => this.openDomain())
    if (typeof ctx.on === 'function') {
      ctx.on('agent/pre-step', (payload: any, next: any) => this.onPreStep(payload, next), { prepend: true })
      ctx.on('session/event', (session: any, event: any) => this.onSessionEvent(session, event))
      ctx.on(APP_EVENT, (ev: any) => this.engine.onAppEvent(ev))
      for (const name of FROZEN_EVENTS) {
        ctx.on(name, (payload: any) => this.engine.onDotEvent(name, payload))
      }
    }
    try {
      ctx.effect(() => () => {
        this.engine.dispose()
      }, 'kernel-scripts.engineDispose')
    } catch {
      /* best effort */
    }
  }

  /** `chat.beforeSend` over `agent/pre-step`: replace prompt text and/or append the addContext snapshot. */
  async onPreStep(payload: any, next: () => Promise<any>): Promise<any> {
    const decision = await next()
    try {
      if (!decision || decision.kind === 'reject') return decision
      if (payload?.signal?.aborted) return decision
      const messages: any[] = Array.isArray(decision.messages) ? decision.messages : []
      const found = findUserPrompt(messages)
      if (found === null) return decision
      const sessionId = typeof payload?.agent?.session?.header?.id === 'string' ? payload.agent.session.header.id : typeof payload?.agent?.id === 'string' ? payload.agent.id : ''
      const result = await this.engine.beforeSend({ sessionId, text: truncateUtf8(found.text, 16_384) }, payload?.signal)
      const hasText = typeof result.text === 'string' && result.text !== found.text
      const hasContext = typeof result.addContext === 'string' && result.addContext.trim() !== ''
      if (!hasText && !hasContext) return decision
      let nextMessages = [...messages]
      if (hasText) nextMessages[found.index] = withReplacedText(messages[found.index], result.text as string)
      if (hasContext) {
        const text = truncateUtf8(result.addContext as string, LIMITS.contextBytes)
        const injection = createUserMessage({
          content: [{ type: 'text', text }],
          source: {
            kind: 'mychat-script',
            form: 'snapshot',
            sections: [{ name: 'mychat-script', text }],
            scriptIds: result.scriptIds,
            bytes: byteLength(text),
          } as any,
        })
        nextMessages = [...nextMessages, injection]
      }
      return { ...decision, messages: nextMessages }
    } catch (error) {
      const ctx: any = (this as any).ctx
      ctx.logger?.warn?.(`kernel-scripts: beforeSend hook skipped: ${errorMessage(error)}`)
      return decision
    }
  }

  /** `chat.afterResponse`: fired after an `assistant/message` is appended to the session log. */
  private onSessionEvent(session: any, event: any): void {
    try {
      if (!event || event.type !== 'assistant/message') return
      const data = event.data ?? {}
      const message = data.message ?? {}
      const text = messageText(message)
      const messageId = typeof message.id === 'string' ? message.id : ''
      const sessionId = typeof session?.id === 'string' ? session.id : typeof session?.header?.id === 'string' ? session.header.id : ''
      void this.engine.afterResponse({ sessionId, messageId, text, usage: data.usage }).catch(() => undefined)
    } catch {
      /* listener failures never disturb the agent loop */
    }
  }

  // ── Remote: ns `scripts` ────────────────────────────────────────────────────────────────────

  ping() {
    return { pong: true, namespace: 'scripts', package: PACKAGE, stub: false, implemented: true, hooks: [...HOOKS] }
  }

  /** `scripts/list` → { scripts, total, hooks, permissions, limits }. */
  async listScripts() {
    try {
      return await this.engine.listScripts()
    } catch (error) {
      throw mapError('scripts/list-failed', error)
    }
  }

  /** `scripts/get` → { script } (includes source). */
  async getScript(id: string) {
    try {
      return await this.engine.getScript(id)
    } catch (error) {
      throw mapError('scripts/get-failed', error)
    }
  }

  /** `scripts/save` → { script, created }. input = {manifest: {schemaVersion,id?,name,version,description?,hooks,permissions,entry?,timeoutMs?,command?,events?}, source} or flat. */
  async saveScript(input: any) {
    try {
      return await this.engine.saveScript(input)
    } catch (error) {
      throw mapError('scripts/save-failed', error)
    }
  }

  /** `scripts/delete` → { deleted }. Removes record, source files, storage and logs. */
  async deleteScript(id: string) {
    try {
      return await this.engine.deleteScript(id)
    } catch (error) {
      throw mapError('scripts/delete-failed', error)
    }
  }

  /** `scripts/setEnabled` → { script }. */
  async setScriptEnabled(id: string, enabled: boolean) {
    try {
      return await this.engine.setScriptEnabled(id, enabled)
    } catch (error) {
      throw mapError('scripts/set-enabled-failed', error)
    }
  }

  /** `scripts/setPermissions` → { script }. Narrow/restore grants within the manifest-declared set. */
  async setScriptPermissions(id: string, permissions: any) {
    try {
      return await this.engine.setScriptPermissions(id, permissions)
    } catch (error) {
      throw mapError('scripts/set-permissions-failed', error)
    }
  }

  /** `scripts/run` → ScriptRunResult (test bench: run one declared hook with sample input). */
  async runScript(id: string, hook: string, input: any, options: any) {
    try {
      const opts = options !== null && typeof options === 'object' && !Array.isArray(options) ? options : {}
      return await this.engine.runScript(id, hook, input, { vars: opts.vars !== null && typeof opts.vars === 'object' ? opts.vars : undefined })
    } catch (error) {
      throw mapError('scripts/run-failed', error)
    }
  }

  /** `scripts/invoke` → command hook by name (`/name`): { found, ok, value, text?, inputText, notifications, logs }. */
  async invokeCommand(name: string, args: string, sessionId: any) {
    try {
      return await this.engine.invokeCommand(name, typeof args === 'string' ? args : '', typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined)
    } catch (error) {
      throw mapError('scripts/invoke-failed', error)
    }
  }

  /** `scripts/cancelRun` → { cancelled } (cooperative ctx.signal.aborted, then terminate). */
  async cancelRun(runId: string) {
    try {
      return await this.engine.cancelRun(runId)
    } catch (error) {
      throw mapError('scripts/cancel-run-failed', error)
    }
  }

  /** `scripts/logs` → { logs, total, ring } (chronological; options = {limit?}). */
  async listLogs(id: string, options: any) {
    try {
      return await this.engine.listLogs(id, options)
    } catch (error) {
      throw mapError('scripts/logs-failed', error)
    }
  }

  /** `scripts/clearLogs` → { cleared }. */
  async clearLogs(id: string) {
    try {
      return await this.engine.clearLogs(id)
    } catch (error) {
      throw mapError('scripts/clear-logs-failed', error)
    }
  }

  /** `scripts/storageList` → { entries: [{key,size}], bytes, limit }. */
  async storageSnapshot(id: string) {
    try {
      return await this.engine.storageSnapshot(id)
    } catch (error) {
      throw mapError('scripts/storage-list-failed', error)
    }
  }

  /** `scripts/storageGet` → { value, found }. */
  async storageGet(id: string, key: string) {
    try {
      return await this.engine.storageGet(id, key)
    } catch (error) {
      throw mapError('scripts/storage-get-failed', error)
    }
  }

  /** `scripts/listHooks` → hooks, permission vocabulary and limits (UI reference). */
  listHooks() {
    return { hooks: [...HOOKS], limits: LIMITS }
  }

  /** `scripts/templates` → starter scripts for the "新建脚本" UI. */
  templates() {
    return { templates: SCRIPT_TEMPLATES.map(template => ({ ...template, hooks: [...template.hooks], permissions: [...(template.permissions ?? [])] })) }
  }

  // ── in-process helpers (kernel-workflows / tests) ───────────────────────────────────────────

  /** Called by kernel-workflows `script.run` steps. */
  runWorkflowStep(scriptId: string, input: string, vars?: Record<string, unknown>) {
    return this.engine.runWorkflowStep(scriptId, input, vars)
  }

  beforeSend(input: { sessionId?: string; text: string }, signal?: AbortSignal) {
    return this.engine.beforeSend(input, signal)
  }

  afterResponse(input: { sessionId?: string; messageId?: string; text: string; usage?: unknown }) {
    return this.engine.afterResponse(input)
  }

  fireEvent(name: string, payload: unknown) {
    return this.engine.fireEvent(name, payload)
  }

  static {
    markRemoteMethods(this.prototype, [
      { method: 'ping', invocation: { kind: 'direct' } },
      { method: 'listScripts', exportName: 'list', invocation: { kind: 'direct' } },
      { method: 'getScript', exportName: 'get', invocation: { kind: 'direct' } },
      { method: 'saveScript', exportName: 'save', invocation: { kind: 'direct' } },
      { method: 'deleteScript', exportName: 'delete', invocation: { kind: 'direct' } },
      { method: 'setScriptEnabled', exportName: 'setEnabled', invocation: { kind: 'direct' } },
      { method: 'setScriptPermissions', exportName: 'setPermissions', invocation: { kind: 'direct' } },
      { method: 'runScript', exportName: 'run', invocation: { kind: 'direct' } },
      { method: 'invokeCommand', exportName: 'invoke', invocation: { kind: 'direct' } },
      { method: 'cancelRun', exportName: 'cancelRun', invocation: { kind: 'direct' } },
      { method: 'listLogs', exportName: 'logs', invocation: { kind: 'direct' } },
      { method: 'clearLogs', exportName: 'clearLogs', invocation: { kind: 'direct' } },
      { method: 'storageSnapshot', exportName: 'storageList', invocation: { kind: 'direct' } },
      { method: 'storageGet', exportName: 'storageGet', invocation: { kind: 'direct' } },
      { method: 'listHooks', exportName: 'listHooks', invocation: { kind: 'direct' } },
      { method: 'templates', exportName: 'templates', invocation: { kind: 'direct' } },
    ])
  }
}

function normalizeEngineConfig(config: any): ScriptsEngineConfig {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const out: ScriptsEngineConfig = {}
  if (typeof raw.now === 'function') out.now = raw.now
  if (typeof raw.dataRoot === 'string' && raw.dataRoot !== '') out.dataRoot = raw.dataRoot
  if (Number.isFinite(raw.defaultTimeoutMs)) out.defaultTimeoutMs = Math.trunc(raw.defaultTimeoutMs)
  if (Number.isFinite(raw.memoryMb)) out.memoryMb = Math.trunc(raw.memoryMb)
  if (typeof raw.fetchImpl === 'function') out.fetchImpl = raw.fetchImpl
  if (raw.defaultModel && typeof raw.defaultModel === 'object' && typeof raw.defaultModel.provider === 'string' && typeof raw.defaultModel.model === 'string') {
    out.defaultModel = { provider: raw.defaultModel.provider, model: raw.defaultModel.model }
  }
  if (raw.hooks && typeof raw.hooks === 'object') out.hooks = raw.hooks
  return out
}

export default ScriptsKernel

// Pure core surface re-exported for unit tests and diagnostics (not part of the Remote contract).
export * from './core'
export { scriptsDomainSpec, scriptStorageDomainSpec, scriptLogsDomainSpec, auditDomainSpec } from './spec'
export { ScriptsEngine } from './engine'
export { runInSandbox, WORKER_SOURCE } from './sandbox'
