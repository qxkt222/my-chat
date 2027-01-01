/**
 * Register Remote method markers on a prototype without decorators.
 *
 * DSH's typert-protocol stores `@Remote` markers as a versioned descriptor on the class prototype
 * (key `@deepseek-ai/dsh-typert-protocol/remote-methods`). esbuild does not transform TC39 decorators,
 * so my-chat kernel packages write the identical descriptor directly (see `@Remote` in
 * @deepseek-ai/dsh-typert-protocol/src/index.ts, function `mark`). The DSH API gateway discovers these
 * markers in SRC mode (no generated `./typert` artifact needed) and derives wire parameter names from
 * the method signature — keep parameters plain identifiers (no defaults/destructuring/rest).
 */
export interface RemoteMethodMarker {
  readonly method: string
  readonly exportName?: string
  readonly mode?: 'stream'
  readonly invocation: { readonly kind: 'direct' }
}

export function markRemoteMethods(prototype: object, methods: readonly RemoteMethodMarker[]): void {
  const frozen = Object.freeze(methods.map(m => ({
    ...(m.exportName === undefined || m.exportName === m.method ? {} : { exportName: m.exportName }),
    ...(m.mode === undefined ? {} : { mode: m.mode }),
    method: m.method,
    invocation: Object.freeze({ ...m.invocation }),
  })))
  Object.defineProperty(prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
    configurable: true,
    value: Object.freeze({ version: 1, methods: frozen }),
  })
}
