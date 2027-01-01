/**
 * Minimal, dependency-free RFC 5545 RRULE engine for recurring tasks (04-waves §5 W6-D: "RRULE 下一期生成").
 *
 * Supported: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, COUNT, UNTIL, BYDAY (plain weekday codes, meaningful
 * for WEEKLY), BYMONTHDAY (MONTHLY/YEARLY), BYMONTH (YEARLY), WKST, plus an optional DTSTART (the occurrence
 * anchor). Input forms: `FREQ=DAILY;INTERVAL=1`, a `RRULE:` prefix, or multi-line `DTSTART:...\nRRULE:...`.
 * All arithmetic is UTC wall-clock (the anchor's UTC time-of-day is preserved). Unknown keys are ignored;
 * a missing/invalid FREQ or bad numbers make `parseRRule` return null.
 */

export type RRuleFreq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'

export interface ParsedRRule {
  freq: RRuleFreq
  interval: number
  count: number | null
  until: number | null
  byDay: number[] | null // 0=MO … 6=SU
  byMonthDay: number[] | null
  byMonth: number[] | null // 1..12
  wkst: number // 0=MO … 6=SU
  dtstart: number | null
  text: string
}

const DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const
const DAY_MS = 86_400_000

/** JS getUTCDay() (0=SU..6=SA) → RFC weekday index (0=MO..6=SU). */
function rfcWeekday(jsDay: number): number {
  return (jsDay + 6) % 7
}

/** Parse `YYYYMMDD`, `YYYYMMDDTHHMMSS`, `YYYYMMDDTHHMMSSZ` or an ISO-8601 instant to epoch ms (UTC). */
export function parseRruleDate(raw: string): number | null {
  const value = String(raw ?? '').trim()
  if (value === '') return null
  let m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value)
  if (m !== null) {
    const [, y, mo, d, h = '00', mi = '00', s = '00'] = m
    const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s))
    return Number.isFinite(ms) ? ms : null
  }
  m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value)
  if (m === null) return null
  const [, y, mo, d, h = '00', mi = '00', s = '00', frac = '0', zone] = m
  let ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(frac.padEnd(3, '0')))
  if (zone !== undefined && zone !== null && zone !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1
    const digits = zone.replace(/[+-]/, '').replace(':', '')
    const offsetMin = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))
    ms -= sign * offsetMin * 60_000
  }
  return Number.isFinite(ms) ? ms : null
}

export function parseRRule(input: string): ParsedRRule | null {
  if (typeof input !== 'string') return null
  const text = input.trim()
  if (text === '') return null
  let rulePart = ''
  let dtstart: number | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    if (/^DTSTART[:;=]/i.test(line)) {
      const value = line.replace(/^DTSTART[:;=]\s*/i, '')
      const parsed = parseRruleDate(value)
      if (parsed === null) return null
      dtstart = parsed
      continue
    }
    const body = line.replace(/^RRULE[:;=]\s*/i, '')
    rulePart = rulePart === '' ? body : `${rulePart};${body}`
  }
  if (rulePart === '') return null
  const parts: Record<string, string> = {}
  for (const piece of rulePart.split(';')) {
    const trimmed = piece.trim()
    if (trimmed === '') continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) return null
    parts[trimmed.slice(0, eq).trim().toUpperCase()] = trimmed.slice(eq + 1).trim()
  }
  const freq = (parts.FREQ ?? '').toUpperCase() as RRuleFreq
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null
  const intOf = (key: string, min: number, max: number, fallback: number | null): number | null | undefined => {
    if (parts[key] === undefined) return fallback
    if (!/^\d+$/.test(parts[key]!)) return undefined
    const n = Number(parts[key])
    if (!Number.isSafeInteger(n) || n < min || n > max) return undefined
    return n
  }
  const interval = intOf('INTERVAL', 1, 10_000, 1)
  if (interval === undefined || interval === null) return null
  const count = intOf('COUNT', 1, 1_000_000, null)
  if (count === undefined) return null
  let until: number | null = null
  if (parts.UNTIL !== undefined) {
    until = parseRruleDate(parts.UNTIL)
    if (until === null) return null
  }
  let byDay: number[] | null = null
  if (parts.BYDAY !== undefined) {
    const days: number[] = []
    for (const code of parts.BYDAY.toUpperCase().split(',')) {
      const idx = DAY_CODES.indexOf(code.trim() as (typeof DAY_CODES)[number])
      if (idx < 0) return null
      if (!days.includes(idx)) days.push(idx)
    }
    days.sort((a, b) => a - b)
    byDay = days.length > 0 ? days : null
  }
  let byMonthDay: number[] | null = null
  if (parts.BYMONTHDAY !== undefined) {
    const days: number[] = []
    for (const piece of parts.BYMONTHDAY.split(',')) {
      if (!/^-?\d+$/.test(piece.trim())) return null
      const n = Number(piece.trim())
      if (n === 0 || n < -31 || n > 31) return null
      if (!days.includes(n)) days.push(n)
    }
    byMonthDay = days.length > 0 ? days : null
  }
  let byMonth: number[] | null = null
  if (parts.BYMONTH !== undefined) {
    const months: number[] = []
    for (const piece of parts.BYMONTH.split(',')) {
      if (!/^\d+$/.test(piece.trim())) return null
      const n = Number(piece.trim())
      if (n < 1 || n > 12) return null
      if (!months.includes(n)) months.push(n)
    }
    months.sort((a, b) => a - b)
    byMonth = months.length > 0 ? months : null
  }
  let wkst = 0
  if (parts.WKST !== undefined) {
    const idx = DAY_CODES.indexOf(parts.WKST.toUpperCase() as (typeof DAY_CODES)[number])
    if (idx < 0) return null
    wkst = idx
  }
  return { freq, interval, count, until, byDay, byMonthDay, byMonth, wkst, dtstart, text }
}

