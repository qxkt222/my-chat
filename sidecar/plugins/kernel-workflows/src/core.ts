/**
 * @mychat/kernel-workflows — dependency-free core (00-FREEZE FC-07 / FR-FLOW-1; 03 §6.2).
 *
 * Pure functions only: frozen enums (Trigger 5 种 / StepType 13 种 / 事件名 7 个), the no-eval
 * `{{path}}` template renderer, the tiny `when` expression evaluator, workflow/trigger/step input
 * validation, outbound-domain matching for `http.request`, and run helpers. No I/O, no ctx access —
 * unit-tested directly and reused by the engine and the Remote surface.
 */

export const PACKAGE = '@mychat/kernel-workflows'
export const SERVICE = 'workflows'

/** Frozen app-event names (FC-07). Only-add: unknown names are rejected by `event` triggers. */
export const EVENT_NAMES = [
  'task.completed',
  'task.created',
  'note.saved',
  'rss.items.fetched',
  'session.finished',
  'companion.mood_logged',
  'app.start',
] as const

/** Frozen trigger kinds (FC-07): schedule / manual / event / app-start / inbox. */
export const TRIGGER_KINDS = ['schedule', 'manual', 'event', 'app-start', 'inbox'] as const

/** Frozen step types (FC-07, 13 total). */
export const STEP_TYPES = [
  'agent.prompt',
  'tool.call',
  'llm.transform',
  'http.request',
  'notes.append',
  'notes.create',
  'todo.add',
  'todo.complete',
  'rss.digest',
  'notify',
  'script.run',
  'delay',
  'run.workflow',
] as const

/** P0 step types implemented end-to-end in 0.6.0. */
export const P0_STEP_TYPES = ['agent.prompt', 'llm.transform', 'tool.call', 'notify', 'notes.create', 'notes.append', 'todo.add', 'todo.complete'] as const

/** P1 / switch-gated step types (routed and implemented behind per-type feature switches). */
export const P1_STEP_TYPES = ['http.request', 'script.run', 'delay', 'rss.digest', 'run.workflow'] as const

export const SCHEDULE_TIMING_KINDS = ['after', 'at', 'every', 'daily', 'weekly', 'cron', 'rrule'] as const

/** Restart of the scheduler delivery hook: the marker prompt handed to dsh-schedule. */
export const SCHEDULE_PROMPT_PREFIX = '[mychat-workflow-run] workflowId='

/** Limits (documented in docs/workflow-contract.md). */
export const LIMITS = {
  maxNameLength: 200,
  maxDescriptionLength: 4000,
  maxSteps: 50,
  maxStepIdLength: 64,
  maxOutputChars: 262144,
  maxVariableKeys: 100,
  maxVariableValueChars: 32768,
  maxRunsPerWorkflow: 200,
  defaultStepTimeoutMs: 60_000,
  maxDelaySeconds: 3600,
  maxRunDepth: 4,
  maxHttpResponseBytes: 1_048_576,
  maxOutboundDomains: 200,
  maxInboxFileBytes: 1_048_576,
} as const

export type StepTier = 'P0' | 'P1'

export function tierOf(type: string): StepTier | null {
  if ((P0_STEP_TYPES as readonly string[]).includes(type)) return 'P0'
  if ((P1_STEP_TYPES as readonly string[]).includes(type)) return 'P1'
  return null
}

export interface WorkflowsError extends Error {
  code: string
  details: Record<string, unknown>
}

export function workflowsError(code: string, message: string, details: Record<string, unknown> = {}): WorkflowsError {
  const error = new Error(message) as WorkflowsError
  error.name = 'WorkflowsError'
  error.code = code
  error.details = details
  return error
}

export function isWorkflowsError(error: unknown): error is WorkflowsError {
  return error instanceof Error && (error as any).name === 'WorkflowsError' && typeof (error as any).code === 'string'
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// ── ids & keys ──────────────────────────────────────────────────────────────────────────────────

/** Safe id pattern for workflow / step / run ids and per-record storage keys. */
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
export const STEP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

/** Per-record storage key escape (`_XXXX` for anything outside [0-9A-Za-z-]) — matches dsh-storage-json SAFE_KEY_RE. */
export function k(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || ch === '-') out += ch
    else out += '_' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

export function workflowKey(id: string): string {
  return k(id)
}

export function runKey(workflowId: string, runId: string): string {
  return `${k(workflowId)}__${k(runId)}`
}

export function runPrefix(workflowId: string): string {
  return `${k(workflowId)}__`
}

export function newWorkflowId(random: () => number = Math.random): string {
  const a = Math.floor(random() * 0xffffffff).toString(36).padStart(7, '0')
  const b = Math.floor(random() * 0xffffffff).toString(36).padStart(7, '0')
  return `wf-${Date.now().toString(36)}-${a}${b}`.slice(0, 64)
}

export function newRunId(): string {
  const rnd = (globalThis as any).crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
  return `run-${String(rnd).replace(/[^a-z0-9]/gi, '').slice(0, 24).toLowerCase()}`
}

// ── no-eval template (`{{path}}`) ──────────────────────────────────────────────────────────────

/**
 * Resolve a dotted path against a scope object. Never evaluates code: only own/inherited plain
 * property reads. Arrays may be indexed by numeric segments (`items.0.title`). Missing → undefined.
 */
export function resolvePath(scope: unknown, path: string): unknown {
  if (scope === null || scope === undefined) return undefined
  const segments = path.split('.')
  let current: any = scope
  for (const segment of segments) {
    if (segment === '') return undefined
    if (current === null || current === undefined) return undefined
    if (typeof current !== 'object' && typeof current !== 'function') return undefined
    // Own properties only: never walk the prototype chain (`constructor`, `__proto__`, `toString`, …).
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined
    current = current[segment]
  }
  return current
}

export function stringifyTemplateValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  try {
    const json = JSON.stringify(value)
    return typeof json === 'string' ? json : ''
  } catch {
    return ''
  }
}

