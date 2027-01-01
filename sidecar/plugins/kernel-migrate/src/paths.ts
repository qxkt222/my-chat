/** Path resolution + guards (00-FREEZE §2.2 / C1): derived from `--new-root <v6>`; `~/.dsh` and the old root are never written. */
import { homedir } from 'node:os'
import path from 'node:path'

export interface MigratePaths {
  oldRoot: string
  newRoot: string
  dshHome: string
  dataRoot: string
  sessionsRoot: string
  attachmentsRoot: string
  skillsRoot: string
  filesRoot: string
  /**
   * `<v6>/workspace`: the standard app workspace. Same path as Rust `paths.rs::workspace_dir()` (the
   * DSH sidecar's process cwd, spawn_sidecar) and the migrated session header `cwd`.
   */
  workspaceRoot: string
  migRoot: string
  stagingDir: string
  ledgerDir: string
  progressFile: string
  reportFile: string
  verifyFile: string
  stateFile: string
  lockFile: string
  derivedDir: string
}

export class FatalMigrationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'FatalMigrationError'
  }
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const r = path.resolve(p)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  return norm(a) === norm(b)
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function resolvePaths(input: { oldRoot: string; newRoot: string; env?: Record<string, string | undefined> }): MigratePaths {
  const env = input.env ?? process.env
  if (typeof input.oldRoot !== 'string' || input.oldRoot.trim() === '') throw new FatalMigrationError('args', '--old-root is required')
  if (typeof input.newRoot !== 'string' || input.newRoot.trim() === '') throw new FatalMigrationError('args', '--new-root is required')
  const oldRoot = path.resolve(input.oldRoot)
  const newRoot = path.resolve(input.newRoot)
  if (samePath(oldRoot, newRoot)) throw new FatalMigrationError('args', '--new-root must differ from --old-root')
  if (isInside(newRoot, oldRoot)) throw new FatalMigrationError('args', '--old-root must not live inside --new-root')

  const dshHome = path.join(newRoot, 'dsh-home')
  const userDsh = path.join(homedir(), '.dsh')
  if (samePath(newRoot, userDsh) || samePath(dshHome, userDsh) || isInside(userDsh, dshHome) || isInside(newRoot, userDsh)) {
    throw new FatalMigrationError('args', 'refusing to use the user ~/.dsh directory (DSH_HOME must be <v6>/dsh-home)')
  }
  if (env.DSH_HOME !== undefined && env.DSH_HOME.trim() !== '' && !samePath(env.DSH_HOME, dshHome)) {
    throw new FatalMigrationError('args', 'DSH_HOME must be <new-root>/dsh-home for a migration run')
  }
  const migRoot = path.join(newRoot, 'migration')
  if (env.MYCHAT_MIGRATION_DIR !== undefined && env.MYCHAT_MIGRATION_DIR.trim() !== '' && !samePath(env.MYCHAT_MIGRATION_DIR, migRoot)) {
    throw new FatalMigrationError('args', 'MYCHAT_MIGRATION_DIR must be <new-root>/migration for a migration run')
  }
  const stagingDir = path.join(migRoot, 'staging')
  return {
    oldRoot,
    newRoot,
    dshHome,
    dataRoot: path.join(dshHome, 'data'),
    sessionsRoot: path.join(dshHome, 'sessions'),
    attachmentsRoot: path.join(dshHome, 'attachments'),
    skillsRoot: path.join(dshHome, 'skills'),
    filesRoot: path.join(newRoot, 'files'),
    workspaceRoot: path.join(newRoot, 'workspace'),
    migRoot,
    stagingDir,
    ledgerDir: path.join(migRoot, 'ledger'),
    progressFile: path.join(migRoot, 'progress.json'),
    reportFile: path.join(migRoot, 'report.json'),
    verifyFile: path.join(migRoot, 'verify-node.json'),
    stateFile: path.join(migRoot, 'state.json'),
    lockFile: path.join(migRoot, 'lock'),
    derivedDir: path.join(migRoot, 'derived'),
  }
}