export interface NextOccurrenceOptions {
  /** Occurrence anchor (COUNT is counted from here). Defaults to DTSTART, else `after`. */
  anchor?: string | number | Date | null
  /** Number of occurrences already consumed at the anchor (they count toward COUNT but are never returned). */
  skip?: number
  /** Hard cap on generated occurrences (default 20000). */
  maxIterations?: number
}

function toMs(value: string | number | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
}

/** Resolve the local day-of-month spec (positive or negative like -1 = last day). */
function resolveMonthDay(year: number, monthIndex: number, spec: number): number | null {
  const dim = daysInMonth(year, monthIndex)
  const day = spec > 0 ? spec : dim + 1 + spec
  return day >= 1 && day <= dim ? day : null
}

/**
 * Generate occurrence instants (epoch ms) in ascending order starting at `anchorMs` (inclusive), for at most
 * `maxIterations` steps OR until `count` occurrences were produced. Yields via callback for early exit.
 */
function enumerate(rule: ParsedRRule, anchorMs: number, maxIterations: number, skip: number, visit: (ms: number) => boolean): void {
  const anchor = new Date(anchorMs)
  const hour = anchor.getUTCHours()
  const minute = anchor.getUTCMinutes()
  const second = anchor.getUTCSeconds()
  const milli = anchor.getUTCMilliseconds()
  const timeOfDay = ((hour * 60 + minute) * 60 + second) * 1000 + milli
  let produced = 0
  let steps = 0
  const emit = (ms: number): boolean => {
    produced += 1
    // COUNT is exhausted as soon as an occurrence beyond COUNT is reached (skipped history counts toward COUNT).
    if (rule.count !== null && produced > rule.count) return true
    if (produced <= skip) return false
    if (visit(ms)) return true
    return false
  }
  if (rule.freq === 'DAILY') {
    let k = 0
    while (steps < maxIterations) {
      steps += 1
      const dayStart = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate()) + k * rule.interval * DAY_MS
      const ms = dayStart + timeOfDay
      k += 1
      if (rule.until !== null && ms > rule.until) return
      if (emit(ms)) return
    }
    return
  }
  if (rule.freq === 'WEEKLY') {
    const rawDays = rule.byDay !== null ? rule.byDay : [rfcWeekday(anchor.getUTCDay())]
    // Emit within a week in WKST-relative order so candidates stay ascending for any WKST.
    const days = [...rawDays].sort((a, b) => ((a - rule.wkst + 7) % 7) - ((b - rule.wkst + 7) % 7))
    // Start of the anchor's week under WKST.
    const anchorDay = rfcWeekday(anchor.getUTCDay())
    const offsetInWeek = (anchorDay - rule.wkst + 7) % 7
    const week0 = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate()) - offsetInWeek * DAY_MS
    let w = 0
    while (steps < maxIterations) {
      for (const day of days) {
        steps += 1
        if (steps > maxIterations) return
        const dayOffset = (day - rule.wkst + 7) % 7
        const ms = week0 + (w * rule.interval * 7 + dayOffset) * DAY_MS + timeOfDay
        if (ms < anchorMs) continue
        if (rule.until !== null && ms > rule.until) return
        if (emit(ms)) return
      }
      w += 1
      if (rule.count === null && w > 4000) return
    }
    return
  }
  if (rule.freq === 'MONTHLY') {
    const daySpecs = rule.byMonthDay !== null ? [...rule.byMonthDay].sort((a, b) => a - b) : [anchor.getUTCDate()]
    let k = 0
    while (steps < maxIterations) {
      const total = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + k * rule.interval
      const year = Math.floor(total / 12)
      const monthIndex = total - year * 12
      k += 1
      for (const spec of daySpecs) {
        const day = resolveMonthDay(year, monthIndex, spec)
        if (day === null) continue
        steps += 1
        const ms = Date.UTC(year, monthIndex, day) + timeOfDay
        if (ms < anchorMs) continue
        if (rule.until !== null && ms > rule.until) return
        if (emit(ms)) return
      }
      if (k > 6000) return
    }
    return
  }
  // YEARLY
  const months = rule.byMonth !== null ? rule.byMonth : [anchor.getUTCMonth() + 1]
  const daySpecs = rule.byMonthDay !== null ? [...rule.byMonthDay].sort((a, b) => a - b) : [anchor.getUTCDate()]
  let k = 0
  while (steps < maxIterations) {
    const year = anchor.getUTCFullYear() + k * rule.interval
    k += 1
    for (const month of months) {
      for (const spec of daySpecs) {
        const day = resolveMonthDay(year, month - 1, spec)
        if (day === null) continue
        steps += 1
        const ms = Date.UTC(year, month - 1, day) + timeOfDay
        if (ms < anchorMs) continue
        if (rule.until !== null && ms > rule.until) return
        if (emit(ms)) return
      }
    }
    if (k > 400) return
  }
}

