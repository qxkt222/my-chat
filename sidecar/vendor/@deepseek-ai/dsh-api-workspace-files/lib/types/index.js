/**
 * Exposes read-only workspace previews, listings, searches and changes over local or remote
 * execution hosts. Every RPC resolves the Session's authorized `(host, rootDir)` bindings through
 * the single `workspaceFileScope` lookup and addresses files or directories via `WorkspaceLocation`.
 * Single-file operations require an authorized host and absolute path (except `readBytes` with an
 * absolute `baseFile`); directory operations also confine `location.path` to the authorized roots on
 * that host.
 * @see [Addressing and paths](../README.md#addressing-and-paths)
 */
var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { posix, win32 } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { ExecHostFiles } from '@deepseek-ai/dsh-fs-exec-host';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { WorkspaceChangeFeed } from './changes.js';
import { DesktopFiles } from './desktop-files.js';
import { authorizeLocation, NUL, resolveWorkspaceFileScope, } from './scope-auth.js';
import { execHostSearchResultSchema, execHostWorkspaceSearch, searchWorkspace, searchWorkspaceRemote, } from './search.js';
/** Refuse anything the wire schema admits as a number but a window cannot use: only safe integers index a file. */
function integerAtLeast(value, min, name) {
    if (!Number.isSafeInteger(value) || value < min) {
        throw new RemoteError('gateway/bad-request', `${name} must be a safe integer of at least ${min}`, {});
    }
    return value;
}
/**
 * Cut lines `offset` through `offset + limit - 1` from decoded chunks, stopping
 * at the first character past the page so the rest of the file is never read.
 * Lines before the page are counted, not kept, and the page is refused the
 * moment its bytes exceed `maxBytes`, so one giant line cannot grow memory past
 * the cap either.
 */
