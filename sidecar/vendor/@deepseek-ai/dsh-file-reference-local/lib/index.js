import z from "@deepseek-ai/schemastery";
import { HarnessError } from "@deepseek-ai/dsh-error";
import FileReferenceService, { FILE_REFERENCE_PROMPT } from "@deepseek-ai/dsh-file-reference";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { z as z$1 } from "zod";
import "@deepseek-ai/dsh-file-reference/grammar";
//#region lib/types/list-workspace-entries.js
/**
* Reads of one workspace tree for `@file` completion. {@link listWorkspaceEntries} is self-contained, so the same function
* reads the Harness host through `node:fs/promises` and an execution host through `ctx.execHosts.define()`.
*
* @module @deepseek-ai/dsh-file-reference-local/src/list-workspace-entries
*/
/** Valid result of {@link listWorkspaceEntries}. */
const workspaceEntriesSchema = z$1.array(z$1.object({
	path: z$1.string(),
	kind: z$1.enum(["file", "directory"])
}));
/**
* Read the regular files and directories of one workspace tree in name order, without following symbolic links.
* A traversal returns each entry's path relative to the root. A directory listing returns each entry's path as the
* request's `directory` followed by the entry's name, and returns nothing for a directory that is outside the root,
* lies inside an excluded directory, is reached through a symbolic link, is missing, or cannot be read.
*
* Sent as source text through `ctx.execHosts.define()`, so it references only its parameters and JavaScript globals.
*
* @param request - the root, the traversal or directory to read, and the entry bounds.
* @param host - filesystem and path access of the machine that holds the tree, and cancellation.
* @returns entries with `/`-separated paths: at most `maxEntries` of a traversal, and at most what `host.limits` lets
*   one message hold.
* @throws the filesystem error when a traversal cannot read its root, so a caller never takes an unreadable workspace
*   for an empty one, and the abort reason once `host.signal` aborts. An unreadable directory below the root contributes
*   no entries.
*/
async function listWorkspaceEntries(request, host) {
	host.signal.throwIfAborted();
	const root = host.path.resolve(request.root);
	const excluded = new Set(request.excludedDirectories);
	const maxEntries = request.kind === "tree" ? request.maxEntries : Number.POSITIVE_INFINITY;
	let messageBytes = Number.POSITIVE_INFINITY;
	if (host.limits !== void 0) messageBytes = host.limits.maxMessageBytes - 4096;
	const entries = [];
	if (maxEntries <= 0) return entries;
	const directories = [];
	if (request.kind === "tree") directories.push({
		absolute: root,
		display: ""
	});
	else {
		const absolute = host.path.resolve(root, request.directory);
		const fromRoot = host.path.relative(root, absolute);
		if (fromRoot === ".." || fromRoot.startsWith(`..${host.path.sep}`)) return entries;
		/* v8 ignore next -- only Windows can produce a cross-volume absolute relative path */
		if (host.path.isAbsolute(fromRoot)) return entries;
		let current = root;
		for (const segment of fromRoot.split(host.path.sep).filter(Boolean)) {
			if (excluded.has(segment)) return entries;
			current = host.path.join(current, segment);
			try {
				const status = await host.fs.lstat(current);
				host.signal.throwIfAborted();
				if (status.isSymbolicLink() || !status.isDirectory()) return entries;
			} catch (_missing) {
				host.signal.throwIfAborted();
				return entries;
			}
		}
		directories.push({
			absolute,
			display: request.directory
		});
	}
	for (const directory of directories) {
		host.signal.throwIfAborted();
		let listed;
		try {
			listed = await host.fs.readdir(directory.absolute, { withFileTypes: true });
		} catch (error) {
			host.signal.throwIfAborted();
			if (request.kind === "tree" && directory.absolute === root) throw error;
			continue;
		}
		host.signal.throwIfAborted();
		listed.sort((left, right) => Number(left.name > right.name) - Number(left.name < right.name));
		for (const entry of listed) {
			const isDirectory = entry.isDirectory();
			if (isDirectory && excluded.has(entry.name)) continue;
			if (!isDirectory && !entry.isFile()) continue;
			if (request.kind === "directory" && !request.hidden && entry.name.startsWith(".")) continue;
			const path = `${directory.display}${entry.name}`;
			messageBytes -= 2 * path.length + 64;
			if (messageBytes < 0) return entries;
			entries.push({
				path,
				kind: isDirectory ? "directory" : "file"
			});
			if (entries.length >= maxEntries) return entries;
			if (request.kind === "tree" && isDirectory) directories.push({
				absolute: host.path.join(directory.absolute, entry.name),
				display: `${path}/`
			});
		}
	}
	return entries;
}
//#endregion
//#region lib/types/search.js
/**
* Workspace discovery for `@file` completion. The index contains paths
* only: selected values remain ordinary prompt text and file contents stay
* behind the model-facing `read` tool.
*
* @module @deepseek-ai/dsh-file-reference-local/src/search
*/
/** Default maximum entries retained in one workspace search index. */
const DEFAULT_FILE_SEARCH_MAX_ENTRIES = 5e4;
/**
* Directory basenames omitted from traversal unless the deployment overrides
* them: version-control and dependency stores plus build-output names that no
* ecosystem also uses for sources. Generated files carry the basenames of the
* sources that produced them, so an unfiltered tree both spends the entry
* budget twice and ranks `dist/x.js` beside `src/x.ts` for every query.
*
* `lib` is deliberately absent: Ruby gems and many npm packages keep their
* sources there, and excluding it would make `@` miss those sources entirely
* and silently. A workspace that builds into `lib` adds it through
* `excludedDirectories`.
*/
const DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES = [
	".git",
	"node_modules",
	"dist",
	"build",
	"out",
	"coverage",
	"target",
	".next",
	".nuxt",
	".turbo",
	".venv",
	"__pycache__",
	".pytest_cache",
	".mypy_cache",
	".gradle"
];
/**
* Read a tree of the Harness host's own filesystem.
* @param request - the traversal or directory to read.
* @param signal - cancels the read.
* @returns the entries {@link listWorkspaceEntries} reports for the request.
*/
const readLocalWorkspace = (request, signal) => listWorkspaceEntries(request, {
	fs,
	path,
	signal
});
/**
* Cancellable, reusable fuzzy index rooted at one agent working directory,
* on the machine its reader reaches. Directory-scoped queries list live
* state; bare fuzzy queries share one bounded traversal. Only the first
* query of a workspace waits for that traversal — an invalidated index keeps
* answering while its replacement builds behind the caret.
*/
var WorkspaceFileSearch = class {
	root;
	config;
	read;
	settled;
	/** The traversal in flight. */
	generation;
	/** Monotonic invalidation counter; a settled index below it is stale. */
	invalidations = 0;
	/** Aborted by {@link dispose}; cancels the traversal and every directory listing in flight. */
	lifetime = new AbortController();
	/**
	* @param root - absolute workspace root on the machine `read` reaches.
	* @param config - result and entry limits, and excluded directory basenames.
	* @param read - reads the tree: {@link readLocalWorkspace}, or a run on an execution host.
	*/
	constructor(root, config, read) {
		this.root = root;
		this.config = config;
		this.read = read;
		if (!Number.isSafeInteger(config.maxResults) || config.maxResults <= 0) throw new Error("file search maxResults must be a positive safe integer");
		if (!Number.isSafeInteger(config.maxEntries) || config.maxEntries <= 0) throw new Error("file search maxEntries must be a positive safe integer");
		if (config.excludedDirectories.some((name) => name.length === 0 || name.includes("/") || name.includes("\\"))) throw new Error("file search excludedDirectories entries must be non-empty directory basenames");
	}
	/**
	* Return ranked path candidates for the current token.
	* @param rawQuery - path text following `@` or `@"`.
	* @param signal - cancels this caller's wait without killing an index shared by a newer query.
	* @returns at most `maxResults` deterministic candidates.
	*/
	async list(rawQuery, signal) {
		signal.throwIfAborted();
		if (this.lifetime.signal.aborted) return [];
		const query = rawQuery.replaceAll("\\", "/");
		const slash = query.lastIndexOf("/");
		if (query === "" || slash >= 0) {
			const directory = slash < 0 ? "" : query.slice(0, slash + 1);
			const fragment = slash < 0 ? "" : query.slice(slash + 1);
			return this.listDirectory(directory, fragment, signal);
		}
		return rankCandidates((await this.indexFor(signal)).filter((candidate) => visibleForGlobalQuery(candidate.path, query)), query, this.config.maxResults);
	}
	/**
	* Mark the index stale so a later bare query observes a fresh tree.
	*
	* The stale entries are kept and keep answering: a rebuild costs one
	* traversal of the whole workspace, and putting that in front of the caret
	* is what a caller invalidating on every tool result would otherwise pay.
	*/
	invalidate() {
		this.invalidations += 1;
	}
	/**
	* Abort the traversal and the directory listings in flight, and make later queries return no candidates. The
	* aborted reads settle on their own; the owner of the reader waits for them.
	*/
	dispose() {
		this.lifetime.abort(/* @__PURE__ */ new Error("file search index disposed"));
		this.generation = void 0;
		this.settled = void 0;
	}
	/**
	* The entries a bare fuzzy query ranks. Only the first query of a workspace
	* waits for a traversal; afterwards a stale index answers immediately and
	* its replacement builds in the background.
	* @param signal - cancels this caller's wait without killing a shared traversal.
	* @returns indexed paths, at most one invalidation behind the tree.
	*/
	async indexFor(signal) {
		const settled = this.settled;
		if (settled === void 0) return waitForPromise(this.ensureIndex(), signal);
		if (settled.startedAt < this.invalidations) this.ensureIndex().catch(() => {});
		return settled.entries;
	}
	ensureIndex() {
		if (this.generation !== void 0) return this.generation;
		const startedAt = this.invalidations;
		const generation = this.read({
			kind: "tree",
			root: this.root,
			maxEntries: this.config.maxEntries,
			excludedDirectories: this.config.excludedDirectories
		}, this.lifetime.signal).then((entries) => {
			/* v8 ignore next -- disposal aborts this traversal, so it reaches the
			* rejection handler instead; the guard only covers a scan that finished
			* its last directory in the instant before the abort landed, and must
			* not hand a disposed index its entries back. */
			if (this.lifetime.signal.aborted) return entries;
			this.generation = void 0;
			this.settled = {
				entries,
				startedAt
			};
			return entries;
		}, (error) => {
			/* v8 ignore next -- dispose clears `generation` synchronously; this only protects an unexpected scan failure */
			if (this.generation === generation) this.generation = void 0;
			throw error;
		});
		this.generation = generation;
		return generation;
	}
	async listDirectory(displayDirectory, fragment, signal) {
		return rankCandidates(await this.read({
			kind: "directory",
			root: this.root,
			directory: displayDirectory,
			hidden: fragment.startsWith("."),
			excludedDirectories: this.config.excludedDirectories
		}, AbortSignal.any([signal, this.lifetime.signal])), fragment, this.config.maxResults);
	}
};
function visibleForGlobalQuery(path, query) {
	if (query.startsWith(".") || query.includes("/.")) return true;
	return !path.split("/").some((segment) => segment.startsWith("."));
}
function rankCandidates(candidates, query, limit) {
	const ranked = [];
	for (const candidate of candidates) {
		const score = scoreCandidate(candidate, query);
		if (score !== void 0) ranked.push({
			candidate,
			score
		});
	}
	ranked.sort((left, right) => right.score - left.score || kindRank(left.candidate.kind) - kindRank(right.candidate.kind) || (query === "" ? 0 : left.candidate.path.length - right.candidate.path.length) || compareText(left.candidate.path, right.candidate.path));
	return ranked.slice(0, limit).map((entry) => entry.candidate);
}
function scoreCandidate(candidate, query) {
	if (query === "") return 0;
	const path = candidate.path.toLowerCase();
	const name = path.slice(path.lastIndexOf("/") + 1);
	const needle = query.toLowerCase();
	const directoryBonus = candidate.kind === "directory" ? 25 : 0;
	if (name === needle) return 1e3 + directoryBonus;
	if (name.startsWith(needle)) return 900 + directoryBonus;
	if (name.includes(needle)) return 700 + directoryBonus;
	if (path.includes(needle)) return 500 + directoryBonus;
	const subsequence = subsequenceScore(path, needle);
	return subsequence === void 0 ? void 0 : 300 + subsequence + directoryBonus;
}
function subsequenceScore(target, query) {
	let targetIndex = 0;
	let gap = 0;
	for (const character of query) {
		const found = target.indexOf(character, targetIndex);
		if (found < 0) return void 0;
		gap += found - targetIndex;
		targetIndex = found + 1;
	}
	return Math.max(0, 100 - gap);
}
function kindRank(kind) {
	return kind === "directory" ? 0 : 1;
}
function compareText(left, right) {
	/* v8 ignore next -- entries and candidates are unique; host enumeration
	* order determines which comparison direction sort requests. */
	return left < right ? -1 : left > right ? 1 : 0;
}
function waitForPromise(promise, signal) {
	/* v8 ignore next -- `list()` checks this signal immediately before its synchronous call into this helper */
	if (signal.aborted) return Promise.reject(errorReason(signal.reason, "file search aborted"));
	return new Promise((resolvePromise, rejectPromise) => {
		const onAbort = () => {
			rejectPromise(errorReason(signal.reason, "file search aborted"));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then((value) => {
			signal.removeEventListener("abort", onAbort);
			resolvePromise(value);
		}, (error) => {
			signal.removeEventListener("abort", onAbort);
			rejectPromise(errorReason(error, "file search index failed"));
		});
	});
}
function errorReason(reason, fallback) {
	return reason instanceof Error ? reason : new Error(fallback, { cause: reason });
}
//#endregion
//#region lib/types/index.js
/**
* Implementation of `ctx.fileReferences` over the checkout a Session's tool calls target: the Harness host's own
* filesystem, or the selected execution host through the optional `ctx.execHosts` service.
*
* @module @deepseek-ai/dsh-file-reference-local
*/
/**
* Owner of the file-reference discovery service. Candidates come from the checkout the Session's tool calls target:
* its working directory on the Harness host, or the directory of the execution host its last `workspace-root/change`
* selected.
*/
var LocalFileReferenceService = class extends FileReferenceService {
	static inject = ["agents", "workingDirectory"];
	static Config = z.object({
		maxResults: z.number().step(1).min(1).default(20),
		maxEntries: z.number().step(1).min(1).default(DEFAULT_FILE_SEARCH_MAX_ENTRIES),
		excludedDirectories: z.array(z.string()).default([...DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES])
	});
	config;
	/** Each agent's index, with the execution host and directory it is rooted at; `host` is undefined for the Harness host. */
	searches = /* @__PURE__ */ new Map();
	execHostRead;
	/** Reads in flight on either machine; the plugin's disposal waits for them. */
	reads = /* @__PURE__ */ new Set();
	promptFibers = /* @__PURE__ */ new Map();
	promptDisposals = /* @__PURE__ */ new Set();
	/** Set when the plugin unloads; a lookup that resumes afterwards starts no read. */
	unloaded = false;
	constructor(ctx, config = {}) {
		super(ctx);
		this.config = {
			maxResults: config.maxResults ?? 20,
			maxEntries: config.maxEntries ?? 5e4,
			excludedDirectories: config.excludedDirectories ?? DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES
		};
		validateConfig(this.config);
		const installPrompt = (agent) => {
			const existing = this.promptFibers.get(agent);
			if (existing !== void 0) return existing;
			const fiber = agent.ctx.inject(["systemPrompt"], (scope) => {
				scope.systemPrompt.section({
					name: "context:file-reference",
					order: scope.systemPrompt.getSectionOrder("FILE_REFERENCE"),
					text: FILE_REFERENCE_PROMPT,
					retirement: "The instructions for context:file-reference no longer apply."
				});
			});
			this.promptFibers.set(agent, fiber);
			return fiber;
		};
		const disposePrompt = (agent) => {
			const fiber = this.promptFibers.get(agent);
			if (fiber === void 0) return;
			this.promptFibers.delete(agent);
			const task = fiber.dispose().catch((error) => {
				ctx.logger.warn(`file-reference-local: prompt cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
			});
			this.promptDisposals.add(task);
			task.finally(() => {
				this.promptDisposals.delete(task);
			});
		};
		ctx.inject(["execHosts"], (scope) => {
			this.execHostRead = {
				execHosts: scope.execHosts,
				run: scope.execHosts.define(listWorkspaceEntries, { result: workspaceEntriesSchema })
			};
			scope.effect(() => () => {
				this.execHostRead = void 0;
			}, "file-reference-local: execution-host read");
		});
		for (const agent of ctx.agents.list()) installPrompt(agent);
		ctx.on("agent/created", async ({ agent }) => {
			await installPrompt(agent);
		});
		ctx.on("agent/disposed", ({ agent }) => {
			this.searches.get(agent)?.search.dispose();
			this.searches.delete(agent);
			disposePrompt(agent);
		});
		ctx.on("session/event", (session, event) => {
			if (event.type !== "tool/result") return;
			const agent = ctx.agents.get(session.id);
			if (agent !== void 0) this.searches.get(agent)?.search.invalidate();
		});
		ctx.effect(() => async () => {
			this.unloaded = true;
			for (const { search } of this.searches.values()) search.dispose();
			this.searches.clear();
			const promptFibers = [...this.promptFibers.values()];
			this.promptFibers.clear();
			const reads = Promise.allSettled(this.reads);
			try {
				await Promise.all([...promptFibers.map((fiber) => fiber.dispose()), ...this.promptDisposals]);
			} finally {
				await reads;
			}
		}, "file-reference-local: search cache");
	}
	/**
	* List candidates of the checkout the agent's tool calls target.
	* @param agent - target agent, whose Session names the checkout.
	* @param query - path text following `@` or `@"`.
	* @param signal - caller cancellation.
	* @returns deterministic path-only candidates, relative to the checkout's directory unless the query is absolute;
	*   none once the plugin has unloaded.
	* @throws the failure of `ctx.workingDirectory.ensure` when no execution host is selected, such as
	*   `WorkingDirectoryError` `WORKING_DIRECTORY_UNAVAILABLE`.
	* @throws HarnessError `FILE_REFERENCE_HOST_UNAVAILABLE` when no execution-host registry is loaded, or the
	*   registry's own `HarnessError` when the host cannot run the read. Both arise only from a read of the selected
	*   execution host, which a directory query and the first bare query of a checkout need; a bare query of an indexed
	*   checkout answers from its index.
	* @throws the caller's abort reason; a bare query that waits for the first index wraps a reason that is not an
	*   `Error`.
	* @throws `Error` `file search index disposed` when a read the lookup waits for is cancelled: a later lookup found
	*   the agent's directory or execution host changed, the agent was disposed, or the plugin unloaded.
	*/
	async list(agent, query, signal) {
		let host = this.ctx.workingDirectory.host(agent.session);
		if (host === void 0) {
			await this.ctx.workingDirectory.ensure(agent, signal);
			if (this.unloaded) return [];
			host = this.ctx.workingDirectory.host(agent.session);
		}
		signal.throwIfAborted();
		const cwd = host === void 0 ? this.ctx.workingDirectory.get(agent.session) : host.cwd;
		let cached = this.searches.get(agent);
		if (cached?.cwd !== cwd || cached.host !== host?.id) {
			cached?.search.dispose();
			let read = readLocalWorkspace;
			if (host !== void 0) {
				const hostId = host.id;
				read = async (request, readSignal) => {
					const defined = this.execHostRead;
					if (defined === void 0) throw new HarnessError(`file references of execution host ${JSON.stringify(hostId)} are unavailable: no execution host registry is loaded`, "FILE_REFERENCE_HOST_UNAVAILABLE");
					try {
						return await defined.run(defined.execHosts.handle(hostId), request, {
							signal: readSignal,
							awaitStop: true
						});
					} catch (error) {
						readSignal.throwIfAborted();
						throw error;
					}
				};
			}
			cached = {
				host: host?.id,
				cwd,
				search: new WorkspaceFileSearch(cwd, this.config, this.tracked(read))
			};
			this.searches.set(agent, cached);
		}
		return cached.search.list(query, signal);
	}
	/** Record each read of a reader in {@link reads} until it settles. */
	tracked(read) {
		return (request, signal) => {
			const reading = read(request, signal);
			this.reads.add(reading);
			const settled = () => {
				this.reads.delete(reading);
			};
			reading.then(settled, settled);
			return reading;
		};
	}
};
function validateConfig(config) {
	if (!Number.isSafeInteger(config.maxResults) || config.maxResults <= 0) throw new Error("file-reference-local: maxResults must be a positive safe integer");
	if (!Number.isSafeInteger(config.maxEntries) || config.maxEntries <= 0) throw new Error("file-reference-local: maxEntries must be a positive safe integer");
	if (config.excludedDirectories.some((name) => name.length === 0 || name.includes("/") || name.includes("\\"))) throw new Error("file-reference-local: excludedDirectories entries must be non-empty directory basenames");
}
//#endregion
export { LocalFileReferenceService, LocalFileReferenceService as default };