const TEMPLATE_RE = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g

/** Render `{{path}}` placeholders. Unknown paths render as the empty string. No JS evaluation. */
export function renderTemplate(template: unknown, scope: unknown): string {
  if (typeof template !== 'string' || template.length === 0) return ''
  return template.replace(TEMPLATE_RE, (_match, path: string) => stringifyTemplateValue(resolvePath(scope, path)))
}

/** Deep-render every string leaf of a JSON-ish value (objects / arrays cloned; other leaves kept). */
export function renderDeep<T>(value: T, scope: unknown): T {
  if (typeof value === 'string') return renderTemplate(value, scope) as unknown as T
  if (Array.isArray(value)) return value.map(item => renderDeep(item, scope)) as unknown as T
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = renderDeep(item, scope)
    return out as T
  }
  return value
}

// ── tiny `when` expression (no eval) ───────────────────────────────────────────────────────────

export interface WhenAtom {
  path: string
  op?: '==' | '!=' | 'contains' | 'startsWith' | 'endsWith' | '>' | '<' | '>=' | '<='
  literal?: string | number | boolean | null
}

const ATOM_RE = /^([A-Za-z0-9_.-]+)(?:\s+(==|!=|contains|startsWith|endsWith|>=|<=|>|<)\s+(.+))?$/
const WHEN_MAX_LENGTH = 500
const WHEN_MAX_ATOMS = 8

