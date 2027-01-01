/**
 * Session scope resolution and host/directory authorization for workspace file and directory RPCs.
 * This module is the sole backend location that reads `workingDirectory.host(session)`,
 * `workingDirectoryHost`, and `sandboxPolicy` for workspace scope authorization.
 * @module @deepseek-ai/dsh-api-workspace-files/scope-auth
 */
var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { posix, win32 } from 'node:path';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { workspaceDescent } from './descent.js';
/** The byte no path or text page may carry. */
export const NUL = String.fromCharCode(0);
/** Refuse a wire path that is not absolute in POSIX, Windows drive, or UNC syntax, or that carries a NUL byte. */
function assertAbsolutePath(path, name) {
    const absolute = path.startsWith('/') || path.startsWith('\\\\') || /^[A-Za-z]:[/\\]/u.test(path);
    if (!absolute || path.includes(NUL)) {
        throw new RemoteError('gateway/bad-request', `${name} must be an absolute path`, {});
    }
}
/** Bind a resolved local root, or the execution host's own directory when one is recorded. */
function rootBinding(localRoot, host) {
    if (host == null)
        return { host: { kind: 'local' }, rootDir: localRoot };
    return { host: { kind: 'exec-host', id: host.id }, rootDir: host.cwd };
}
function verifiedSnapshot(snapshot, eventCount) {
    return ['workingDirectory', 'workingDirectoryHost'].every((key) => {
        const meta = snapshot.meta[key];
        return Object.hasOwn(snapshot.values, key) && meta?.error !== true && (meta?.seq ?? snapshot.asOfSeq) >= eventCount - 1;
    });
}
/**
 * Resolve a Session's authoritative execution host and workspace root without activating an Agent.
 * Live Sessions read `sandboxPolicy` and `workingDirectory.host(live)`; stored Sessions trust the
 * projection cache only when `eventCount` is present and both `workingDirectory` and
 * `workingDirectoryHost` cover all stored events, otherwise lease a revision-checked
 * Session observation, and reject with `workspace-file/host-unavailable` when authority cannot be verified.
 */
async function sessionRootOf(ctx, sessionId, signal) {
    const live = ctx.get('sessions')?.get(sessionId);
    if (live !== undefined) {
        const workspaceRoot = ctx.sandboxPolicy.resolve({ session: live }).workspaceRoot;
        const workingDirectory = ctx.get('workingDirectory');
        if (workingDirectory !== undefined)
            return rootBinding(workspaceRoot, workingDirectory.host(live));
        if (live.seq === 0)
            return rootBinding(workspaceRoot, null);
        throw unverifiedHost();
    }
    const stored = await ctx.get('sessionPersistence')?.stat(sessionId, signal === undefined ? undefined : { signal });
    if (stored === undefined)
        return undefined;
    const fallbackRoot = stored.header.cwd ?? ctx.sandboxPolicy.workspaceRoot;
    if (stored.eventCount === 0)
        return rootBinding(fallbackRoot, null);
    if (stored.eventCount !== undefined) {
        const cached = ctx.get('sessionProjections')?.getProjectionsFromCache(stored.header, ['workingDirectory', 'workingDirectoryHost']);
        if (cached !== undefined && verifiedSnapshot(cached, stored.eventCount)) {
            return rootBinding(cached.values.workingDirectory ?? fallbackRoot, cached.values.workingDirectoryHost);
        }
    }
    const query = ctx.get('sessionQuery');
    if (query !== undefined) {
        try {
            const env_1 = { stack: [], error: void 0, hasError: false };
            try {
                const observation = __addDisposableResource(env_1, await query.observeSession(sessionId, signal === undefined ? {} : { signal }), false);
                const snapshot = observation.projections;
                if (snapshot !== undefined && verifiedSnapshot(snapshot, observation.cursor + 1)) {
                    const root = snapshot.values.workingDirectory ?? observation.header.cwd ?? ctx.sandboxPolicy.workspaceRoot;
                    return rootBinding(root, snapshot.values.workingDirectoryHost);
                }
            }
            catch (e_1) {
                env_1.error = e_1;
                env_1.hasError = true;
            }
            finally {
                __disposeResources(env_1);
            }
        }
        catch (error) {
            if (signal?.aborted)
                throw error;
            // An unreadable observation cannot grant either local or remote access.
        }
    }
    throw unverifiedHost();
}
function unverifiedHost() {
    return new RemoteError('workspace-file/host-unavailable', 'Session execution host could not be verified', {});
}
/** Whether a root binding belongs to the requested hostId (`undefined` for local). */
function matchesHost(host, hostId) {
    return hostId === undefined ? host.kind === 'local' : host.kind === 'exec-host' && host.id === hostId;
}
/** Verify `location.hostId` and `location.path`, returning the matched host and its authorized roots. */
function matchAuthorizedHost(scope, location, pathField) {
    const { hostId } = location;
    if (hostId !== undefined && (hostId.length === 0 || hostId.includes(NUL))) {
        throw new RemoteError('gateway/bad-request', 'hostId must be a non-empty string when provided', {});
    }
    const matched = scope.roots.filter(binding => matchesHost(binding.host, hostId));
    const first = matched[0];
    if (first === undefined) {
        throw new RemoteError('workspace-file/host-not-authorized', hostId === undefined
            ? 'Local host is not authorized for this Session'
            : `Execution host "${hostId}" is not authorized for this Session`, hostId === undefined ? {} : { host: hostId });
    }
    assertAbsolutePath(location.path, pathField);
    return { host: first.host, rootDirs: matched.map(binding => binding.rootDir) };
}
/**
 * `/`-joined path of `targetPath` below `rootPath`, compared in the path syntax of the host that resolved both.
 * Empty for the root; undefined outside it or when `rootPath` is not absolute.
 */