async function cutPage(chunks, offset, limit, maxBytes, path) {
    const last = offset + limit - 1;
    const lines = [];
    let current = '';
    let bytes = 0;
    let lineNumber = 1;
    const admit = (size) => {
        bytes += size;
        if (bytes > maxBytes) {
            throw new RemoteError('workspace-file/too-large', `lines ${offset}-${last} of "${path}" exceed the ${maxBytes} byte cap`, { path, limit: maxBytes });
        }
    };
    const complete = () => {
        if (lines.length > 0)
            admit(1);
        lines.push(current);
        current = '';
    };
    for await (const chunk of chunks) {
        let position = 0;
        while (position < chunk.length) {
            if (lineNumber > last)
                return { text: lines.join('\n'), lines: lines.length, eof: false };
            const newline = chunk.indexOf('\n', position);
            const segment = newline === -1 ? chunk.slice(position) : chunk.slice(position, newline);
            if (lineNumber >= offset) {
                admit(Buffer.byteLength(segment, 'utf8'));
                current += segment;
            }
            if (newline === -1)
                break;
            if (lineNumber >= offset)
                complete();
            lineNumber += 1;
            position = newline + 1;
        }
    }
    // Only an in-page line can be pending here: earlier lines were never kept,
    // and a character past the page returned above.
    if (current.length > 0)
        complete();
    return { text: lines.join('\n'), lines: lines.length, eof: true };
}
/** Strip the resolved child target: the wire carries names and metadata only. */
function directoryEntry(child) {
    return {
        name: child.name,
        type: child.type,
        ...child.size === undefined ? {} : { size: child.size },
    };
}
/** Host Remote file reads and workspace directory observations over local or remote execution hosts. */
let WorkspaceFiles = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _read_decorators;
    let _readBytes_decorators;
    let _stat_decorators;
    let _changes_decorators;
    let _list_decorators;
    let _search_decorators;
    return class WorkspaceFiles extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _read_decorators = [Remote];
            _readBytes_decorators = [Remote];
            _stat_decorators = [Remote];
            _changes_decorators = [Remote({ mode: 'stream' })];
            _list_decorators = [Remote];
            _search_decorators = [Remote];
            __esDecorate(this, null, _read_decorators, { kind: "method", name: "read", static: false, private: false, access: { has: obj => "read" in obj, get: obj => obj.read }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _readBytes_decorators, { kind: "method", name: "readBytes", static: false, private: false, access: { has: obj => "readBytes" in obj, get: obj => obj.readBytes }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _stat_decorators, { kind: "method", name: "stat", static: false, private: false, access: { has: obj => "stat" in obj, get: obj => obj.stat }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _changes_decorators, { kind: "method", name: "changes", static: false, private: false, access: { has: obj => "changes" in obj, get: obj => obj.changes }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _list_decorators, { kind: "method", name: "list", static: false, private: false, access: { has: obj => "list" in obj, get: obj => obj.list }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _search_decorators, { kind: "method", name: "search", static: false, private: false, access: { has: obj => "search" in obj, get: obj => obj.search }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        config = __runInitializers(this, _instanceExtraInitializers);
        static inject = ['fs', 'sandboxPolicy', 'sessions', 'typert'];
        static Config = z.object({
            nativeOpen: z.boolean(),
            maxBytes: z.number().step(1).min(1).default(2 * 1024 * 1024),
            maxFileBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER - 1).default(32 * 1024 * 1024),
            maxLines: z.number().step(1).min(1).default(5000),
            maxEntries: z.number().step(1).min(1).default(2000),
            search: z.object({
                maxResults: z.number().step(1).min(1).default(512),
                maxEntries: z.number().step(1).min(1).default(100000),
                graceMs: z.number().step(1).min(1).max(2147483647).default(3000),
                timeoutMs: z.number().step(1).min(1).max(2147483647).default(30000),
                stderrMaxBytes: z.number().step(1).min(1).default(65536),
            }),
        });
        feed;
        execHost;
        /**
         * @param ctx - Host context carrying the filesystem, Session store, and Typert registry.
         * @param config - deployment caps on one page, one listing, or one search, and the desktop-opener override.
         */
        constructor(ctx, config) {
            super(ctx, 'workspaceFiles');
            this.config = config;
            ctx.plugin(DesktopFiles, config);
            this.feed = new WorkspaceChangeFeed(ctx);
            ctx.inject(['execHosts'], (scope) => {
                this.execHost = {
                    execHosts: scope.execHosts,
                    files: new ExecHostFiles(scope.execHosts),
                    search: scope.execHosts.define(execHostWorkspaceSearch, { result: execHostSearchResultSchema }),
                };
                scope.effect(() => () => { this.execHost = undefined; }, 'workspace-files: exec-host files');
            });
            ctx.inject(['sessions', 'typert'], (scope) => {
                scope.typert.lookups.register('workspaceFileScope', {
                    parameter: 'workspaceFileScope',
                    wire: 'workspaceFileScopeId',
                    resource: 'session',
                    hostTypeSymbol: '@deepseek-ai/dsh-api-workspace-files#WorkspaceFileScope',
                    wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
                    resolve: sessionId => resolveWorkspaceFileScope(scope, sessionId),
                });
            });
        }
        /**
         * Resolve the authorized scope other Host services use to open files of one Session.
         * @param sessionId - Session identity.
         * @param signal - cancellation for cold-Session reads.
         * @returns the authorized scope, or undefined when no live or stored Session has that identity.
         */
        scopeOf(sessionId, signal) {
            return resolveWorkspaceFileScope(this.ctx, sessionId, signal);
        }
        /**
         * Read one page of lines from a UTF-8 file readable by the authorized host's filesystem.
         * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
         * @param location - target host and absolute file path.
         * @param range - the line window; omitted fields take the page defaults.
         * @param signal - caller cancellation.
         * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
         */
        async read(workspaceFileScope, location, range, signal) {
            const { offset, limit } = this.resolvePage(range);
            return this.withAuthorizedFile(workspaceFileScope, location, async (access) => {
                const { target, info } = await this.locateFile(access, location.path, signal);
                const page = await this.cutPage(access, target, offset, limit, signal, location.path);
                if (page.text.includes(NUL)) {
                    throw new RemoteError('workspace-file/not-text', `"${location.path}" contains NUL bytes`, { path: location.path });
                }
                return { ...this.statOf(access, target, info), offset, text: page.text, lines: page.lines, eof: page.eof };
            });
        }
        /**
         * Read a complete regular file or one byte range without text decoding.
         * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
         * @param location - target host and absolute file path, or path relative to `options.baseFile`'s directory.
         * @param options - optional absolute `baseFile` and byte range; without a range the complete-file cap applies.
         * @param signal - caller cancellation.
         * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
         */
        async readBytes(workspaceFileScope, location, options, signal) {
            const window = options.range === undefined ? undefined : this.resolveWindow(options.range, location.path);
            const targetLocation = options.baseFile === undefined ? location : { ...location, path: options.baseFile };
            const pathField = options.baseFile === undefined ? 'path' : 'baseFile';
            return this.withAuthorizedFile(workspaceFileScope, targetLocation, async (access) => {
                const resolved = options.baseFile === undefined
                    ? location.path
                    : await this.relativePath(access, options.baseFile, location.path, signal);
                const { target, info } = await this.locateFile(access, resolved, signal);
                if (window !== undefined) {
                    const { offset, length } = window;
                    const data = await access.fs.readByteRange(target, window, signal).catch((cause) => {
                        if (hasErrorCode(cause, 'FS_TOO_LARGE')) {
                            const limit = effectiveCap(this.config.maxBytes, access);
                            throw new RemoteError('workspace-file/too-large', `${length} bytes of "${location.path}" exceed the ${limit} byte cap`, { path: location.path, limit }, { cause });
                        }
                        throw cause;
                    });
                    const eof = info.size === undefined ? data.length < length : offset + data.length >= info.size;
                    return { ...this.statOf(access, target, info), offset, data, eof };
                }
                const limit = this.config.maxFileBytes;
                const data = await access.fs.readBytes(target, signal, limit).catch((cause) => {
                    if (hasErrorCode(cause, 'FS_TOO_LARGE')) {
                        const reported = effectiveCap(limit, access);
                        throw new RemoteError('workspace-file/too-large', `"${location.path}" exceeds the ${reported} byte full-file cap`, { path: location.path, limit: reported }, { cause });
                    }
                    throw cause;
                });
                return { ...this.statOf(access, target, info), offset: 0, data, eof: true };
            }, pathField);
        }
        /**
         * Report one regular file's identity, version, and size without its content.
         * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
         * @param location - target host and absolute file path.
         * @param signal - caller cancellation.
         * @returns the file's absolute path, current version, and byte size.
         */
        async stat(workspaceFileScope, location, signal) {
            return this.withAuthorizedFile(workspaceFileScope, location, async (access) => {
                const { target, info } = await this.locateFile(access, location.path, signal);
                return this.statOf(access, target, info);
            });
        }
        /**
         * Watch one file or a directory's direct entries on an authorized host.
         * Files use the backend's read authority; a directory passes the same workspace containment check as `list`.
         * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
         * @param location - target host and absolute path; Host metadata determines whether it is a file or directory.
         * @param signal - generation cancellation.
         * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
         * @throws RemoteError when watching is unavailable, the host is not authorized, the path is not absolute,
         *   or a directory neither resolves inside an authorized root nor descends from one.
         */
        async *changes(workspaceFileScope, location, signal) {
            const host = authorizeLocation(workspaceFileScope, location);
            if (host.kind === 'exec-host') {
                throw new RemoteError('workspace-file/watch-unsupported', 'Watching files or directories on a remote execution host is not supported', { path: location.path });
            }
            yield* this.feed.follow(workspaceFileScope, location, signal);
        }
        /**
         * List the direct children of one directory confined to the Session's authorized roots on
         * `location.hostId`: one that resolves inside an authorized root, or one whose path, as the
         * backend spells it before following links, descends from a root by child names through a link
         * that resolves outside it.
         * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
         * @param location - target host and absolute directory path.
         * @param signal - caller cancellation.
         * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
         */
        async list(workspaceFileScope, location, signal) {
            return this.withAuthorizedDirectory(workspaceFileScope, location, signal, async ({ access, target, workspacePath }) => {
                const entry = await access.fs.lstat(location.path, undefined, signal);
                if (entry === undefined) {
                    throw new RemoteError('workspace-file/not-found', `no entry at "${location.path}"`, { path: location.path });
                }
                // A final link — a Windows junction or a symlink — is listed through the
                // directory it resolves to, matching the child type `listDir` reports for
                // that entry; `read` keeps its own no-follow gate on the final component.
                if (entry.type !== 'directory' && entry.type !== 'symlink') {
                    throw new RemoteError('workspace-file/not-directory', `"${location.path}" is a ${entry.type}`, { path: location.path, kind: entry.type });
                }
                if (entry.type === 'symlink') {
                    const info = await access.fs.stat(target, signal);
                    if (info?.type !== 'directory') {
                        throw new RemoteError('workspace-file/not-directory', `"${location.path}" does not resolve to a directory`, { path: location.path, kind: 'symlink' });
                    }
                }
                const children = await access.fs.listDir(target, signal);
                return {
                    path: workspacePath,
                    entries: children.slice(0, this.config.maxEntries).map(directoryEntry),
                    truncated: children.length > this.config.maxEntries,
                };
            });
        }
        /**
         * Search files and their inferred ancestor directories inside an authorized directory
         * with ripgrep, locally or on the authorized execution host.
         * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
         * @param location - target host and absolute directory path confined to an authorized root.
         * @param request - the query, literal exclusions, and hidden/ignore switches.
         * @param signal - caller cancellation, forwarded to the subprocess or exec host; rejection preserves its reason.
         * @returns matches capped by search.maxResults; incomplete marks excess rg files or exit 2.
         */
        async search(workspaceFileScope, location, request, signal) {
            const query = request.query.trim();
            if (query.length === 0)
                throw new RemoteError('gateway/bad-request', 'query must not be blank', {});
            signal.throwIfAborted();
            return this.withAuthorizedDirectory(workspaceFileScope, location, signal, async ({ access, target }) => {
                const info = await access.fs.stat(target, signal);
                if (info === undefined) {
                    throw new RemoteError('workspace-file/not-found', `no entry at "${location.path}"`, { path: location.path });
                }
                if (info.type !== 'directory') {
                    throw new RemoteError('workspace-file/not-directory', `"${location.path}" is a ${info.type}`, { path: location.path, kind: info.type });
                }
                const spec = {
                    cwd: access.fs.processPath(target),
                    query,
                    excludedPaths: request.excludedPaths,
                    includeHidden: request.includeHidden,
                    respectGitignore: request.respectGitignore,
                    ...this.config.search,
                };
                if (access.remote !== undefined)
                    return searchWorkspaceRemote(access.remote.search, spec, signal);
                const subprocess = this.ctx.get('subprocess');
                if (subprocess === undefined) {
                    throw new RemoteError('workspace-file/search-failed', 'Workspace file search requires a subprocess provider', {});
                }
                return searchWorkspace(subprocess, spec, signal);
            });
        }
        /** Authorize a file location's host and absolute path, then open read-only access on that host. */
        withAuthorizedFile(scope, location, run, pathField = 'path') {
            return this.withHostAccess(authorizeLocation(scope, location, pathField), run);
        }
        /** Authorize a directory location on its host and confine it to the Session's authorized roots. */
        withAuthorizedDirectory(scope, location, signal, run) {
            return this.withAuthorizedFile(scope, location, async (access) => {
                const { target, workspacePath } = await authorizeLocation(scope, location, { fs: access.fs, signal });
                return run({ access, target, workspacePath });
            });
        }
        async withHostAccess(host, run) {
            if (host.kind === 'local')
                return run({ fs: this.ctx.fs });
            const execHost = this.execHost;
            if (execHost === undefined) {
                throw new RemoteError('workspace-file/host-unavailable', `Execution host "${host.id}" is unavailable: no exec-host registry is loaded`, { host: host.id });
            }
            const handle = host.id;
            try {
                return await run({
                    fs: execHost.files.files(handle),
                    remote: {
                        maxMessageBytes: execHost.execHosts.limits.maxMessageBytes,
                        search: (request, runSignal) => execHost.search(handle, request, { signal: runSignal }),
                    },
                });
            }
            catch (error) {
                if (error instanceof RemoteError)
                    throw error;
                const unavailable = ExecHostFiles.unavailableMessage(error);
                if (unavailable === undefined)
                    throw error;
                throw new RemoteError('workspace-file/host-unavailable', unavailable, { host: host.id }, { cause: error });
            }
        }
        async relativePath(access, baseFile, path, signal) {
            const relative = path.replace(/\\/g, '/');
            if (relative.length === 0 || relative.startsWith('/') || /^[a-z][a-z\d+.-]*:/iu.test(relative) || relative.includes(NUL)) {
                throw new RemoteError('gateway/bad-request', 'path must be relative when baseFile is provided', {});
            }
            const { target } = await this.locateFile(access, baseFile, signal);
            const absolute = access.fs.processPath(target);
            const paths = absolute.startsWith('/') ? posix : win32;
            return paths.resolve(paths.dirname(absolute), relative);
        }
        /** Apply the page defaults and caps here, so the request never carries them implicitly. */
        resolvePage(range) {
            const offset = range.offset === undefined ? 1 : integerAtLeast(range.offset, 1, 'offset');
            const limit = range.limit === undefined ? this.config.maxLines : integerAtLeast(range.limit, 1, 'limit');
            if (limit > this.config.maxLines) {
                throw new RemoteError('gateway/bad-request', `limit must be at most ${this.config.maxLines}`, {});
            }
            return { offset, limit };
        }
        /** Apply the byte-window defaults and cap; a window above the cap is refused, not shortened. */
        resolveWindow(range, path) {
            const offset = range.offset === undefined ? 0 : integerAtLeast(range.offset, 0, 'offset');
            const length = range.length === undefined ? this.config.maxBytes : integerAtLeast(range.length, 1, 'length');
            if (offset + length > Number.MAX_SAFE_INTEGER) {
                throw new RemoteError('gateway/bad-request', 'offset plus length must stay a safe integer', {});
            }
            if (length > this.config.maxBytes) {
                throw new RemoteError('workspace-file/too-large', `${length} bytes of "${path}" exceed the ${this.config.maxBytes} byte cap`, { path, limit: this.config.maxBytes });
            }
            return { offset, length };
        }
        /**
         * All gates for a regular file at an absolute path, ending in the one stat that names its
         * version and size. The stat re-checks what `lstat` saw: the file may have gone or changed kind.
         */
        async locateFile(access, path, signal) {
            const entry = await access.fs.lstat(path, undefined, signal);
            if (entry === undefined) {
                throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path });
            }
            if (entry.type !== 'file') {
                throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${entry.type}`, { path, kind: entry.type });
            }
            const target = await access.fs.resolve(path, { signal });
            const info = await access.fs.stat(target, signal);
            if (info === undefined) {
                throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path });
            }
            if (info.type !== 'file') {
                throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${info.type}`, { path, kind: info.type });
            }
            return { target, info };
        }
        statOf(access, target, info) {
            return {
                absolutePath: access.fs.processPath(target),
                version: info.version,
                ...info.size === undefined ? {} : { bytes: info.size },
            };
        }
        /** Stream the file as text and cut the page, classifying the backend's non-text and size refusals. */
        async cutPage(access, target, offset, limit, signal, path) {
            try {
                return await cutPage(await access.fs.streamText(target, signal), offset, limit, this.config.maxBytes, path);
            }
            catch (error) {
                if (hasErrorCode(error, 'FS_NOT_TEXT')) {
                    throw new RemoteError('workspace-file/not-text', `"${path}" is not UTF-8 text`, { path }, { cause: error });
                }
                if (hasErrorCode(error, 'FS_TOO_LARGE')) {
                    const cap = effectiveCap(this.config.maxBytes, access);
                    throw new RemoteError('workspace-file/too-large', `"${path}" exceeds the ${cap} byte cap`, { path, limit: cap }, { cause: error });
                }
                throw error;
            }
        }
    };
})();
export { WorkspaceFiles };
/** Effective byte cap for one read, bounded by the exec-host connection's message limit when remote. */
function effectiveCap(configured, { remote }) {
    if (remote === undefined)
        return configured;
    const messageCap = Math.max(1, remote.maxMessageBytes - 4096);
    return Math.min(configured, messageCap);
}
/**
 * Match a backend error by its code alone: the error class belongs to whichever
 * `dsh-fs` instance the provider loaded, so no class identity is shared across
 * the package boundary.
 */
function hasErrorCode(error, code) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
export default WorkspaceFiles;
export { DesktopFiles } from './desktop-files.js';
//# sourceMappingURL=index.js.map