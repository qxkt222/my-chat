/**
 * tests/migration/index.js — directory entry so `node --test tests/migration/` works on Node 22 Windows.
 *
 * Node 22 positional test args are file paths/globs; a bare directory is resolved as a module
 * (package.json/index.js), which is why this file exists: it imports every *.test.mjs so the
 * frozen W4 acceptance command `node --test tests/migration/` runs the whole migration suite.
 *
 * Alternate forms (file-parallel, recommended for faster runs):
 *   node --test "tests/migration/*.test.mjs"
 *   node tests/migration/run.mjs
 *   node --test tests/migration/fixtures.test.mjs        # one file (no Rust needed)
 */
import './fixtures.test.mjs'
import './migration-cli-contract.test.mjs'
import './migration-e2e.test.mjs'
import './migration-idempotent-resume.test.mjs'
import './migration-rollback-fingerprint.test.mjs'
import './migration-preflight-guards.test.mjs'
if (process.env.MYCHAT_RUN_PERF === '1') {
  await import('./migration-perf.test.mjs')
}