function parseWhenLiteral(raw: string): string | number | boolean | null {
  const text = raw.trim()
  if ((text.startsWith('"') && text.endsWith('"') && text.length >= 2) || (text.startsWith("'") && text.endsWith("'") && text.length >= 2)) {
    return text.slice(1, -1).replace(/\\(['"\\])/g, '$1')
  }
  if (text === 'true') return true
  if (text === 'false') return false
  if (text === 'null') return null
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  throw workflowsError('workflows/invalid-when', `when: unsupported literal ${JSON.stringify(raw)}`)
}

/** Parse a `when` expression: atoms joined by `&&`; each atom is `path` or `path <op> literal`. */
export function parseWhen(when: string): WhenAtom[] {
  const text = typeof when === 'string' ? when.trim() : ''
  if (text === '') return []
  if (text.length > WHEN_MAX_LENGTH) throw workflowsError('workflows/invalid-when', `when: expression exceeds ${WHEN_MAX_LENGTH} characters`)
  const parts = text.split('&&').map(part => part.trim())
  if (parts.length > WHEN_MAX_ATOMS) throw workflowsError('workflows/invalid-when', `when: at most ${WHEN_MAX_ATOMS} conditions joined by &&`)
  const atoms: WhenAtom[] = []
  for (const part of parts) {
    if (part === '') throw workflowsError('workflows/invalid-when', 'when: empty condition')
    let body = part
    let negate = false
    if (body.startsWith('!') && !body.startsWith('!=')) {
      negate = true
      body = body.slice(1).trim()
    }
    const m = ATOM_RE.exec(body)
    if (m === null) throw workflowsError('workflows/invalid-when', `when: cannot parse ${JSON.stringify(part)}`)
    const atom: WhenAtom = { path: m[1]! }
    if (m[2] !== undefined) {
      atom.op = m[2] as WhenAtom['op']
      atom.literal = parseWhenLiteral(m[3]!)
    }
    atoms.push(negate ? { ...atom, negate: true } as WhenAtom & { negate?: boolean } : atom)
  }
  return atoms
}

function looseEquals(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true
  if (typeof expected === 'number') {
    const n = typeof actual === 'number' ? actual : Number(actual)
    return Number.isFinite(n) && n === expected
  }
  if (typeof expected === 'boolean') return (actual === true || actual === 'true') === expected
  if (expected === null) return actual === null || actual === undefined
  if (actual === undefined || actual === null) return false
  return stringifyTemplateValue(actual) === String(expected)
}

function compareOrdered(actual: unknown, op: string, expected: unknown): boolean {
  let a: number | string
  let b: number | string
  if (typeof expected === 'number') {
    a = typeof actual === 'number' ? actual : Number(actual)
    b = expected
    if (!Number.isFinite(a)) return false
  } else {
    a = stringifyTemplateValue(actual)
    b = String(expected)
  }
  switch (op) {
    case '>':
      return a > b
    case '<':
      return a < b
    case '>=':
      return a >= b
    case '<=':
      return a <= b
    default:
      return false
  }
}

/** Evaluate a parsed `when` condition against the run scope. Empty / absent → true. */
export function evaluateWhenAtoms(atoms: WhenAtom[], scope: unknown): boolean {
  for (const atom of atoms) {
    const actual = resolvePath(scope, atom.path)
    let result: boolean
    if (atom.op === undefined) {
      result = typeof actual === 'string' ? actual.trim() !== '' && actual !== 'false' : Boolean(actual)
    } else if (atom.op === '==') result = looseEquals(actual, atom.literal)
    else if (atom.op === '!=') result = !looseEquals(actual, atom.literal)
    else if (atom.op === 'contains') result = stringifyTemplateValue(actual).includes(stringifyTemplateValue(atom.literal))
    else if (atom.op === 'startsWith') result = stringifyTemplateValue(actual).startsWith(stringifyTemplateValue(atom.literal))
    else if (atom.op === 'endsWith') result = stringifyTemplateValue(actual).endsWith(stringifyTemplateValue(atom.literal))
    else result = compareOrdered(actual, atom.op, atom.literal)
    if ((atom as any).negate === true) result = !result
    if (!result) return false
  }
  return true
}

export function evaluateWhen(when: string | undefined, scope: unknown): boolean {
  if (when === undefined || when === null || typeof when !== 'string' || when.trim() === '') return true
  return evaluateWhenAtoms(parseWhen(when), scope)
}

// ── outbound domain whitelist ──────────────────────────────────────────────────────────────────

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/

/** Normalise an outbound-domain list: lowercase hostnames only (no scheme / port / path); throws on invalid. */
export function normalizeOutboundDomains(input: unknown): string[] {
  if (input === undefined || input === null) return []
  if (!Array.isArray(input)) throw workflowsError('workflows/invalid-outbound-domains', 'outboundDomains must be an array of hostnames')
  const out: string[] = []
  const seen = new Set<string>()
  for (const entry of input) {
    if (typeof entry !== 'string') throw workflowsError('workflows/invalid-outbound-domains', 'outboundDomains entries must be strings')
    const host = entry.trim().toLowerCase().replace(/\.$/, '')
    if (host === '' || host.includes('/') || host.includes(':') || host.includes('@') || host.includes(' ') || !DOMAIN_RE.test(host)) {
      throw workflowsError('workflows/invalid-outbound-domains', `invalid outbound domain ${JSON.stringify(entry)} (hostname only, e.g. "api.example.com")`)
    }
    if (!seen.has(host)) {
      seen.add(host)
      out.push(host)
    }
  }
  if (out.length > LIMITS.maxOutboundDomains) throw workflowsError('workflows/invalid-outbound-domains', `at most ${LIMITS.maxOutboundDomains} outbound domains`)
  return out
}

/** True when hostname is explicitly listed or is a subdomain of a listed hostname. */
export function hostAllowed(hostname: string, domains: readonly string[]): boolean {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/\.$/, '')
  if (host === '') return false
  for (const domain of domains) {
    const d = String(domain).trim().toLowerCase().replace(/\.$/, '')
    if (d === '') continue
    if (host === d || host.endsWith('.' + d)) return true
  }
  return false
}

/** Validate the URL of an `http.request` step against the whitelist. Returns the parsed URL or throws. */
export function checkOutboundUrl(rawUrl: string, domains: readonly string[]): URL {
  let url: URL
  try {
    url = new URL(String(rawUrl))
  } catch {
    throw workflowsError('workflows/step-failed', `http.request: invalid url ${JSON.stringify(String(rawUrl).slice(0, 200))}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw workflowsError('workflows/outbound-denied', `http.request: protocol ${url.protocol} is not allowed`)
  if (!hostAllowed(url.hostname, domains)) {
    throw workflowsError('workflows/outbound-denied', `http.request: host ${url.hostname} is not in mychat_workflows.global.outboundDomains (net:outbound whitelist)`)
  }
  if (url.protocol === 'http:') {
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]' || url.hostname === '::1'
    if (!loopback) throw workflowsError('workflows/outbound-denied', 'http.request: plain http is only allowed for loopback hosts; use https')
  }
  return url
}

// ── validation ─────────────────────────────────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireString(value: unknown, field: string, { nonEmpty = true, max = 65536 }: { nonEmpty?: boolean; max?: number } = {}): string {
  if (typeof value !== 'string') throw workflowsError('workflows/invalid-input', `${field} must be a string`)
  if (nonEmpty && value.trim() === '') throw workflowsError('workflows/invalid-input', `${field} must be a non-empty string`)
  if (value.length > max) throw workflowsError('workflows/invalid-input', `${field} exceeds ${max} characters`)
  return value
}

function optionalString(value: unknown, field: string, max = 65536): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw workflowsError('workflows/invalid-input', `${field} must be a string`)
  if (value.length > max) throw workflowsError('workflows/invalid-input', `${field} exceeds ${max} characters`)
  return value
}

function optionalStringArray(value: unknown, field: string, maxItems = 200): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw workflowsError('workflows/invalid-input', `${field} must be an array of strings`)
  if (value.length > maxItems) throw workflowsError('workflows/invalid-input', `${field} exceeds ${maxItems} items`)
  return value.map((item, index) => {
    if (typeof item !== 'string') throw workflowsError('workflows/invalid-input', `${field}[${index}] must be a string`)
    return item
  })
}

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']

/** Validate a schedule timing selector (same strict shapes as dsh-schedule `validateTiming`). */
export function normalizeScheduleTiming(timing: unknown): Record<string, any> {
  if (!isPlainObject(timing)) throw workflowsError('workflows/invalid-trigger', 'trigger.timing must be an object')
  const kind = timing.kind
  if (typeof kind !== 'string' || !(SCHEDULE_TIMING_KINDS as readonly string[]).includes(kind)) {
    throw workflowsError('workflows/invalid-trigger', `trigger.timing.kind must be one of ${SCHEDULE_TIMING_KINDS.join(' | ')}`)
  }
  const exactKeys = (obj: Record<string, any>, keys: string[], label: string) => {
    const actual = Object.keys(obj).sort()
    const expected = [...keys].sort()
    if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
      throw workflowsError('workflows/invalid-trigger', `${label} must contain exactly ${keys.join(', ')}`)
    }
  }
  switch (kind) {
    case 'after': {
      exactKeys(timing, ['kind', 'after_seconds'], 'timing(after)')
      if (!Number.isSafeInteger(timing.after_seconds) || timing.after_seconds <= 0) throw workflowsError('workflows/invalid-trigger', 'timing.after_seconds must be a positive integer')
      return { kind: 'after', after_seconds: timing.after_seconds }
    }
    case 'at': {
      exactKeys(timing, ['kind', 'at'], 'timing(at)')
      if (typeof timing.at !== 'string' && !isPlainObject(timing.at)) throw workflowsError('workflows/invalid-trigger', 'timing.at must be an instant string or {date, time, time_zone}')
      return { kind: 'at', at: timing.at }
    }
    case 'every': {
      exactKeys(timing, ['kind', 'every_seconds'], 'timing(every)')
      if (!Number.isSafeInteger(timing.every_seconds) || timing.every_seconds < 60) throw workflowsError('workflows/invalid-trigger', 'timing.every_seconds must be an integer >= 60')
      return { kind: 'every', every_seconds: timing.every_seconds }
    }
    case 'daily': {
      exactKeys(timing, ['kind', 'daily'], 'timing(daily)')
      const daily = timing.daily
      if (!isPlainObject(daily)) throw workflowsError('workflows/invalid-trigger', 'timing.daily must be {time, time_zone}')
      exactKeys(daily, ['time', 'time_zone'], 'timing.daily')
      if (typeof daily.time !== 'string' || !/^\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(daily.time)) throw workflowsError('workflows/invalid-trigger', 'timing.daily.time must be HH:mm:ss')
      if (typeof daily.time_zone !== 'string' || daily.time_zone.trim() === '') throw workflowsError('workflows/invalid-trigger', 'timing.daily.time_zone must be an IANA zone')
      return { kind: 'daily', daily: { time: daily.time, time_zone: daily.time_zone } }
    }
    case 'weekly': {
      exactKeys(timing, ['kind', 'weekly'], 'timing(weekly)')
      const weekly = timing.weekly
      if (!isPlainObject(weekly)) throw workflowsError('workflows/invalid-trigger', 'timing.weekly must be {time, time_zone, weekdays}')
      exactKeys(weekly, ['time', 'time_zone', 'weekdays'], 'timing.weekly')
      if (typeof weekly.time !== 'string' || !/^\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(weekly.time)) throw workflowsError('workflows/invalid-trigger', 'timing.weekly.time must be HH:mm:ss')
      if (typeof weekly.time_zone !== 'string' || weekly.time_zone.trim() === '') throw workflowsError('workflows/invalid-trigger', 'timing.weekly.time_zone must be an IANA zone')
      if (!Array.isArray(weekly.weekdays) || weekly.weekdays.length === 0 || weekly.weekdays.some((d: unknown) => !Number.isInteger(d) || (d as number) < 1 || (d as number) > 7)) {
        throw workflowsError('workflows/invalid-trigger', 'timing.weekly.weekdays must be a non-empty array of ISO weekdays 1..7')
      }
      return { kind: 'weekly', weekly: { time: weekly.time, time_zone: weekly.time_zone, weekdays: [...weekly.weekdays] } }
    }
    case 'cron': {
      exactKeys(timing, ['kind', 'cron'], 'timing(cron)')
      const cron = timing.cron
      if (!isPlainObject(cron)) throw workflowsError('workflows/invalid-trigger', 'timing.cron must be {expression, time_zone}')
      exactKeys(cron, ['expression', 'time_zone'], 'timing.cron')
      if (typeof cron.expression !== 'string' || cron.expression.trim().split(/\s+/).length !== 5) throw workflowsError('workflows/invalid-trigger', 'timing.cron.expression must be a 5-field cron expression')
      if (typeof cron.time_zone !== 'string' || cron.time_zone.trim() === '') throw workflowsError('workflows/invalid-trigger', 'timing.cron.time_zone must be an IANA zone')
      return { kind: 'cron', cron: { expression: cron.expression.trim(), time_zone: cron.time_zone } }
    }
    case 'rrule': {
      exactKeys(timing, ['kind', 'rrule'], 'timing(rrule)')
      if (!isPlainObject(timing.rrule)) throw workflowsError('workflows/invalid-trigger', 'timing.rrule must be an object')
      return { kind: 'rrule', rrule: { ...timing.rrule } }
    }
    default:
      throw workflowsError('workflows/invalid-trigger', `unsupported timing kind ${String(kind)}`)
  }
}

/** Validate a trigger. `id` is the owning workflow id (used for the default inbox directory). */
export function normalizeTrigger(trigger: unknown, id?: string): Record<string, any> {
  if (!isPlainObject(trigger)) throw workflowsError('workflows/invalid-trigger', 'trigger must be an object')
  const kind = trigger.kind
  if (typeof kind !== 'string' || !(TRIGGER_KINDS as readonly string[]).includes(kind)) {
    throw workflowsError('workflows/invalid-trigger', `trigger.kind must be one of ${TRIGGER_KINDS.join(' | ')}`)
  }
  switch (kind) {
    case 'manual':
      return { kind: 'manual' }
    case 'app-start':
      return { kind: 'app-start' }
    case 'schedule': {
      const timing = normalizeScheduleTiming(trigger.timing)
      const out: Record<string, any> = { kind: 'schedule', timing }
      if (trigger.target !== undefined) {
        const target = trigger.target
        if (!isPlainObject(target) || !['new_once', 'new', 'session'].includes(target.kind)) {
          throw workflowsError('workflows/invalid-trigger', 'trigger.target.kind must be new_once | new | session')
        }
        if (target.kind === 'session') {
          if (typeof target.sessionId !== 'string' || target.sessionId.trim() === '') throw workflowsError('workflows/invalid-trigger', 'trigger.target.sessionId is required for a session target')
          out.target = { kind: 'session', sessionId: target.sessionId.trim() }
        } else {
          const create: Record<string, any> = {}
          if (isPlainObject(target.create)) {
            if (target.create.agentPreset !== undefined) create.agentPreset = requireString(target.create.agentPreset, 'trigger.target.create.agentPreset', { max: 64 })
            if (target.create.destination !== undefined) {
              if (!isPlainObject(target.create.destination) || typeof target.create.destination.kind !== 'string') throw workflowsError('workflows/invalid-trigger', 'trigger.target.create.destination is invalid')
              create.destination = { ...target.create.destination }
            }
          }
          out.target = { kind: target.kind, create }
        }
      }
      return out
    }
    case 'event': {
      if (typeof trigger.event !== 'string' || !(EVENT_NAMES as readonly string[]).includes(trigger.event)) {
        throw workflowsError('workflows/invalid-trigger', `trigger.event must be one of ${EVENT_NAMES.join(', ')}`)
      }
      const out: Record<string, any> = { kind: 'event', event: trigger.event }
      if (trigger.filter !== undefined) {
        if (!isPlainObject(trigger.filter)) throw workflowsError('workflows/invalid-trigger', 'trigger.filter must be a plain object of string values')
        const filter: Record<string, string> = {}
        for (const [key, value] of Object.entries(trigger.filter)) {
          if (typeof value !== 'string') throw workflowsError('workflows/invalid-trigger', `trigger.filter.${key} must be a string`)
          filter[key] = value
        }
        out.filter = filter
      }
      return out
    }
    case 'inbox': {
      const dir = optionalString(trigger.dir, 'trigger.dir', 300)
      const effective = dir !== undefined && dir.trim() !== '' ? dir.trim().replace(/\\/g, '/') : `workflows/inbox/${id ?? ''}`
      if (!effective.startsWith('workflows/inbox/') || effective.includes('..') || effective.includes('\0')) {
        throw workflowsError('workflows/invalid-trigger', 'trigger.dir must be a relative path under workflows/inbox/')
      }
      if (effective === 'workflows/inbox/') throw workflowsError('workflows/invalid-trigger', 'trigger.dir must name a directory under workflows/inbox/')
      return { kind: 'inbox', dir: effective }
    }
    default:
      throw workflowsError('workflows/invalid-trigger', `unsupported trigger kind ${String(kind)}`)
  }
}

/** Validate one step's config per type. Only shape checks — values may hold `{{…}}` templates. */
export function normalizeStepConfig(type: string, config: unknown): Record<string, any> {
  if (!isPlainObject(config)) config = {}
  const raw = config as Record<string, any>
  switch (type) {
    case 'agent.prompt': {
      const out: Record<string, any> = { prompt: requireString(raw.prompt, 'steps[].config.prompt', { max: 1_048_576 }) }
      if (raw.preset !== undefined) out.preset = requireString(raw.preset, 'steps[].config.preset', { max: 64 })
      if (raw.model !== undefined) {
        if (typeof raw.model === 'string') out.model = requireString(raw.model, 'steps[].config.model', { max: 200 })
        else if (isPlainObject(raw.model) && typeof raw.model.provider === 'string' && typeof raw.model.model === 'string') out.model = { provider: raw.model.provider, model: raw.model.model }
        else throw workflowsError('workflows/invalid-input', 'steps[].config.model must be "provider/model" or {provider, model}')
      }
      const target = raw.target === 'reuse' ? 'reuse' : raw.target === undefined || raw.target === 'new' ? 'new' : null
      if (target === null) throw workflowsError('workflows/invalid-input', 'steps[].config.target must be "new" or "reuse"')
      out.target = target
      if (target === 'reuse') out.sessionId = requireString(raw.sessionId, 'steps[].config.sessionId', { max: 200 })
      if (raw.tools !== undefined) {
        if (!isPlainObject(raw.tools)) throw workflowsError('workflows/invalid-input', 'steps[].config.tools must be {allow?, deny?}')
        const tools: Record<string, any> = {}
        const allow = optionalStringArray(raw.tools.allow, 'steps[].config.tools.allow', 100)
        const deny = optionalStringArray(raw.tools.deny, 'steps[].config.tools.deny', 100)
        if (allow !== undefined) tools.allow = allow
        if (deny !== undefined) tools.deny = deny
        out.tools = tools
      }
      if (raw.timeoutMs !== undefined) {
        if (!Number.isFinite(raw.timeoutMs) || raw.timeoutMs < 1000 || raw.timeoutMs > 1_800_000) throw workflowsError('workflows/invalid-input', 'steps[].config.timeoutMs must be 1000..1800000')
        out.timeoutMs = Math.trunc(raw.timeoutMs)
      }
      return out
    }
    case 'llm.transform': {
      const out: Record<string, any> = { prompt: requireString(raw.prompt, 'steps[].config.prompt', { max: 1_048_576 }) }
      const input = optionalString(raw.input, 'steps[].config.input', 1_048_576)
      if (input !== undefined) out.input = input
      const provider = optionalString(raw.provider, 'steps[].config.provider', 200)
      const model = optionalString(raw.model, 'steps[].config.model', 200)
      if (provider !== undefined) out.provider = provider
      if (model !== undefined) out.model = model
      if (raw.maxTokens !== undefined) {
        if (!Number.isFinite(raw.maxTokens) || raw.maxTokens < 1 || raw.maxTokens > 32768) throw workflowsError('workflows/invalid-input', 'steps[].config.maxTokens must be 1..32768')
        out.maxTokens = Math.trunc(raw.maxTokens)
      }
      return out
    }
    case 'tool.call': {
      const out: Record<string, any> = { tool: requireString(raw.tool, 'steps[].config.tool', { max: 200 }) }
      if (raw.args !== undefined) {
        if (!isPlainObject(raw.args)) throw workflowsError('workflows/invalid-input', 'steps[].config.args must be an object')
        out.args = { ...raw.args }
      } else out.args = {}
      return out
    }
    case 'notify': {
      const title = optionalString(raw.title, 'steps[].config.title', 500) ?? ''
      const body = optionalString(raw.body, 'steps[].config.body', 4000) ?? ''
      if (title.trim() === '' && body.trim() === '') throw workflowsError('workflows/invalid-input', 'notify: title or body is required')
      return { title, body }
    }
    case 'notes.create': {
      return {
        title: optionalString(raw.title, 'steps[].config.title', 500) ?? '',
        content: optionalString(raw.content, 'steps[].config.content', 1_048_576) ?? '',
        ...(typeof raw.folder === 'string' && raw.folder.trim() !== '' ? { folder: raw.folder } : {}),
      }
    }
    case 'notes.append': {
      const out: Record<string, any> = { content: requireString(raw.content, 'steps[].config.content', { max: 1_048_576 }) }
      const title = optionalString(raw.title, 'steps[].config.title', 500)
      if (title !== undefined && title.trim() !== '') out.title = title
      const noteId = optionalString(raw.noteId, 'steps[].config.noteId', 200)
      if (noteId !== undefined && noteId.trim() !== '') out.noteId = noteId
      if (out.title === undefined && out.noteId === undefined) throw workflowsError('workflows/invalid-input', 'notes.append: title or noteId is required')
      if (typeof raw.folder === 'string' && raw.folder.trim() !== '') out.folder = raw.folder
      return out
    }
    case 'todo.add': {
      const out: Record<string, any> = { title: requireString(raw.title, 'steps[].config.title', { max: 500 }) }
      const notesMd = optionalString(raw.notesMd, 'steps[].config.notesMd', 65536)
      if (notesMd !== undefined) out.notesMd = notesMd
      const dueAt = optionalString(raw.dueAt, 'steps[].config.dueAt', 100)
      if (dueAt !== undefined && dueAt.trim() !== '') out.dueAt = dueAt
      if (raw.priority !== undefined) {
        if (!Number.isInteger(raw.priority) || raw.priority < 0 || raw.priority > 3) throw workflowsError('workflows/invalid-input', 'steps[].config.priority must be 0..3')
        out.priority = raw.priority
      }
      const projectId = optionalString(raw.projectId, 'steps[].config.projectId', 200)
      if (projectId !== undefined) out.projectId = projectId
      const tags = optionalStringArray(raw.tags, 'steps[].config.tags', 30)
      if (tags !== undefined) out.tags = tags
      return out
    }
    case 'todo.complete': {
      const taskId = optionalString(raw.taskId, 'steps[].config.taskId', 200)
      const title = optionalString(raw.title, 'steps[].config.title', 500)
      if ((taskId === undefined || taskId.trim() === '') && (title === undefined || title.trim() === '')) throw workflowsError('workflows/invalid-input', 'todo.complete: taskId or title is required')
      const out: Record<string, any> = {}
      if (taskId !== undefined && taskId.trim() !== '') out.taskId = taskId
      if (title !== undefined && title.trim() !== '') out.title = title
      return out
    }
    case 'http.request': {
      const method = raw.method === undefined ? 'GET' : String(raw.method).toUpperCase()
      if (!HTTP_METHODS.includes(method)) throw workflowsError('workflows/invalid-input', `http.request: method must be one of ${HTTP_METHODS.join(' | ')}`)
      const out: Record<string, any> = { method, url: requireString(raw.url, 'steps[].config.url', 4000) }
      if (raw.headers !== undefined) {
        if (!isPlainObject(raw.headers)) throw workflowsError('workflows/invalid-input', 'http.request: headers must be an object')
        const headers: Record<string, string> = {}
        for (const [key, value] of Object.entries(raw.headers)) {
          if (typeof value !== 'string') throw workflowsError('workflows/invalid-input', `http.request: headers.${key} must be a string`)
          headers[key] = value
        }
        out.headers = headers
      }
      const body = optionalString(raw.body, 'steps[].config.body', 1_048_576)
      if (body !== undefined) out.body = body
      if (raw.timeoutMs !== undefined) {
        if (!Number.isFinite(raw.timeoutMs) || raw.timeoutMs < 100 || raw.timeoutMs > 120_000) throw workflowsError('workflows/invalid-input', 'http.request: timeoutMs must be 100..120000')
        out.timeoutMs = Math.trunc(raw.timeoutMs)
      }
      return out
    }
    case 'script.run': {
      return {
        scriptId: requireString(raw.scriptId, 'steps[].config.scriptId', 64),
        ...(typeof raw.input === 'string' ? { input: raw.input } : {}),
      }
    }
    case 'delay': {
      const hasSeconds = raw.seconds !== undefined && raw.seconds !== null
      const hasUntil = raw.until !== undefined && raw.until !== null && raw.until !== ''
      if (hasSeconds === hasUntil) throw workflowsError('workflows/invalid-input', 'delay: exactly one of seconds or until is required')
      if (hasSeconds) {
        if (!Number.isFinite(raw.seconds) || raw.seconds <= 0 || raw.seconds > LIMITS.maxDelaySeconds) throw workflowsError('workflows/invalid-input', `delay: seconds must be > 0 and <= ${LIMITS.maxDelaySeconds}`)
        return { seconds: raw.seconds }
      }
      return { until: requireString(raw.until, 'steps[].config.until', 100) }
    }
    case 'rss.digest': {
      const out: Record<string, any> = {}
      const feedIds = optionalStringArray(raw.feedIds, 'steps[].config.feedIds', 200)
      if (feedIds !== undefined) out.feedIds = feedIds
      if (raw.sinceHours !== undefined) {
        if (!Number.isFinite(raw.sinceHours) || raw.sinceHours <= 0 || raw.sinceHours > 720) throw workflowsError('workflows/invalid-input', 'rss.digest: sinceHours must be > 0 and <= 720')
        out.sinceHours = raw.sinceHours
      }
      if (raw.markdown !== undefined) out.markdown = raw.markdown === true
      return out
    }
    case 'run.workflow': {
      return { workflowId: requireString(raw.workflowId, 'steps[].config.workflowId', 64) }
    }
    default:
      throw workflowsError('workflows/invalid-input', `unknown step type ${JSON.stringify(type)}`)
  }
}

export function normalizeStep(step: unknown, index: number): Record<string, any> {
  if (!isPlainObject(step)) throw workflowsError('workflows/invalid-input', `steps[${index}] must be an object`)
  const type = step.type
  if (typeof type !== 'string' || tierOf(type) === null) throw workflowsError('workflows/invalid-input', `steps[${index}].type must be one of ${STEP_TYPES.join(' | ')}`)
  const rawId = step.id === undefined || step.id === null || step.id === '' ? `step-${index + 1}` : step.id
  if (typeof rawId !== 'string' || !STEP_ID_RE.test(rawId)) throw workflowsError('workflows/invalid-input', `steps[${index}].id must match ${STEP_ID_RE}`)
  const out: Record<string, any> = { id: rawId, type, config: normalizeStepConfig(type, step.config) }
  const name = optionalString(step.name, `steps[${index}].name`, 200)
  if (name !== undefined && name.trim() !== '') out.name = name
  if (step.continueOnError !== undefined) {
    if (typeof step.continueOnError !== 'boolean') throw workflowsError('workflows/invalid-input', `steps[${index}].continueOnError must be a boolean`)
    out.continueOnError = step.continueOnError
  }
  if (step.when !== undefined && step.when !== null && step.when !== '') {
    if (typeof step.when !== 'string') throw workflowsError('workflows/invalid-input', `steps[${index}].when must be a string`)
    parseWhen(step.when)
    out.when = step.when
  }
  return out
}

export function normalizeWorkflowInput(input: unknown, now: number, opts: { existing?: Record<string, any> | null; newId?: () => string } = {}): Record<string, any> {
  if (!isPlainObject(input)) throw workflowsError('workflows/invalid-input', 'workflow input must be an object')
  const existing = opts.existing ?? null
  const id = existing ? existing.id : (typeof input.id === 'string' && ID_RE.test(input.id) ? input.id : (opts.newId ?? newWorkflowId)())
  const name = requireString(input.name ?? existing?.name, 'name', { max: LIMITS.maxNameLength }).trim()
  if (name === '') throw workflowsError('workflows/invalid-input', 'name must be a non-empty string')
  const description = optionalString(input.description ?? existing?.description, 'description', LIMITS.maxDescriptionLength)
  const enabledRaw = input.enabled ?? existing?.enabled ?? true
  if (typeof enabledRaw !== 'boolean') throw workflowsError('workflows/invalid-input', 'enabled must be a boolean')
  const trigger = normalizeTrigger(input.trigger ?? existing?.trigger, id)
  const stepsRaw = Array.isArray(input.steps) ? input.steps : existing?.steps
  if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) throw workflowsError('workflows/invalid-input', 'steps must be a non-empty array')
  if (stepsRaw.length > LIMITS.maxSteps) throw workflowsError('workflows/invalid-input', `steps exceeds ${LIMITS.maxSteps} items`)
  const steps = stepsRaw.map((step, index) => normalizeStep(step, index))
  const seen = new Set<string>()
  for (const step of steps) {
    if (seen.has(step.id)) throw workflowsError('workflows/invalid-input', `duplicate step id ${JSON.stringify(step.id)}`)
    seen.add(step.id)
  }
  let variables: Record<string, string> | undefined
  const varsRaw = input.variables ?? existing?.variables
  if (varsRaw !== undefined && varsRaw !== null) {
    if (!isPlainObject(varsRaw)) throw workflowsError('workflows/invalid-input', 'variables must be an object of strings')
    const entries = Object.entries(varsRaw)
    if (entries.length > LIMITS.maxVariableKeys) throw workflowsError('workflows/invalid-input', `variables exceeds ${LIMITS.maxVariableKeys} keys`)
    variables = {}
    for (const [key, value] of entries) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) throw workflowsError('workflows/invalid-input', `variables.${key}: invalid name`)
      if (typeof value !== 'string') throw workflowsError('workflows/invalid-input', `variables.${key} must be a string`)
      if (value.length > LIMITS.maxVariableValueChars) throw workflowsError('workflows/invalid-input', `variables.${key} exceeds ${LIMITS.maxVariableValueChars} characters`)
      variables[key] = value
    }
  }
  const out: Record<string, any> = {
    id,
    name,
    description: description ?? '',
    enabled: enabledRaw,
    trigger,
    steps,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
  if (variables !== undefined) out.variables = variables
  if (existing?.scheduleId !== undefined) out.scheduleId = existing.scheduleId
  if (existing?.lastRun !== undefined) out.lastRun = existing.lastRun
  return out
}

// ── run helpers ────────────────────────────────────────────────────────────────────────────────

export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return text.slice(0, maxChars) + `\n…[truncated ${text.length - maxChars} chars]`
}

/** Extract the assistant text from an `assistant/message` session event's `data` payload. */
export function extractAssistantText(data: any): string {
  const message = data?.message ?? data
  const content = message?.content
  if (!Array.isArray(content)) return typeof content === 'string' ? content : ''
  const parts: string[] = []
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('')
}

export interface RunScopeInput {
  workflow: Record<string, any>
  trigger: { kind: string; at: number; payload?: any }
  steps: Record<string, { output?: string; status: string; refs?: Record<string, unknown> }>
  now: Date
}

/** Build the `{{path}}` scope for a run step. */
export function buildScope({ workflow, trigger, steps, now }: RunScopeInput): Record<string, any> {
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const vars: Record<string, string> = {}
  for (const [key, value] of Object.entries(workflow.variables ?? {})) vars[key] = renderTemplate(value, { trigger, vars: workflow.variables ?? {}, date, now: now.toISOString() })
  return {
    trigger,
    steps,
    vars,
    date,
    now: now.toISOString(),
    workflow: { id: workflow.id, name: workflow.name, description: workflow.description ?? '' },
  }
}

/** Whether an event payload matches an `event` trigger filter (exact-match subset on top-level string fields). */
export function eventMatches(trigger: Record<string, any>, name: string, payload: unknown): boolean {
  if (trigger?.kind !== 'event') return false
  if (trigger.event !== name) return false
  const filter = trigger.filter
  if (filter === undefined || filter === null) return true
  const record = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  for (const [key, expected] of Object.entries(filter)) {
    const actual = record[key]
    if (actual === undefined || actual === null) return false
    if (String(actual) !== String(expected)) return false
  }
  return true
}

export function summarizeRun(run: Record<string, any>) {
  return {
    runId: run.id,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? null,
    triggerKind: run.trigger?.kind ?? 'manual',
  }
}

/** Constant-time-ish string compare not needed here; redact nothing — workflow records never hold secrets. */
export function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}
