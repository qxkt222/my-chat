/**
 * @mychat/kernel-overlay — bundle row `kernel-overlay` (00-FREEZE R19).
 *
 * The home-level overlay `$DSH_HOME/cordis.patch.yml` is compiled BEFORE sidecar start by
 * `lib/cli.js --home <DSH_HOME> --data-root <v6>` (invoked by the Rust supervisor and by
 * `kernel.configChanged`), so this in-kernel row has no behaviour of its own: mounting it keeps
 * the kernel bundle row set closed. The compiler lives in ./overlay.ts and ./cli.ts.
 */
export const name = 'kernel-overlay'

export function apply(_ctx: unknown, _config: unknown): void {
  // Intentionally empty: the overlay is generated pre-start by lib/cli.js.
}