/**
 * First occurrence strictly after `after`.
 *  - anchor = DTSTART, else `options.anchor`, else `after` itself (the anchor occurrence counts as #1 for COUNT);
 *  - the first `options.skip` occurrences (already consumed by earlier completions) count toward COUNT but are
 *    never returned; occurrences <= `after` are skipped but still counted toward COUNT;
 *  - occurrences beyond UNTIL or after COUNT are exhausted → null.
 * Returns an ISO-8601 UTC string, or null.
 */
export function nextOccurrence(rrule: string | null | undefined, after: string | number | Date, options: NextOccurrenceOptions = {}): string | null {
  if (typeof rrule !== 'string' || rrule.trim() === '') return null
  const rule = parseRRule(rrule)
  if (rule === null) return null
  const afterMs = toMs(after)
  if (afterMs === null) return null
  let anchorMs: number | null = rule.dtstart
  if (anchorMs === null) {
    const explicit = toMs(options.anchor ?? null)
    anchorMs = explicit !== null ? explicit : afterMs
  }
  let found: number | null = null
  const skip = Number.isFinite(Number(options.skip)) ? Math.max(0, Math.trunc(Number(options.skip))) : 0
  enumerate(rule, anchorMs, options.maxIterations ?? 20_000, skip, ms => {
    if (ms > afterMs) {
      found = ms
      return true
    }
    return false
  })
  return found === null ? null : new Date(found).toISOString()
}

/** Whether `input` parses as a supported RRULE (used to validate task input). */
export function isValidRRule(input: unknown): boolean {
  return typeof input === 'string' && input.trim() !== '' && parseRRule(input) !== null
}

/** Expand at most `limit` occurrences strictly after `after` (for previews / tests). */
export function expandOccurrences(rrule: string, after: string | number | Date, limit = 5, options: NextOccurrenceOptions = {}): string[] {
  const out: string[] = []
  let cursor: string | number | Date = after
  for (let i = 0; i < limit; i += 1) {
    const next = nextOccurrence(rrule, cursor, options)
    if (next === null) break
    out.push(next)
    cursor = next
  }
  return out
}
