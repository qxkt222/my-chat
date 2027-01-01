/**
 * tests/migration/lib/checks.mjs — contract assertions for the W4 migration report
 * (design/02-data-migration.md §7.5 report shape, §8.1 D1–D6).
 *
 * Assertion strength: D1 coverage identity, D2 roundtrip identity and D5 secret accounting are
 * asserted strictly (no tolerance); helpers only normalise field-name spelling that the frozen
 * contract leaves open (dropped / rawArchived may be absent on rows that have none).
 */
import assert from 'node:assert/strict'

export const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** D1: per-entity coverage identity  srcCount == dstCount + rawArchived + dropped. */
export function coverageRows(report) {
  const rows = (report.entities ?? []).map(e => {
    const srcCount = num(e.srcCount)
    const dstCount = num(e.dstCount)
    const rawArchived = num(e.rawArchived)
    const dropped = num(e.dropped)
    const skipped = num(e.skipped)
    return {
      entity: e.entity,
      source: e.source,
      srcCount,
      dstCount,
      rawArchived,
      dropped,
      skipped,
      roundtripOk: e.roundtripOk,
      roundtripFail: e.roundtripFail,
      failures: e.failures ?? [],
      unaccounted: srcCount - (dstCount + rawArchived + dropped),
    }
  })
  return rows
}

export function coverageSummary(report) {
  const rows = coverageRows(report)
  const totals = rows.reduce(
    (acc, r) => {
      acc.srcCount += r.srcCount
      acc.dstCount += r.dstCount
      acc.rawArchived += r.rawArchived
      acc.dropped += r.dropped
      acc.unaccounted += r.unaccounted
      return acc
    },
    { srcCount: 0, dstCount: 0, rawArchived: 0, dropped: 0, unaccounted: 0 },
  )
  return { rows, totals }
}

/** Find an entity row by keyword in `entity` or `source` (case-insensitive substring). */
export function findRows(report, ...keywords) {
  const rows = coverageRows(report)
  return keywords.map(kw => {
    const lower = kw.toLowerCase()
    return rows.filter(r => String(r.entity ?? '').toLowerCase().includes(lower) || String(r.source ?? '').toLowerCase().includes(lower))
  })
}

/** Rows of structured (domain) entities: those that declare roundtrip accounting or have a domain-ish source. */
export function roundtripTotals(report) {
  const rows = (report.entities ?? []).filter(e => e.roundtripOk !== undefined || e.roundtripFail !== undefined)
  return rows.reduce(
    (acc, r) => {
      acc.entities.push(r.entity)
      acc.ok += num(r.roundtripOk)
      acc.fail += num(r.roundtripFail)
      if (num(r.roundtripFail) > 0 || (r.failures ?? []).length > 0) acc.bad.push(r.entity)
      return acc
    },
    { entities: [], ok: 0, fail: 0, bad: [] },
  )
}

/** Shared report status assertions. Returns {summary, totals}. */
export function assertReportComplete(report, { label = 'report' } = {}) {
  assert.ok(report && typeof report === 'object', `${label}: report.json exists and is an object`)
  assert.equal(report.v, 1, `${label}: v === 1`)
  assert.equal(report.status, 'complete', `${label}: status === 'complete' (got ${JSON.stringify(report.status)})`)
  assert.ok(typeof report.runId === 'string' && report.runId.length > 0, `${label}: runId present`)
  assert.ok(Array.isArray(report.entities) && report.entities.length >= 10, `${label}: entities[] present (got ${report.entities?.length})`)
  assert.deepEqual(report.failures ?? [], [], `${label}: report.failures empty`)
  assert.equal(report.secrets?.plaintextLeaks, 0, `${label}: secrets.plaintextLeaks === 0`)

  const summary = coverageSummary(report)
  const offenders = summary.rows.filter(r => r.unaccounted !== 0 || r.failures.length > 0)
  assert.deepEqual(
    offenders.map(r => ({ entity: r.entity, srcCount: r.srcCount, dstCount: r.dstCount, rawArchived: r.rawArchived, dropped: r.dropped, unaccounted: r.unaccounted, failures: r.failures })),
    [],
    `${label}: D1 — every entity row satisfies srcCount == dstCount + rawArchived + dropped and has no failures`,
  )
  assert.equal(summary.totals.unaccounted, 0, `${label}: D1 — unaccounted === 0`)
  if (report.unaccounted !== undefined) assert.equal(report.unaccounted, 0, `${label}: D1 — report.unaccounted === 0`)

  // W4-A merges the D1–D6 verdict into report.checks.{d1..d6}; every criterion must be ok for complete.
  if (report.checks !== undefined) {
    for (const d of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']) {
      assert.equal(report.checks[d]?.ok, true, `${label}: checks.${d}.ok === true (got ${JSON.stringify(report.checks[d])})`)
    }
    assert.equal(report.checks.d1?.unaccounted ?? 0, 0, `${label}: checks.d1.unaccounted === 0`)
    assert.equal(report.checks.d5?.leaks ?? 0, 0, `${label}: checks.d5.leaks === 0`)
    assert.equal(report.checks.d5?.mismatches ?? 0, 0, `${label}: checks.d5.mismatches === 0`)
    assert.equal(report.checks.d3?.mismatches ?? 0, 0, `${label}: checks.d3.mismatches === 0`)
  }
  const rt = roundtripTotals(report)
  assert.deepEqual(rt.bad, [], `${label}: D2 — no entity reports roundtrip failures`)
  assert.equal(rt.fail, 0, `${label}: D2 — roundtripFail === 0`)
  assert.ok(rt.ok > 0, `${label}: D2 — roundtripOk > 0 (structured records reconciled)`)
  return { summary, rt }
}

/** Node-side independent verify report (<v6>/migration/verify-node.json). */
export function assertVerifyNode(verify, { label = 'verify-node.json' } = {}) {
  assert.ok(verify && typeof verify === 'object', `${label}: exists and is an object`)
  assert.equal(verify.v, 1, `${label}: v === 1`)
  assert.equal(verify.status, 'ok', `${label}: status === 'ok' (got ${JSON.stringify(verify.status)})`)
  assert.deepEqual(verify.failures ?? [], [], `${label}: failures empty`)
  assert.ok(Array.isArray(verify.entities) && verify.entities.length > 0, `${label}: entities[] present`)
  const bad = (verify.entities ?? []).filter(e => num(e.roundtripFail) > 0 || (e.failures ?? []).length > 0)
  assert.deepEqual(bad.map(e => ({ entity: e.entity, roundtripFail: e.roundtripFail, failures: e.failures })), [], `${label}: no roundtrip failures`)
  const uncovered = (verify.entities ?? []).filter(e => num(e.srcCount) !== num(e.dstCount) + num(e.rawArchived) + num(e.dropped))
  assert.deepEqual(
    uncovered.map(e => ({ entity: e.entity, srcCount: e.srcCount, dstCount: e.dstCount, rawArchived: e.rawArchived, dropped: e.dropped })),
    [],
    `${label}: independent verify coverage identity holds`,
  )
  return verify
}

/** Build a compact human-readable table of report entities for diagnostics. */
export function entityTable(report) {
  const rows = coverageRows(report)
  const lines = rows.map(
    r =>
      `  ${String(r.entity).padEnd(24)} src=${r.srcCount} dst=${r.dstCount} raw=${r.rawArchived} drop=${r.dropped} skip=${r.skipped} rtOk=${r.roundtripOk ?? '-'} rtFail=${r.roundtripFail ?? '-'} unacc=${r.unaccounted}`,
  )
  return lines.join('\n')
}