function relativeWorkspacePath(rootPath, targetPath) {
    const paths = rootPath.startsWith('/') ? posix : win32;
    if (!paths.isAbsolute(rootPath))
        return undefined;
    const rel = paths.relative(rootPath, targetPath);
    if (rel === '..' || rel.startsWith(`..${paths.sep}`) || paths.isAbsolute(rel))
        return undefined;
    return rel.split(paths.sep).join('/');
}
/**
 * Verify `target` lies inside at least one resolved authorized root (or descends from it via symlink)
 * and return its workspace path. Nested roots resolve to the most specific one, whose path is shortest.
 */
function confineTargetToRoots(fs, roots, target, requestedPath) {
    const targetPath = fs.processPath(target);
    let best;
    for (const root of roots) {
        const workspacePath = relativeWorkspacePath(fs.processPath(root), targetPath)
            ?? workspaceDescent(root.displayPath, target.displayPath);
        if (workspacePath !== undefined && (best === undefined || workspacePath.length < best.length)) {
            best = workspacePath;
        }
    }
    if (best === undefined) {
        throw new RemoteError('workspace-file/outside-workspace', `"${requestedPath}" is outside the workspace`, { path: requestedPath });
    }
    return best;
}
async function authorizeDirectory(scope, location, options) {
    const { host, rootDirs } = matchAuthorizedHost(scope, location, 'path');
    const { fs, signal } = options;
    const target = options.target ?? await fs.resolve(location.path, { signal });
    const roots = [];
    for (const rootDir of rootDirs) {
        roots.push(await fs.resolve(rootDir, { signal }));
    }
    const workspacePath = confineTargetToRoots(fs, roots, target, location.path);
    return { host, target, workspacePath };
}
export function authorizeLocation(scope, location, pathFieldOrOptions = 'path') {
    if (typeof pathFieldOrOptions === 'string') {
        return matchAuthorizedHost(scope, location, pathFieldOrOptions).host;
    }
    return authorizeDirectory(scope, location, pathFieldOrOptions);
}
/**
 * Lookup resolver for `workspaceFileScope`.
 * Verifies the Session exists (live or cold) and resolves its authorized `(host, rootDir)` bindings.
 * @param ctx - Host context carrying Session, sandbox policy, and optional working-directory services.
 * @param sessionId - Wire Session identity.
 * @param signal - Optional cancellation for cold-Session reads.
 * @returns The authorized Session scope, or `undefined` when no live or stored Session exists.
 */
export async function resolveWorkspaceFileScope(ctx, sessionId, signal) {
    const root = await sessionRootOf(ctx, sessionId, signal);
    return root === undefined ? undefined : { sessionId, roots: [root] };
}
//# sourceMappingURL=scope-auth.js.map