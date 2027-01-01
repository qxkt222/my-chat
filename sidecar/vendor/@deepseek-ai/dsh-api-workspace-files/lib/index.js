import { posix, resolve, win32 } from "node:path";
import z from "@deepseek-ai/schemastery";
import { ExecHostFiles } from "@deepseek-ai/dsh-fs-exec-host";
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { Deque } from "@deepseek-ai/dsh-deque";
import { hostname } from "node:os";
import { canOpenNativePath, nativeFileApplications, nativeFileManager, openNativeAssociatedPath, openNativeFileApplication, revealNativePath } from "@deepseek-ai/dsh-native-command";
import { readRipgrepLines, spawnRipgrep } from "@deepseek-ai/dsh-util-ripgrep";
import { z as z$1 } from "zod";
//#region lib/types/descent.js
/**
* Directory paths spelled as a descent from a workspace root. `list` and
* `changes` accept such a directory when a link on its path resolves outside
* the root.
*/
/**
* Express a directory as child names below the workspace root, from the two
* spellings the filesystem backend resolved: `FsTarget.displayPath` of the root
* and of the directory, each absolute with a home prefix expanded and no link
* followed. A request string is never judged here, because the backend may
* read it differently than this function would.
*
* The directory qualifies when its spelling is the root's spelling followed by
* child names. Such a path leads from the root directory through its entries,
* so it leaves the root only through a link below it. A `..` segment
* disqualifies the path: after a link it names the parent of the link's target,
* which the entries below the root need not name.
*
* A root spelling that is not absolute, such as a workspace-relative path or a
* URI, never qualifies. Spellings compare exactly, including case under a
* Windows root.
* @param root - the backend's unresolved spelling of the workspace root.
* @param directory - the backend's unresolved spelling of the directory.
* @returns the `/`-joined child names, empty for the root itself, or undefined
*   when the directory is not spelled below the root.
*/
function workspaceDescent(root, directory) {
	const posix = root.startsWith("/");
	if (!posix && !win32.isAbsolute(root)) return void 0;
	const separator = posix ? "/" : "\\";
	const base = root.replace(posix ? /\/+$/u : /\\+$/u, "");
	if (directory !== base && !directory.startsWith(`${base}${separator}`)) return void 0;
	const names = directory.slice(base.length).split(posix ? "/" : /[\\/]/u).filter((name) => name !== "" && name !== ".");
	return names.includes("..") ? void 0 : names.join("/");
}
//#endregion
//#region lib/types/scope-auth.js
/**
* Session scope resolution and host/directory authorization for workspace file and directory RPCs.
* This module is the sole backend location that reads `workingDirectory.host(session)`,
* `workingDirectoryHost`, and `sandboxPolicy` for workspace scope authorization.
* @module @deepseek-ai/dsh-api-workspace-files/scope-auth
*/
var __addDisposableResource = function(env, value, async) {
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
		if (inner) dispose = function() {
			try {
				inner.call(this);
			} catch (e) {
				return Promise.reject(e);
			}
		};
		env.stack.push({
			value,
			dispose,
			async
		});
	} else if (async) env.stack.push({ async: true });
	return value;
};
var __disposeResources = (function(SuppressedError) {
	return function(env) {
		function fail(e) {
			env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
			env.hasError = true;
		}
		var r, s = 0;
		function next() {
			while (r = env.stack.pop()) try {
				if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
				if (r.dispose) {
					var result = r.dispose.call(r.value);
					if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) {
						fail(e);
						return next();
					});
				} else s |= 1;
			} catch (e) {
				fail(e);
			}
			if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
			if (env.hasError) throw env.error;
		}
		return next();
	};
})(typeof SuppressedError === "function" ? SuppressedError : function(error, suppressed, message) {
	var e = new Error(message);
	return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
/** Refuse a wire path that is not absolute in POSIX, Windows drive, or UNC syntax, or that carries a NUL byte. */
function assertAbsolutePath(path, name) {
	if (!(path.startsWith("/") || path.startsWith("\\\\") || /^[A-Za-z]:[/\\]/u.test(path)) || path.includes("\0")) throw new RemoteError("gateway/bad-request", `${name} must be an absolute path`, {});
}
/** Bind a resolved local root, or the execution host's own directory when one is recorded. */
function rootBinding(localRoot, host) {
	if (host == null) return {
		host: { kind: "local" },
		rootDir: localRoot
	};
	return {
		host: {
			kind: "exec-host",
			id: host.id
		},
		rootDir: host.cwd
	};
}
function verifiedSnapshot(snapshot, eventCount) {
	return ["workingDirectory", "workingDirectoryHost"].every((key) => {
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
	const live = ctx.get("sessions")?.get(sessionId);
	if (live !== void 0) {
		const workspaceRoot = ctx.sandboxPolicy.resolve({ session: live }).workspaceRoot;
		const workingDirectory = ctx.get("workingDirectory");
		if (workingDirectory !== void 0) return rootBinding(workspaceRoot, workingDirectory.host(live));
		if (live.seq === 0) return rootBinding(workspaceRoot, null);
		throw unverifiedHost();
	}
	const stored = await ctx.get("sessionPersistence")?.stat(sessionId, signal === void 0 ? void 0 : { signal });
	if (stored === void 0) return void 0;
	const fallbackRoot = stored.header.cwd ?? ctx.sandboxPolicy.workspaceRoot;
	if (stored.eventCount === 0) return rootBinding(fallbackRoot, null);
	if (stored.eventCount !== void 0) {
		const cached = ctx.get("sessionProjections")?.getProjectionsFromCache(stored.header, ["workingDirectory", "workingDirectoryHost"]);
		if (cached !== void 0 && verifiedSnapshot(cached, stored.eventCount)) return rootBinding(cached.values.workingDirectory ?? fallbackRoot, cached.values.workingDirectoryHost);
	}
	const query = ctx.get("sessionQuery");
	if (query !== void 0) try {
		const env_1 = {
			stack: [],
			error: void 0,
			hasError: false
		};
		try {
			const observation = __addDisposableResource(env_1, await query.observeSession(sessionId, signal === void 0 ? {} : { signal }), false);
			const snapshot = observation.projections;
			if (snapshot !== void 0 && verifiedSnapshot(snapshot, observation.cursor + 1)) return rootBinding(snapshot.values.workingDirectory ?? observation.header.cwd ?? ctx.sandboxPolicy.workspaceRoot, snapshot.values.workingDirectoryHost);
		} catch (e_1) {
			env_1.error = e_1;
			env_1.hasError = true;
		} finally {
			__disposeResources(env_1);
		}
	} catch (error) {
		if (signal?.aborted) throw error;
	}
	throw unverifiedHost();
}
function unverifiedHost() {
	return new RemoteError("workspace-file/host-unavailable", "Session execution host could not be verified", {});
}
/** Whether a root binding belongs to the requested hostId (`undefined` for local). */
function matchesHost(host, hostId) {
	return hostId === void 0 ? host.kind === "local" : host.kind === "exec-host" && host.id === hostId;
}
/** Verify `location.hostId` and `location.path`, returning the matched host and its authorized roots. */
function matchAuthorizedHost(scope, location, pathField) {
	const { hostId } = location;
	if (hostId !== void 0 && (hostId.length === 0 || hostId.includes("\0"))) throw new RemoteError("gateway/bad-request", "hostId must be a non-empty string when provided", {});
	const matched = scope.roots.filter((binding) => matchesHost(binding.host, hostId));
	const first = matched[0];
	if (first === void 0) throw new RemoteError("workspace-file/host-not-authorized", hostId === void 0 ? "Local host is not authorized for this Session" : `Execution host "${hostId}" is not authorized for this Session`, hostId === void 0 ? {} : { host: hostId });
	assertAbsolutePath(location.path, pathField);
	return {
		host: first.host,
		rootDirs: matched.map((binding) => binding.rootDir)
	};
}
/**
* `/`-joined path of `targetPath` below `rootPath`, compared in the path syntax of the host that resolved both.
* Empty for the root; undefined outside it or when `rootPath` is not absolute.
*/
function relativeWorkspacePath(rootPath, targetPath) {
	const paths = rootPath.startsWith("/") ? posix : win32;
	if (!paths.isAbsolute(rootPath)) return void 0;
	const rel = paths.relative(rootPath, targetPath);
	if (rel === ".." || rel.startsWith(`..${paths.sep}`) || paths.isAbsolute(rel)) return void 0;
	return rel.split(paths.sep).join("/");
}
/**
* Verify `target` lies inside at least one resolved authorized root (or descends from it via symlink)
* and return its workspace path. Nested roots resolve to the most specific one, whose path is shortest.
*/
function confineTargetToRoots(fs, roots, target, requestedPath) {
	const targetPath = fs.processPath(target);
	let best;
	for (const root of roots) {
		const workspacePath = relativeWorkspacePath(fs.processPath(root), targetPath) ?? workspaceDescent(root.displayPath, target.displayPath);
		if (workspacePath !== void 0 && (best === void 0 || workspacePath.length < best.length)) best = workspacePath;
	}
	if (best === void 0) throw new RemoteError("workspace-file/outside-workspace", `"${requestedPath}" is outside the workspace`, { path: requestedPath });
	return best;
}
async function authorizeDirectory(scope, location, options) {
	const { host, rootDirs } = matchAuthorizedHost(scope, location, "path");
	const { fs, signal } = options;
	const target = options.target ?? await fs.resolve(location.path, { signal });
	const roots = [];
	for (const rootDir of rootDirs) roots.push(await fs.resolve(rootDir, { signal }));
	return {
		host,
		target,
		workspacePath: confineTargetToRoots(fs, roots, target, location.path)
	};
}
function authorizeLocation(scope, location, pathFieldOrOptions = "path") {
	if (typeof pathFieldOrOptions === "string") return matchAuthorizedHost(scope, location, pathFieldOrOptions).host;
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
async function resolveWorkspaceFileScope(ctx, sessionId, signal) {
	const root = await sessionRootOf(ctx, sessionId, signal);
	return root === void 0 ? void 0 : {
		sessionId,
		roots: [root]
	};
}
//#endregion
//#region lib/types/changes.js
/**
* Target-scoped filesystem watches and `fs/observed` invalidations for `changes`.
* Each generation sends `ready` after watcher initialization, then reads current
* target metadata for matching queued and live invalidations.
*/
/** Owns target watches, instrumented observations, and every open `changes` generation. */
var WorkspaceChangeFeed = class {
	ctx;
	followers = /* @__PURE__ */ new Set();
	/** @param ctx - Host context carrying the filesystem the observations come from. */
	constructor(ctx) {
		this.ctx = ctx;
		ctx.on("fs/observed", (target, observation) => {
			for (const follower of this.followers) follower.push([target, observation]);
		});
		ctx.effect(() => async () => {
			const followers = [...this.followers];
			await Promise.all(followers.map((follower) => follower.close()));
			this.followers.clear();
		}, "workspace-files.changes");
	}
	/**
	* Open one target watch. When the target is a directory (initially or after a later change),
	* {@link authorizeLocation} confines it to `scope`'s authorized roots once before watching starts
	* or a change frame is emitted.
	* @param scope - authorized Session filesystem context resolved at the lookup gate.
	* @param location - target host and absolute path; Host metadata determines whether it is a file or directory.
	* @param signal - generation cancellation.
	* @returns `ready` after watching starts, then current metadata for target invalidations.
	*/
	async *follow(scope, location, signal) {
		signal.throwIfAborted();
		const { path } = location;
		const follower = new ChangeFollower(() => {
			signal.removeEventListener("abort", cancel);
			this.followers.delete(follower);
		});
		signal = AbortSignal.any([signal, follower.controller.signal]);
		const aborted = () => signal.aborted;
		const cancel = () => {
			follower.close().catch((error) => {
				this.ctx.logger.error(error);
			});
		};
		signal.addEventListener("abort", cancel, { once: true });
		this.followers.add(follower);
		let unwatch;
		try {
			const target = await this.ctx.fs.resolve(path, { signal }).catch((error) => {
				if (aborted()) return void 0;
				throw error;
			});
			if (target === void 0 || aborted()) return;
			let directoryAuthorized = false;
			const stat = async () => {
				const info = await this.ctx.fs.stat(target, signal).catch((error) => {
					if (aborted()) return void 0;
					throw error;
				});
				if (aborted()) return void 0;
				if (info?.type === "directory" && !directoryAuthorized) {
					await authorizeLocation(scope, location, {
						fs: this.ctx.fs,
						signal,
						target
					}).catch((error) => {
						if (aborted()) return;
						throw error;
					});
					if (aborted()) return void 0;
					directoryAuthorized = true;
				}
				return info;
			};
			await stat();
			if (aborted()) return;
			try {
				unwatch = await this.ctx.fs.watch(target, (error) => {
					if (error !== void 0) follower.fail(error);
					else if (!follower.isClosed) follower.push([target]);
				}, signal);
				if (follower.error !== void 0) throw follower.error;
			} catch (error) {
				if (aborted() && follower.error === void 0) return;
				const failure = follower.error ?? error;
				throw new RemoteError("workspace-file/watch-unsupported", failure instanceof Error ? failure.message : String(failure), { path });
			}
			follower.initialized.resolve(unwatch);
			if (aborted()) return;
			yield { kind: "ready" };
			for await (const [observed] of follower.read()) {
				if (observed.targetKey !== target.targetKey) continue;
				const info = await stat();
				if (aborted()) return;
				const absolutePath = this.ctx.fs.processPath(target);
				yield {
					kind: "change",
					change: info !== void 0 ? {
						absolutePath,
						version: info.version
					} : {
						absolutePath,
						absent: true
					}
				};
			}
		} finally {
			follower.initialized.resolve(unwatch);
			await follower.close();
		}
	}
};
/** One generation's queue: observations wait here until its consumer pulls them. */
var ChangeFollower = class {
	release;
	controller = new AbortController();
	initialized = Promise.withResolvers();
	error;
	queue = new Deque();
	wake;
	closed = false;
	closing;
	constructor(release) {
		this.release = release;
	}
	/** Whether this generation has stopped accepting invalidations. */
	get isClosed() {
		return this.closed;
	}
	push(observed) {
		if (this.closed) return;
		this.queue.pushBack(observed);
		this.wake?.();
	}
	close() {
		if (this.closing !== void 0) return this.closing;
		this.closed = true;
		this.closing = this.initialized.promise.then((unwatch) => unwatch?.()).finally(this.release);
		this.controller.abort();
		this.wake?.();
		return this.closing;
	}
	fail(error) {
		this.error = error;
		this.controller.abort();
	}
	/** Drain until closed or aborted; anything still queued then is dropped with the generation. */
	async *read() {
		while (!this.closed) {
			const observed = this.queue.popFront();
			if (observed !== void 0) {
				yield observed;
				continue;
			}
			await new Promise((resolve) => {
				this.wake = resolve;
			});
			this.wake = void 0;
		}
		if (this.error !== void 0) throw this.error;
	}
};
//#endregion
//#region lib/types/desktop-files.js
/** Native desktop file operations after verification through the Host filesystem. */
var __runInitializers$1 = function(thisArg, initializers, value) {
	var useValue = arguments.length > 2;
	for (var i = 0; i < initializers.length; i++) value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
	return useValue ? value : void 0;
};
var __esDecorate$1 = function(ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
	function accept(f) {
		if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected");
		return f;
	}
	var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
	var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
	var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
	var _, done = false;
	for (var i = decorators.length - 1; i >= 0; i--) {
		var context = {};
		for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
		for (var p in contextIn.access) context.access[p] = contextIn.access[p];
		context.addInitializer = function(f) {
			if (done) throw new TypeError("Cannot add initializers after decoration has completed");
			extraInitializers.push(accept(f || null));
		};
		var result = (0, decorators[i])(kind === "accessor" ? {
			get: descriptor.get,
			set: descriptor.set
		} : descriptor[key], context);
		if (kind === "accessor") {
			if (result === void 0) continue;
			if (result === null || typeof result !== "object") throw new TypeError("Object expected");
			if (_ = accept(result.get)) descriptor.get = _;
			if (_ = accept(result.set)) descriptor.set = _;
			if (_ = accept(result.init)) initializers.unshift(_);
		} else if (_ = accept(result)) if (kind === "field") initializers.unshift(_);
		else descriptor[key] = _;
	}
	if (target) Object.defineProperty(target, contextIn.name, descriptor);
	done = true;
};
/** Verified open, reveal, and file-association queries on the Host desktop. */
let DesktopFiles = (() => {
	let _classSuper = TypertRemoteService;
	let _instanceExtraInitializers = [];
	let _canOpen_decorators;
	let _open_decorators;
	let _applications_decorators;
	return class DesktopFiles extends _classSuper {
		static {
			const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
			_canOpen_decorators = [Remote];
			_open_decorators = [Remote];
			_applications_decorators = [Remote];
			__esDecorate$1(this, null, _canOpen_decorators, {
				kind: "method",
				name: "canOpen",
				static: false,
				private: false,
				access: {
					has: (obj) => "canOpen" in obj,
					get: (obj) => obj.canOpen
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate$1(this, null, _open_decorators, {
				kind: "method",
				name: "open",
				static: false,
				private: false,
				access: {
					has: (obj) => "open" in obj,
					get: (obj) => obj.open
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate$1(this, null, _applications_decorators, {
				kind: "method",
				name: "applications",
				static: false,
				private: false,
				access: {
					has: (obj) => "applications" in obj,
					get: (obj) => obj.applications
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			if (_metadata) Object.defineProperty(this, Symbol.metadata, {
				enumerable: true,
				configurable: true,
				writable: true,
				value: _metadata
			});
		}
		static inject = ["fs"];
		openPath = __runInitializers$1(this, _instanceExtraInitializers);
		fileApplications;
		openFileApplication;
		revealPath;
		canOpenPath;
		/**
		* @param ctx - Host context carrying the composed filesystem.
		* @param config - optional deployment override for desktop opener detection.
		* @param internals - native command implementations.
		*/
		constructor(ctx, config, internals = {}) {
			super(ctx, "desktopFiles");
			this.fileApplications = internals.fileApplications ?? nativeFileApplications;
			this.openFileApplication = internals.openFileApplication ?? openNativeFileApplication;
			this.openPath = internals.openPath ?? openNativeAssociatedPath;
			this.revealPath = internals.revealPath ?? revealNativePath;
			this.canOpenPath = internals.canOpenPath ?? (() => config.nativeOpen ?? (internals.openPath !== void 0 || canOpenNativePath()));
		}
		/**
		* Report whether this deployment can hand a Host path to a native desktop.
		* @returns true when the matching open operation is available.
		*/
		canOpen() {
			return this.canOpenPath();
		}
		/**
		* Describe the serving desktop for authenticated file-action routes.
		* @returns Host name, configured availability, and platform-specific file-manager behavior.
		*/
		hostDesktop() {
			const fileManager = nativeFileManager();
			return {
				name: hostname(),
				available: fileManager !== null && this.canOpenPath(),
				fileManager
			};
		}
		/**
		* Verify one path through the composed filesystem and open it on the Host desktop.
		* @param request - Host path, already resolved by a Session-aware caller, and the requested action.
		* @param signal - caller lifetime; abort terminates the native command.
		* @returns confirmation after the native opener accepts the path.
		* @throws RemoteError when the request is invalid, has no verified Host mapping, is cancelled, or the opener fails.
		*/
		async open(request, signal) {
			try {
				const path = await this.verifyDesktopPath(request.path, signal);
				if (request.action === "reveal") await this.revealPath(path, signal);
				else if (request.application !== void 0) await this.openFileApplication(path, request.application, signal);
				else await this.openPath(path, signal);
				return { opened: true };
			} catch (error) {
				if (signal.aborted) throw new RemoteError("gateway/cancelled", "path open was aborted", {});
				if (error instanceof RemoteError) throw error;
				throw new RemoteError("gateway/internal", "path open failed", {}, { cause: error });
			}
		}
		/**
		* Query current file handlers on the serving desktop.
		* @param request - file path in Host filesystem syntax.
		* @param signal - caller lifetime, propagated to filesystem and desktop queries.
		* @returns OS application names, icons, and default selection; empty when desktop opening is unavailable.
		* @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
		*/
		async applications(request, signal) {
			if (!this.canOpenPath()) return [];
			try {
				const path = await this.verifyDesktopPath(request.path, signal);
				return await this.fileApplications(path, signal);
			} catch (error) {
				if (signal.aborted) throw new RemoteError("gateway/cancelled", "application query was aborted", {});
				if (error instanceof RemoteError) throw error;
				throw new RemoteError("gateway/internal", "file application query failed", {}, { cause: error });
			}
		}
		async verifyDesktopPath(path, signal) {
			if (path.length === 0) throw new RemoteError("gateway/bad-request", "A non-empty file path is required", {});
			signal.throwIfAborted();
			const hostPath = resolve(path);
			const { fs } = this.ctx;
			const mapped = fs.processPathFromHostPath(hostPath);
			if (mapped === void 0 || fs.processPath(await fs.resolve(mapped, { signal })) !== hostPath) throw new RemoteError("gateway/bad-request", "Path has no verified Host path", {});
			signal.throwIfAborted();
			return hostPath;
		}
	};
})();
//#endregion
//#region lib/types/search.js
/** Workspace-relative name and path discovery through packaged ripgrep, locally or on an execution host. */
/** VCS metadata never contributes files or inferred directories. */
const VCS_NAMES = [
	".git",
	".svn",
	".hg",
	".bzr",
	".jj",
	".sl"
];
/** Quote names as literal rg glob components, not patterns. */
function exclusion(path) {
	const literal = path.replace(/[\\*?\[\]{}!]/g, "\\$&");
	return `--glob=!${path.includes("/") ? "/" : ""}${literal}`;
}
/** The ripgrep listing arguments one scan passes, unsorted or path-sorted. */
function searchArgv(spec, sorted) {
	return [
		"--files",
		...sorted ? ["--sort=path"] : [],
		"--null",
		"--path-separator=/",
		...spec.includeHidden ? ["--hidden"] : [],
		...spec.respectGitignore ? [] : ["--no-ignore"],
		...[...VCS_NAMES, ...spec.excludedPaths].map(exclusion)
	];
}
/** Collect listed files and inferred ancestor directories under the result caps, then sort by depth and path. */
function createCollector(spec) {
	const needle = spec.query.toLowerCase();
	const byPath = spec.query.includes("/");
	const entries = /* @__PURE__ */ new Map();
	let listed = 0;
	const admit = (path, type) => {
		const name = path.slice(path.lastIndexOf("/") + 1);
		if ((byPath ? path : name).toLowerCase().includes(needle)) entries.set(path, {
			path,
			type
		});
	};
	/** Admit one listed file; false once the file cap is reached, which reports the listing stopped. */
	const collect = (path) => {
		if (listed === spec.maxEntries) return false;
		admit(path, "file");
		let end = path.lastIndexOf("/");
		while (end > 0) {
			admit(path.slice(0, end), "directory");
			end = path.lastIndexOf("/", end - 1);
		}
		listed += 1;
		return true;
	};
	const finish = (incomplete) => {
		const matches = [...entries.values()].sort((a, b) => {
			return a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1);
		});
		return {
			matches: matches.slice(0, spec.maxResults),
			truncated: matches.length > spec.maxResults,
			incomplete
		};
	};
	return {
		collect,
		finish
	};
}
/**
* Run one search under the caller's cancellation and the configured deadline,
* scanning again with `--sort=path` only when the first listing was cut at the cap.
*/
async function runListings(spec, signal, scan) {
	const timeout = new AbortController();
	const timer = setTimeout(() => {
		timeout.abort(new RemoteError("workspace-file/search-failed", "Workspace file search timed out; narrow the workspace or increase search.timeoutMs", {}));
	}, spec.timeoutMs);
	const combined = AbortSignal.any([signal, timeout.signal]);
	try {
		combined.throwIfAborted();
		let listing = await scan(false, combined);
		if (listing.stopped) listing = await scan(true, combined);
		return listing.collector.finish(listing.stopped || listing.exitCode === 2);
	} finally {
		clearTimeout(timer);
	}
}
/**
* Match names, or relative paths for queries containing `/`, without case.
* Directories derive only from listed files; empty directories and links are
* absent. Results sort by depth, then path, after scanning the bounded file set.
* rg first lists files in traversal order; when that listing exceeds
* `maxEntries`, a path-sorted listing replaces it, so the scanned files are the
* first `maxEntries` paths in path order. The deadline covers both listings.
* Native ignore handling and read failures belong to rg: exit 2 reports partial
* results; launch and other execution failures reject with a RemoteError.
* @param subprocess - the composed process spawner, co-located with the filesystem.
* @param spec - validated root, query, filters and process budgets.
* @param signal - cancellation; rejection preserves its exact reason.
* @returns bounded shallow-first matches and independent truncation/incompleteness flags.
*/
async function searchWorkspace(subprocess, spec, signal) {
	return runListings(spec, signal, async (sorted, combined) => {
		const collector = createCollector(spec);
		let run;
		let stderr = "";
		try {
			const handle = await spawnRipgrep(subprocess, {
				argv: searchArgv(spec, sorted),
				cwd: spec.cwd,
				stdio: {
					stdin: "ignore",
					stdout: "pipe",
					stderr: { maxBytes: spec.stderrMaxBytes }
				},
				graceMs: spec.graceMs,
				signal: combined
			});
			run = await readRipgrepLines(handle, "\0", (path) => collector.collect(path));
			stderr = handle.collected.stderr?.readFrom(0).text.trim() ?? "";
		} catch (cause) {
			combined.throwIfAborted();
			throw new RemoteError("workspace-file/search-failed", `Could not launch or read workspace file search: ${String(cause)}; the subprocess provider must be able to execute the packaged ripgrep binary`, {}, { cause });
		}
		const { outcome, stopped } = run;
		combined.throwIfAborted();
		if (!stopped && (outcome.signal !== null || outcome.exitCode !== 0 && outcome.exitCode !== 1 && outcome.exitCode !== 2)) throw new RemoteError("workspace-file/search-failed", `Workspace file search exited with code ${outcome.exitCode} and signal ${outcome.signal}; check the subprocess provider${stderr.length > 0 ? `: ${stderr}` : ""}`, {});
		return {
			exitCode: outcome.exitCode,
			stopped,
			collector
		};
	});
}
/**
* The execution-host counterpart of {@link searchWorkspace}: one ripgrep listing
* runs through the supplied runner and is interpreted with the same matching,
* sorting, result caps, deadline, and cancellation rules.
* @param run - runs one ripgrep listing on the execution host.
* @param spec - validated root, query, filters and process budgets.
* @param signal - cancellation; rejection preserves its exact reason.
* @returns bounded shallow-first matches and independent truncation/incompleteness flags.
*/
async function searchWorkspaceRemote(run, spec, signal) {
	return runListings(spec, signal, async (sorted, combined) => {
		const collector = createCollector(spec);
		let result;
		try {
			result = await run({
				argv: searchArgv(spec, sorted),
				cwd: spec.cwd
			}, combined);
		} catch (cause) {
			combined.throwIfAborted();
			if (ExecHostFiles.unavailableMessage(cause) !== void 0) throw cause;
			throw new RemoteError("workspace-file/search-failed", `Could not run workspace file search on the execution host: ${String(cause)}`, {}, { cause });
		}
		combined.throwIfAborted();
		const paths = result.stdout.split("\0");
		if (result.stdoutTruncated) paths.shift();
		let stopped = result.stdoutTruncated;
		for (const path of paths) {
			if (path.length === 0 || path.startsWith("/") || path.split("/").includes("")) continue;
			if (!collector.collect(path)) {
				stopped = true;
				break;
			}
		}
		if (result.signal !== null || result.exitCode !== 0 && result.exitCode !== 1 && result.exitCode !== 2) {
			const stderr = result.stderr.trim();
			throw new RemoteError("workspace-file/search-failed", `Workspace file search exited with code ${result.exitCode} and signal ${result.signal}${stderr.length > 0 ? `: ${stderr}` : ""}`, {});
		}
		return {
			exitCode: result.exitCode,
			stopped,
			collector
		};
	});
}
/**
* Exec-host side of workspace search.
* WARNING: Serialized to source text and executed on the remote host daemon, so this function
* MUST remain completely self-contained with zero closure variables or module imports.
* Runs ripgrep with `--no-config` before the request's arguments so a configuration file on
* that machine cannot add a preprocessor.
* @param request - ripgrep arguments and working directory.
* @param host - the exec-host context the daemon passes to the function.
* @returns ripgrep's exec result.
* @throws Error when the exec host has no ripgrep executable, or the exec call's own failure.
*/
async function execHostWorkspaceSearch(request, host) {
	if (host.ripgrep === void 0) throw new Error(`ripgrep is not installed on this ${host.platform} machine: its exec-host provider could not install it, or @vscode/ripgrep has no build for its architecture; the Harness log names the cause`);
	return host.exec([
		host.ripgrep,
		"--no-config",
		...request.argv
	], { cwd: request.cwd });
}
/** Valid result of {@link execHostWorkspaceSearch}. */
const execHostSearchResultSchema = z$1.object({
	exitCode: z$1.number().int().nullable(),
	signal: z$1.string().nullable(),
	stdoutTruncated: z$1.boolean(),
	stderrTruncated: z$1.boolean(),
	stdout: z$1.string(),
	stderr: z$1.string()
});
//#endregion
//#region lib/types/index.js
/**
* Exposes read-only workspace previews, listings, searches and changes over local or remote
* execution hosts. Every RPC resolves the Session's authorized `(host, rootDir)` bindings through
* the single `workspaceFileScope` lookup and addresses files or directories via `WorkspaceLocation`.
* Single-file operations require an authorized host and absolute path (except `readBytes` with an
* absolute `baseFile`); directory operations also confine `location.path` to the authorized roots on
* that host.
* @see [Addressing and paths](../README.md#addressing-and-paths)
*/
var __runInitializers = function(thisArg, initializers, value) {
	var useValue = arguments.length > 2;
	for (var i = 0; i < initializers.length; i++) value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
	return useValue ? value : void 0;
};
var __esDecorate = function(ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
	function accept(f) {
		if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected");
		return f;
	}
	var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
	var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
	var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
	var _, done = false;
	for (var i = decorators.length - 1; i >= 0; i--) {
		var context = {};
		for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
		for (var p in contextIn.access) context.access[p] = contextIn.access[p];
		context.addInitializer = function(f) {
			if (done) throw new TypeError("Cannot add initializers after decoration has completed");
			extraInitializers.push(accept(f || null));
		};
		var result = (0, decorators[i])(kind === "accessor" ? {
			get: descriptor.get,
			set: descriptor.set
		} : descriptor[key], context);
		if (kind === "accessor") {
			if (result === void 0) continue;
			if (result === null || typeof result !== "object") throw new TypeError("Object expected");
			if (_ = accept(result.get)) descriptor.get = _;
			if (_ = accept(result.set)) descriptor.set = _;
			if (_ = accept(result.init)) initializers.unshift(_);
		} else if (_ = accept(result)) if (kind === "field") initializers.unshift(_);
		else descriptor[key] = _;
	}
	if (target) Object.defineProperty(target, contextIn.name, descriptor);
	done = true;
};
/** Refuse anything the wire schema admits as a number but a window cannot use: only safe integers index a file. */
function integerAtLeast(value, min, name) {
	if (!Number.isSafeInteger(value) || value < min) throw new RemoteError("gateway/bad-request", `${name} must be a safe integer of at least ${min}`, {});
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
	let current = "";
	let bytes = 0;
	let lineNumber = 1;
	const admit = (size) => {
		bytes += size;
		if (bytes > maxBytes) throw new RemoteError("workspace-file/too-large", `lines ${offset}-${last} of "${path}" exceed the ${maxBytes} byte cap`, {
			path,
			limit: maxBytes
		});
	};
	const complete = () => {
		if (lines.length > 0) admit(1);
		lines.push(current);
		current = "";
	};
	for await (const chunk of chunks) {
		let position = 0;
		while (position < chunk.length) {
			if (lineNumber > last) return {
				text: lines.join("\n"),
				lines: lines.length,
				eof: false
			};
			const newline = chunk.indexOf("\n", position);
			const segment = newline === -1 ? chunk.slice(position) : chunk.slice(position, newline);
			if (lineNumber >= offset) {
				admit(Buffer.byteLength(segment, "utf8"));
				current += segment;
			}
			if (newline === -1) break;
			if (lineNumber >= offset) complete();
			lineNumber += 1;
			position = newline + 1;
		}
	}
	if (current.length > 0) complete();
	return {
		text: lines.join("\n"),
		lines: lines.length,
		eof: true
	};
}
/** Strip the resolved child target: the wire carries names and metadata only. */
function directoryEntry(child) {
	return {
		name: child.name,
		type: child.type,
		...child.size === void 0 ? {} : { size: child.size }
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
			_changes_decorators = [Remote({ mode: "stream" })];
			_list_decorators = [Remote];
			_search_decorators = [Remote];
			__esDecorate(this, null, _read_decorators, {
				kind: "method",
				name: "read",
				static: false,
				private: false,
				access: {
					has: (obj) => "read" in obj,
					get: (obj) => obj.read
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _readBytes_decorators, {
				kind: "method",
				name: "readBytes",
				static: false,
				private: false,
				access: {
					has: (obj) => "readBytes" in obj,
					get: (obj) => obj.readBytes
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _stat_decorators, {
				kind: "method",
				name: "stat",
				static: false,
				private: false,
				access: {
					has: (obj) => "stat" in obj,
					get: (obj) => obj.stat
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _changes_decorators, {
				kind: "method",
				name: "changes",
				static: false,
				private: false,
				access: {
					has: (obj) => "changes" in obj,
					get: (obj) => obj.changes
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _list_decorators, {
				kind: "method",
				name: "list",
				static: false,
				private: false,
				access: {
					has: (obj) => "list" in obj,
					get: (obj) => obj.list
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _search_decorators, {
				kind: "method",
				name: "search",
				static: false,
				private: false,
				access: {
					has: (obj) => "search" in obj,
					get: (obj) => obj.search
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			if (_metadata) Object.defineProperty(this, Symbol.metadata, {
				enumerable: true,
				configurable: true,
				writable: true,
				value: _metadata
			});
		}
		config = __runInitializers(this, _instanceExtraInitializers);
		static inject = [
			"fs",
			"sandboxPolicy",
			"sessions",
			"typert"
		];
		static Config = z.object({
			nativeOpen: z.boolean(),
			maxBytes: z.number().step(1).min(1).default(2 * 1024 * 1024),
			maxFileBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER - 1).default(32 * 1024 * 1024),
			maxLines: z.number().step(1).min(1).default(5e3),
			maxEntries: z.number().step(1).min(1).default(2e3),
			search: z.object({
				maxResults: z.number().step(1).min(1).default(512),
				maxEntries: z.number().step(1).min(1).default(1e5),
				graceMs: z.number().step(1).min(1).max(2147483647).default(3e3),
				timeoutMs: z.number().step(1).min(1).max(2147483647).default(3e4),
				stderrMaxBytes: z.number().step(1).min(1).default(65536)
			})
		});
		feed;
		execHost;
		/**
		* @param ctx - Host context carrying the filesystem, Session store, and Typert registry.
		* @param config - deployment caps on one page, one listing, or one search, and the desktop-opener override.
		*/
		constructor(ctx, config) {
			super(ctx, "workspaceFiles");
			this.config = config;
			ctx.plugin(DesktopFiles, config);
			this.feed = new WorkspaceChangeFeed(ctx);
			ctx.inject(["execHosts"], (scope) => {
				this.execHost = {
					execHosts: scope.execHosts,
					files: new ExecHostFiles(scope.execHosts),
					search: scope.execHosts.define(execHostWorkspaceSearch, { result: execHostSearchResultSchema })
				};
				scope.effect(() => () => {
					this.execHost = void 0;
				}, "workspace-files: exec-host files");
			});
			ctx.inject(["sessions", "typert"], (scope) => {
				scope.typert.lookups.register("workspaceFileScope", {
					parameter: "workspaceFileScope",
					wire: "workspaceFileScopeId",
					resource: "session",
					hostTypeSymbol: "@deepseek-ai/dsh-api-workspace-files#WorkspaceFileScope",
					wireTypeSymbol: "@deepseek-ai/dsh-session/types#SessionId",
					resolve: (sessionId) => resolveWorkspaceFileScope(scope, sessionId)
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
				if (page.text.includes("\0")) throw new RemoteError("workspace-file/not-text", `"${location.path}" contains NUL bytes`, { path: location.path });
				return {
					...this.statOf(access, target, info),
					offset,
					text: page.text,
					lines: page.lines,
					eof: page.eof
				};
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
			const window = options.range === void 0 ? void 0 : this.resolveWindow(options.range, location.path);
			const targetLocation = options.baseFile === void 0 ? location : {
				...location,
				path: options.baseFile
			};
			const pathField = options.baseFile === void 0 ? "path" : "baseFile";
			return this.withAuthorizedFile(workspaceFileScope, targetLocation, async (access) => {
				const resolved = options.baseFile === void 0 ? location.path : await this.relativePath(access, options.baseFile, location.path, signal);
				const { target, info } = await this.locateFile(access, resolved, signal);
				if (window !== void 0) {
					const { offset, length } = window;
					const data = await access.fs.readByteRange(target, window, signal).catch((cause) => {
						if (hasErrorCode(cause, "FS_TOO_LARGE")) {
							const limit = effectiveCap(this.config.maxBytes, access);
							throw new RemoteError("workspace-file/too-large", `${length} bytes of "${location.path}" exceed the ${limit} byte cap`, {
								path: location.path,
								limit
							}, { cause });
						}
						throw cause;
					});
					const eof = info.size === void 0 ? data.length < length : offset + data.length >= info.size;
					return {
						...this.statOf(access, target, info),
						offset,
						data,
						eof
					};
				}
				const limit = this.config.maxFileBytes;
				const data = await access.fs.readBytes(target, signal, limit).catch((cause) => {
					if (hasErrorCode(cause, "FS_TOO_LARGE")) {
						const reported = effectiveCap(limit, access);
						throw new RemoteError("workspace-file/too-large", `"${location.path}" exceeds the ${reported} byte full-file cap`, {
							path: location.path,
							limit: reported
						}, { cause });
					}
					throw cause;
				});
				return {
					...this.statOf(access, target, info),
					offset: 0,
					data,
					eof: true
				};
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
			if (authorizeLocation(workspaceFileScope, location).kind === "exec-host") throw new RemoteError("workspace-file/watch-unsupported", "Watching files or directories on a remote execution host is not supported", { path: location.path });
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
				const entry = await access.fs.lstat(location.path, void 0, signal);
				if (entry === void 0) throw new RemoteError("workspace-file/not-found", `no entry at "${location.path}"`, { path: location.path });
				if (entry.type !== "directory" && entry.type !== "symlink") throw new RemoteError("workspace-file/not-directory", `"${location.path}" is a ${entry.type}`, {
					path: location.path,
					kind: entry.type
				});
				if (entry.type === "symlink") {
					if ((await access.fs.stat(target, signal))?.type !== "directory") throw new RemoteError("workspace-file/not-directory", `"${location.path}" does not resolve to a directory`, {
						path: location.path,
						kind: "symlink"
					});
				}
				const children = await access.fs.listDir(target, signal);
				return {
					path: workspacePath,
					entries: children.slice(0, this.config.maxEntries).map(directoryEntry),
					truncated: children.length > this.config.maxEntries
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
			if (query.length === 0) throw new RemoteError("gateway/bad-request", "query must not be blank", {});
			signal.throwIfAborted();
			return this.withAuthorizedDirectory(workspaceFileScope, location, signal, async ({ access, target }) => {
				const info = await access.fs.stat(target, signal);
				if (info === void 0) throw new RemoteError("workspace-file/not-found", `no entry at "${location.path}"`, { path: location.path });
				if (info.type !== "directory") throw new RemoteError("workspace-file/not-directory", `"${location.path}" is a ${info.type}`, {
					path: location.path,
					kind: info.type
				});
				const spec = {
					cwd: access.fs.processPath(target),
					query,
					excludedPaths: request.excludedPaths,
					includeHidden: request.includeHidden,
					respectGitignore: request.respectGitignore,
					...this.config.search
				};
				if (access.remote !== void 0) return searchWorkspaceRemote(access.remote.search, spec, signal);
				const subprocess = this.ctx.get("subprocess");
				if (subprocess === void 0) throw new RemoteError("workspace-file/search-failed", "Workspace file search requires a subprocess provider", {});
				return searchWorkspace(subprocess, spec, signal);
			});
		}
		/** Authorize a file location's host and absolute path, then open read-only access on that host. */
		withAuthorizedFile(scope, location, run, pathField = "path") {
			return this.withHostAccess(authorizeLocation(scope, location, pathField), run);
		}
		/** Authorize a directory location on its host and confine it to the Session's authorized roots. */
		withAuthorizedDirectory(scope, location, signal, run) {
			return this.withAuthorizedFile(scope, location, async (access) => {
				const { target, workspacePath } = await authorizeLocation(scope, location, {
					fs: access.fs,
					signal
				});
				return run({
					access,
					target,
					workspacePath
				});
			});
		}
		async withHostAccess(host, run) {
			if (host.kind === "local") return run({ fs: this.ctx.fs });
			const execHost = this.execHost;
			if (execHost === void 0) throw new RemoteError("workspace-file/host-unavailable", `Execution host "${host.id}" is unavailable: no exec-host registry is loaded`, { host: host.id });
			const handle = host.id;
			try {
				return await run({
					fs: execHost.files.files(handle),
					remote: {
						maxMessageBytes: execHost.execHosts.limits.maxMessageBytes,
						search: (request, runSignal) => execHost.search(handle, request, { signal: runSignal })
					}
				});
			} catch (error) {
				if (error instanceof RemoteError) throw error;
				const unavailable = ExecHostFiles.unavailableMessage(error);
				if (unavailable === void 0) throw error;
				throw new RemoteError("workspace-file/host-unavailable", unavailable, { host: host.id }, { cause: error });
			}
		}
		async relativePath(access, baseFile, path, signal) {
			const relative = path.replace(/\\/g, "/");
			if (relative.length === 0 || relative.startsWith("/") || /^[a-z][a-z\d+.-]*:/iu.test(relative) || relative.includes("\0")) throw new RemoteError("gateway/bad-request", "path must be relative when baseFile is provided", {});
			const { target } = await this.locateFile(access, baseFile, signal);
			const absolute = access.fs.processPath(target);
			const paths = absolute.startsWith("/") ? posix : win32;
			return paths.resolve(paths.dirname(absolute), relative);
		}
		/** Apply the page defaults and caps here, so the request never carries them implicitly. */
		resolvePage(range) {
			const offset = range.offset === void 0 ? 1 : integerAtLeast(range.offset, 1, "offset");
			const limit = range.limit === void 0 ? this.config.maxLines : integerAtLeast(range.limit, 1, "limit");
			if (limit > this.config.maxLines) throw new RemoteError("gateway/bad-request", `limit must be at most ${this.config.maxLines}`, {});
			return {
				offset,
				limit
			};
		}
		/** Apply the byte-window defaults and cap; a window above the cap is refused, not shortened. */
		resolveWindow(range, path) {
			const offset = range.offset === void 0 ? 0 : integerAtLeast(range.offset, 0, "offset");
			const length = range.length === void 0 ? this.config.maxBytes : integerAtLeast(range.length, 1, "length");
			if (offset + length > Number.MAX_SAFE_INTEGER) throw new RemoteError("gateway/bad-request", "offset plus length must stay a safe integer", {});
			if (length > this.config.maxBytes) throw new RemoteError("workspace-file/too-large", `${length} bytes of "${path}" exceed the ${this.config.maxBytes} byte cap`, {
				path,
				limit: this.config.maxBytes
			});
			return {
				offset,
				length
			};
		}
		/**
		* All gates for a regular file at an absolute path, ending in the one stat that names its
		* version and size. The stat re-checks what `lstat` saw: the file may have gone or changed kind.
		*/
		async locateFile(access, path, signal) {
			const entry = await access.fs.lstat(path, void 0, signal);
			if (entry === void 0) throw new RemoteError("workspace-file/not-found", `no entry at "${path}"`, { path });
			if (entry.type !== "file") throw new RemoteError("workspace-file/not-regular-file", `"${path}" is a ${entry.type}`, {
				path,
				kind: entry.type
			});
			const target = await access.fs.resolve(path, { signal });
			const info = await access.fs.stat(target, signal);
			if (info === void 0) throw new RemoteError("workspace-file/not-found", `no entry at "${path}"`, { path });
			if (info.type !== "file") throw new RemoteError("workspace-file/not-regular-file", `"${path}" is a ${info.type}`, {
				path,
				kind: info.type
			});
			return {
				target,
				info
			};
		}
		statOf(access, target, info) {
			return {
				absolutePath: access.fs.processPath(target),
				version: info.version,
				...info.size === void 0 ? {} : { bytes: info.size }
			};
		}
		/** Stream the file as text and cut the page, classifying the backend's non-text and size refusals. */
		async cutPage(access, target, offset, limit, signal, path) {
			try {
				return await cutPage(await access.fs.streamText(target, signal), offset, limit, this.config.maxBytes, path);
			} catch (error) {
				if (hasErrorCode(error, "FS_NOT_TEXT")) throw new RemoteError("workspace-file/not-text", `"${path}" is not UTF-8 text`, { path }, { cause: error });
				if (hasErrorCode(error, "FS_TOO_LARGE")) {
					const cap = effectiveCap(this.config.maxBytes, access);
					throw new RemoteError("workspace-file/too-large", `"${path}" exceeds the ${cap} byte cap`, {
						path,
						limit: cap
					}, { cause: error });
				}
				throw error;
			}
		}
	};
})();
/** Effective byte cap for one read, bounded by the exec-host connection's message limit when remote. */
function effectiveCap(configured, { remote }) {
	if (remote === void 0) return configured;
	const messageCap = Math.max(1, remote.maxMessageBytes - 4096);
	return Math.min(configured, messageCap);
}
/**
* Match a backend error by its code alone: the error class belongs to whichever
* `dsh-fs` instance the provider loaded, so no class identity is shared across
* the package boundary.
*/
function hasErrorCode(error, code) {
	return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
//#endregion
export { DesktopFiles, WorkspaceFiles, WorkspaceFiles as default };
