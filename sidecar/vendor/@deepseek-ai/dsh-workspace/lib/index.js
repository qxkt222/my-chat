import { randomUUID } from "node:crypto";
import { brandString } from "@deepseek-ai/dsh-brand";
import { mkdir, realpath, stat } from "node:fs/promises";
import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import pLimit from "p-limit";
import { HarnessError } from "@deepseek-ai/dsh-error";
import { posix, win32 } from "node:path";
import { z as z$1 } from "zod";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
//#region lib/types/deletion.js
/**
* Deletion set of a permanent Session deletion: the requested Session and
* every subagent and side-conversation descendant reachable from it.
* @module @deepseek-ai/dsh-workspace/src/deletion
*/
/**
* Collect the Sessions one deletion removes. Starting at `rootId`, the walk
* follows `parentSession` links only into children whose `origin` is
* `subagent` or `side`; ordinary forks, including historical ones that still
* name a source in `parentSession`, and `rewind` children stay out of the set.
* @param rootId - the Session the caller asked to delete.
* @param headers - every known Session header; duplicate ids are harmless.
* @returns the root first, then descendants in breadth-first order, without duplicates.
*/
function collectDeletionSet(rootId, headers) {
	const children = /* @__PURE__ */ new Map();
	for (const header of headers) {
		if (header.parentSession === void 0) continue;
		if (header.origin !== "subagent" && header.origin !== "side") continue;
		const siblings = children.get(header.parentSession);
		if (siblings === void 0) children.set(header.parentSession, [header.id]);
		else if (!siblings.includes(header.id)) siblings.push(header.id);
	}
	const collected = [rootId];
	const seen = new Set(collected);
	for (let index = 0; index < collected.length; index += 1) for (const child of children.get(collected[index]) ?? []) {
		if (seen.has(child)) continue;
		seen.add(child);
		collected.push(child);
	}
	return collected;
}
//#endregion
//#region lib/types/entity.js
/**
* Package-private workspace entity: the single {@link Workspace}
* implementation. Holds a record snapshot that is swapped in place after each
* durable mutation; every write funnels through the private `mutate` so
* `updatedAt` stamping and invalid-account pruning happen exactly once.
* Not re-exported from the package entrypoint — consumers see only the
* `Workspace` interface.
* @module @deepseek-ai/dsh-workspace/src/entity
*/
/** An insertSessionBefore request named a session or anchor not on the account (storage failures stay plain errors). */
var WorkspaceMoveInvalidError = class extends Error {
	/**
	* @param message - Which id was unaccounted and where.
	*/
	constructor(message) {
		super(message);
		this.name = "WorkspaceMoveInvalidError";
	}
};
/**
* An attachSession request named a session that another workspace already accounts. Nothing was written.
* Code `WORKSPACE_SESSION_OWNED`.
*/
var WorkspaceSessionOwnedError = class extends HarnessError {
	sessionId;
	ownerId;
	/**
	* @param sessionId - The session that stays where it is.
	* @param ownerId - The workspace that accounts it.
	*/
	constructor(sessionId, ownerId) {
		super(`cannot attach session '${sessionId}': workspace '${ownerId}' already accounts it`, "WORKSPACE_SESSION_OWNED");
		this.sessionId = sessionId;
		this.ownerId = ownerId;
	}
};
/**
* Narrow a stored record to the current form.
* @param id - The record's key, for the failure message.
* @param record - The record as the table stores it.
* @returns the same record.
* @throws when the record still has the version 2 form, which the registry rewrites before it builds any entity.
*/
function currentWorkspaceRecord(id, record) {
	if ("path" in record) throw new Error(`workspace '${id}' still has its version 2 record`);
	return record;
}
/** Chain-slot abort sentinel thrown by the update fn when the record needs no change; only `mutate` observes it. */
const unchangedSentinel = /* @__PURE__ */ new Error("workspace record unchanged (internal sentinel)");
/** The single {@link Workspace} implementation; constructed only by the registry. */
var WorkspaceEntity = class {
	host;
	id;
	record;
	/**
	* @param host - Registry-owned table and header index.
	* @param id - The record's stable id.
	* @param record - The validated record snapshot loaded or just written.
	*/
	constructor(host, id, record) {
		this.host = host;
		this.id = id;
		this.record = record;
	}
	get defaultEnvironmentId() {
		return this.record.defaultEnvironmentId;
	}
	get title() {
		return this.record.title;
	}
	get createdAt() {
		return this.record.createdAt;
	}
	get updatedAt() {
		return this.record.updatedAt;
	}
	get sessionIds() {
		return this.record.sessionIds.filter((id) => this.host.sessionIndexed(id));
	}
	/**
	* Tell whether the durable account names a session, indexed or not.
	* @param sessionId - Session id.
	* @returns whether this workspace owns the id.
	*/
	accounts(sessionId) {
		return this.record.sessionIds.includes(sessionId);
	}
	/** Reads the registry's startup and attach-time header index without persistence I/O. */
	getSessionHeaders() {
		return this.sessionIds.map((id) => this.host.sessionHeader(id));
	}
	async setTitle(title) {
		await this.mutate((record) => ({
			...record,
			title
		}));
	}
	async attachSession(sessionId) {
		if (!this.record.sessionIds.includes(sessionId)) await this.host.readSessionHeader(sessionId);
		await this.mutate((record) => {
			if (record.sessionIds.includes(sessionId)) return record;
			for (const [ownerId, other] of this.host.table().entries()) if (ownerId !== this.id && other.sessionIds.includes(sessionId)) throw new WorkspaceSessionOwnedError(sessionId, ownerId);
			return {
				...record,
				sessionIds: [sessionId, ...record.sessionIds]
			};
		});
	}
	async insertSessionBefore(sessionId, beforeSessionId) {
		await this.mutate((record) => {
			if (!record.sessionIds.includes(sessionId)) throw new WorkspaceMoveInvalidError(`cannot move session '${sessionId}' in workspace '${this.id}': the session is not accounted`);
			if (beforeSessionId !== void 0 && !record.sessionIds.includes(beforeSessionId)) throw new WorkspaceMoveInvalidError(`cannot move session '${sessionId}' before '${beforeSessionId}' in workspace '${this.id}': the anchor session is not accounted`);
			if (beforeSessionId === sessionId) return record;
			const without = record.sessionIds.filter((id) => id !== sessionId);
			const at = beforeSessionId === void 0 ? without.length : without.indexOf(beforeSessionId);
			const sessionIds = [
				...without.slice(0, at),
				sessionId,
				...without.slice(at)
			];
			return sessionIds.every((id, index) => id === record.sessionIds[index]) ? record : {
				...record,
				sessionIds
			};
		});
	}
	async detachSession(sessionId) {
		await this.mutate((record) => record.sessionIds.includes(sessionId) ? {
			...record,
			sessionIds: record.sessionIds.filter((id) => id !== sessionId)
		} : record);
	}
	/**
	* Decide membership against the value current in the serialized update. Returning the same value
	* skips storage and notification only when pruning also leaves it unchanged.
	*/
	async mutate(fn) {
		let next;
		try {
			next = currentWorkspaceRecord(this.id, await this.host.table().update(this.id, (stored) => {
				const current = currentWorkspaceRecord(this.id, stored);
				const changed = fn(current);
				const sessionIds = changed.sessionIds.filter((id) => this.host.sessionIndexed(id));
				if (changed === current && sessionIds.length === current.sessionIds.length) throw unchangedSentinel;
				return {
					...changed,
					sessionIds,
					updatedAt: (/* @__PURE__ */ new Date()).toISOString()
				};
			}));
		} catch (error) {
			if (error === unchangedSentinel) return;
			throw error;
		}
		this.record = next;
	}
};
//#endregion
//#region lib/types/paths.js
/**
* Path canonicalization for workspace identity.
* @module @deepseek-ai/dsh-workspace/src/paths
*/
/**
* Check whether a path names one fixed Host location without process cwd or
* current-drive resolution.
* @param path - Candidate Workspace path.
* @param platform - Host platform; injectable for deterministic path tests.
* @returns Whether the path is fully qualified on that platform.
*/
function fullyQualifiedWorkspacePath(path, platform = process.platform) {
	if (platform !== "win32") return posix.isAbsolute(path);
	const root = win32.parse(path).root;
	return win32.isAbsolute(path) && root !== "\\" && root !== "/";
}
/**
* Derive a non-empty default title from a canonical Workspace path.
* @param path - Canonical Workspace path.
* @param platform - Host platform; injectable for deterministic path tests.
* @returns The final segment when present, otherwise the complete root spelling.
*/
function defaultWorkspaceTitle(path, platform = process.platform) {
	const pathApi = platform === "win32" ? win32 : posix;
	return pathApi.basename(path) || pathApi.parse(path).root;
}
/**
* Canonicalize a fully qualified directory path via `fs.realpath`: trailing
* slashes, `..` segments, and symlinks are all resolved. This is the ONE
* directory canon of the package: environment resources are stored
* canonicalized, and `create` and `resolveByPath` find the workspaces that
* start in a directory by string equality of canonicalized paths. Several
* workspaces may start in one directory, and membership compares no
* directory. Relative paths reject before `realpath` can resolve them from the
* Host cwd or current Windows drive. A path that does not exist rejects with
* the original `ENOENT` — this is `create`'s reject path (a workspace must
* start in an existing directory).
* @param path - The path to canonicalize.
* @returns the canonical absolute path.
*/
async function realpathNormalize(path) {
	if (!fullyQualifiedWorkspacePath(path)) throw new TypeError(`Workspace path is not fully qualified: '${path}'`);
	return await realpath(path);
}
//#endregion
//#region lib/types/environments.js
/**
* Environments of the workspace domain (`ctx.workspaceRegistry.environments`):
* every read and write of the `environments` table. Consumers reach the
* reads and the resource write through the registry; creating and deleting a
* record are package-private, and the registry orders them with the writes of
* the workspace that owns the record.
* @module @deepseek-ai/dsh-workspace/src/environments
*/
/** An environment read or write named an id the registry holds no record for. Code `ENVIRONMENT_UNKNOWN`. */
var EnvironmentUnknownError = class extends HarnessError {
	environmentId;
	/**
	* @param environmentId - The unknown environment id.
	*/
	constructor(environmentId) {
		super(`no environment has the id '${environmentId}'`, "ENVIRONMENT_UNKNOWN");
		this.environmentId = environmentId;
	}
};
/**
* An environment write gave no directory, the same directory twice, or a path that is not an existing directory.
* Code `ENVIRONMENT_RESOURCES_INVALID`.
*/
var EnvironmentResourcesInvalidError = class extends HarnessError {
	/**
	* @param message - Which directory was refused and why.
	* @param options - The filesystem failure, when one caused the refusal.
	*/
	constructor(message, options) {
		super(message, "ENVIRONMENT_RESOURCES_INVALID", options);
	}
};
/**
* Detach a stored record into the public snapshot.
* @param id - The record's key.
* @param record - The stored record.
* @returns the snapshot consumers read.
*/
function environmentOf(id, record) {
	return {
		id,
		resources: record.resources,
		createdAt: record.createdAt,
		updatedAt: record.updatedAt
	};
}
/**
* Read the main directory of an environment: where a new Session of the workspace that owns it starts.
* This function is the one place that reads it from the order of the resources.
* @param environment - The environment.
* @returns the physical absolute path of its first resource.
*/
function mainDirectoryOf(environment) {
	return environment.resources[0].path;
}
/**
* Resolve one path to its physical directory.
* @param path - Fully qualified path of an existing directory.
* @returns the `fs.realpath` of the directory.
* @throws EnvironmentResourcesInvalidError when the path is relative, does not resolve, or names no directory.
*/
async function physicalDirectory(path) {
	let physical;
	let directory;
	try {
		physical = await realpathNormalize(path);
		directory = (await stat(physical)).isDirectory();
	} catch (error) {
		throw new EnvironmentResourcesInvalidError(`environment directory '${path}' does not resolve to a directory`, { cause: error });
	}
	if (!directory) throw new EnvironmentResourcesInvalidError(`environment directory '${path}' is not a directory`);
	return physical;
}
/**
* Whether a path names an existing directory now, by the rule of {@link physicalDirectory}.
* @param path - Path of a directory resource.
* @returns false when the path is relative, does not resolve, or names no directory.
*/
function resolvesToDirectory(path) {
	return physicalDirectory(path).then(() => true, () => false);
}
/**
* Resolve one requested resource to the record to store. A directory the environment already stores keeps its
* stored path without a filesystem check; any other directory is resolved to its physical path.
* @param resource - The requested resource.
* @param stored - Paths of the directories the environment stores now.
* @returns the resource to store.
* @throws EnvironmentResourcesInvalidError when a new directory does not resolve to an existing directory.
*/
async function storedResource(resource, stored) {
	const directory = resource;
	return {
		kind: "dir",
		path: stored.has(directory.path) ? directory.path : await physicalDirectory(directory.path)
	};
}
/**
* Build the stored resource tuple.
* @param resources - Resources with physical paths, in list order.
* @returns the tuple.
* @throws EnvironmentResourcesInvalidError when the list is empty or names one directory twice.
*/
function resourceTuple(resources) {
	const [main, ...rest] = resources;
	if (main === void 0) throw new EnvironmentResourcesInvalidError("an environment needs at least one directory");
	const paths = resources.map((resource) => resource.path);
	const repeated = paths.find((path, index) => paths.indexOf(path) !== index);
	if (repeated !== void 0) throw new EnvironmentResourcesInvalidError(`environment directory '${repeated}' is listed twice`);
	return [main, ...rest];
}
/**
* The single {@link EnvironmentStore} implementation and the only code that
* reads or writes the `environments` table. The registry constructs it and
* decides when a record is created or deleted; consumers receive it typed as
* {@link EnvironmentStore}, which has neither operation. Reads come from the
* open domain; {@link setResources} runs in the registry's operation queue,
* and the registry calls the other writes from inside that queue.
*/
var Environments = class {
	host;
	/**
	* @param host - Registry-owned table and operation queue.
	*/
	constructor(host) {
		this.host = host;
	}
	get(id) {
		const record = this.host.table().get(id);
		return record === void 0 ? void 0 : environmentOf(id, record);
	}
	require(id) {
		const environment = this.get(id);
		if (environment === void 0) throw new EnvironmentUnknownError(id);
		return environment;
	}
	mainDirectory(id) {
		return mainDirectoryOf(this.require(id));
	}
	setResources(id, resources) {
		return this.host.enqueue(async () => {
			const table = this.host.table();
			const current = table.get(id);
			if (current === void 0) throw new EnvironmentUnknownError(id);
			const stored = new Set(current.resources.map((resource) => resource.path));
			const physical = [];
			for (const resource of resources) physical.push(await storedResource(resource, stored));
			const tuple = resourceTuple(physical);
			return environmentOf(id, await table.update(id, (record) => ({
				...record,
				resources: tuple,
				updatedAt: (/* @__PURE__ */ new Date()).toISOString()
			})));
		});
	}
	async unavailable(resources) {
		const found = [];
		for (const resource of resources) if (!await resolvesToDirectory(resource.path)) found.push(resource);
		return found;
	}
	/**
	* Mint the id of an environment that {@link create} is about to store, so the registry can name it in the
	* workspace record before either record is written.
	* @returns a new id.
	*/
	newId() {
		return brandString(randomUUID());
	}
	/**
	* Store one environment whose only resource is `directory`.
	* @param id - Id from {@link newId}.
	* @param directory - Physical path of the main directory.
	* @param times - Creation and update times of the record.
	* @returns completion of the write; rejects with the storage failure.
	*/
	async create(id, directory, times) {
		await this.host.table().put(id, {
			resources: [{
				kind: "dir",
				path: directory
			}],
			createdAt: times.createdAt,
			updatedAt: times.updatedAt
		});
	}
	/**
	* Delete one environment record.
	* @param id - The environment.
	* @returns completion of the write; rejects with the storage failure.
	*/
	async delete(id) {
		await this.host.table().delete(id);
	}
	/**
	* Delete every environment record whose id is not in `owned`.
	* @param owned - Ids that workspace records name.
	* @returns completion of the writes; rejects with the first storage failure.
	*/
	async deleteExcept(owned) {
		const table = this.host.table();
		for (const id of [...table.keys()]) if (!owned.has(id)) await table.delete(id);
	}
};
//#endregion
//#region lib/types/spec.js
/**
* The workspace domain declaration: record schemas and the `defineDomain` spec
* the registry opens. The zod schemas validate the stored format at the
* durability boundary and are the direct source of a future RPC wire projection.
* @module @deepseek-ai/dsh-workspace/src/spec
*/
/** Workspace id schema at the durable boundary; branding has no runtime representation. */
const workspaceId = z$1.string().transform((value) => value);
/** Environment id schema at the durable boundary; branding has no runtime representation. */
const environmentId = z$1.string().transform((value) => value);
const sessionId = z$1.string().transform((value) => brandString(value));
/**
* Stored form of one resource of an environment. `kind` names what the
* resource is; a record that lacks it or names another kind is invalid.
*/
const environmentResource = z$1.object({
	kind: z$1.literal("dir"),
	path: z$1.string()
});
/**
* Stored form of one environment. `resources` holds at least one physical
* absolute directory and its first entry is the main directory; timestamps
* are ISO-8601 strings.
*/
const environmentRecord = z$1.object({
	resources: z$1.tuple([environmentResource], environmentResource),
	createdAt: z$1.string(),
	updatedAt: z$1.string()
});
/**
* Stored form of one workspace record. `defaultEnvironmentId` names the record of
* the `environments` table that this workspace owns; `sessionIds` is the
* ordered ownership account (array order is display order); timestamps are
* ISO-8601 strings.
*/
const workspaceRecord = z$1.object({
	title: z$1.string(),
	defaultEnvironmentId: environmentId,
	sessionIds: z$1.array(sessionId),
	createdAt: z$1.string(),
	updatedAt: z$1.string()
});
/**
* Workspace record of domain version 2, which owned one directory: `path` is
* the `fs.realpath` canon stamped at create. The registry rewrites each such
* record at startup; no other reader meets one.
*/
const directoryWorkspaceRecord = z$1.object({
	path: z$1.string(),
	title: z$1.string(),
	sessionIds: z$1.array(sessionId),
	createdAt: z$1.string(),
	updatedAt: z$1.string()
});
/**
* What the `workspaces` table can hold on the medium: a current record, or a
* version 2 record until the registry's startup rewrite replaces it. The
* current form is tried first, and a version 2 record fails it for want of
* `defaultEnvironmentId`.
*/
const storedWorkspaceRecord = z$1.union([workspaceRecord, directoryWorkspaceRecord]);
/**
* Recoverable two-write mutation marker. The marker is persisted before the
* record/order pair can diverge, so startup can distinguish an interrupted
* registry operation from unexplained medium corruption.
*/
const workspacePendingMutation = z$1.discriminatedUnion("operation", [z$1.object({
	operation: z$1.literal("create"),
	workspaceId
}), z$1.object({
	operation: z$1.literal("delete"),
	workspaceId
})]);
/**
* Durable registry state. `initialized` distinguishes a valid empty registry
* from one that still needs the header-only history bootstrap;
* `workspaceIds` is the authoritative display order. `archivedSessionIds` is
* the registry-global archive set layered over workspace accounting: an
* archived session keeps its `sessionIds` slot (unarchiving must restore the
* position), so the set never participates in the one-owner accounting
* invariant. `pinnedSessionIds` is the registry-global pin set in pin order
* (most recently pinned first); pinning and archival are mutually
* exclusive, so archiving drops the session's pin. Both session sets are
* defaulted so records written before the fields parse unchanged.
*/
const workspaceDomainState = z$1.object({
	initialized: z$1.boolean(),
	/** First-use Workspace identity, retained after its registration is deleted. */
	defaultWorkspaceId: workspaceId.optional(),
	workspaceIds: z$1.array(workspaceId),
	archivedSessionIds: z$1.array(sessionId).default([]),
	pinnedSessionIds: z$1.array(sessionId).default([]),
	pendingMutation: workspacePendingMutation.optional()
});
/**
* The workspace domain spec: the `workspaces` table keyed by
* {@link WorkspaceId}, the `environments` table keyed by {@link EnvironmentId},
* and the bootstrap/order singleton. Version 3 gives a workspace a default
* environment in place of its directory; a version 2 unit opens too, and the
* registry rewrites its records before it serves any. The registry opens this
* through `ctx.storage.domain`; the spec object is the single source of the
* domain's identity, version, and schemas.
*/
const workspaceDomainSpec = defineDomain({
	name: "workspace",
	version: 3,
	compatibleVersions: [2],
	global: {
		schema: workspaceDomainState,
		initial: {
			initialized: false,
			workspaceIds: [],
			archivedSessionIds: [],
			pinnedSessionIds: []
		}
	},
	tables: {
		workspaces: domainTable(storedWorkspaceRecord),
		environments: domainTable(environmentRecord)
	}
});
//#endregion
//#region lib/types/index.js
/**
* Workspace entity registry (`ctx.workspaceRegistry`): durable workspace
* records, stable registry order, session membership by id, and the
* environment each workspace owns, over the domain data form.
* @module @deepseek-ai/dsh-workspace
*/
/**
* Brand a string as a {@link WorkspaceId}.
* @param id - Raw workspace id string.
* @returns the same string, branded at compile time.
*/
function WorkspaceId(id) {
	return id;
}
/**
* An archiveSession, pinSession, or deleteSession request named a session
* neither live nor in session persistence — a definite miss only; storage
* faults propagate as themselves.
*/
var WorkspaceUnknownSessionError = class extends Error {
	sessionId;
	/**
	* @param sessionId - The unknown session id.
	* @param verb - The registry operation that named the session.
	*/
	constructor(sessionId, verb) {
		super(`cannot ${verb} session '${sessionId}': live sessions and session persistence hold no such session`);
		this.sessionId = sessionId;
		this.name = "WorkspaceUnknownSessionError";
	}
};
/**
* An archiveSession request named a session that at least one
* `workspace/session-activity` listener reported active. Nothing was written;
* `activity` names what must stop before the session can be archived.
*/
var WorkspaceActiveSessionError = class extends Error {
	sessionId;
	activity;
	/**
	* @param sessionId - The active session id.
	* @param activity - The reported activity, in listener order.
	*/
	constructor(sessionId, activity) {
		super(`cannot archive session '${sessionId}': the session is active (${activity.map((entry) => entry.kind).join(", ")})`);
		this.sessionId = sessionId;
		this.activity = activity;
		this.name = "WorkspaceActiveSessionError";
	}
};
/** A pinSession request named a session currently in the archive set; pinning and archival are mutually exclusive. */
var WorkspaceArchivedSessionPinError = class extends Error {
	sessionId;
	/**
	* @param sessionId - The archived session id.
	*/
	constructor(sessionId) {
		super(`cannot pin session '${sessionId}': the session is archived`);
		this.sessionId = sessionId;
		this.name = "WorkspaceArchivedSessionPinError";
	}
};
/**
* A deleteSession request named a subagent Session. A subagent is deleted
* only together with the Session that created it. Nothing was written.
*/
var WorkspaceSessionDeleteOriginError = class extends Error {
	sessionId;
	/**
	* @param sessionId - The subagent Session id.
	*/
	constructor(sessionId) {
		super(`cannot delete session '${sessionId}': a subagent session is deleted only with the session that created it`);
		this.sessionId = sessionId;
		this.name = "WorkspaceSessionDeleteOriginError";
	}
};
/**
* A deleteSession request found that session persistence cannot delete
* Sessions (`capabilities().delete` is false). Nothing was written.
*/
var WorkspaceSessionDeleteUnsupportedError = class extends Error {
	sessionId;
	/**
	* @param sessionId - The Session the caller asked to delete.
	*/
	constructor(sessionId) {
		super(`cannot delete session '${sessionId}': the session persistence backend does not support deletion`);
		this.sessionId = sessionId;
		this.name = "WorkspaceSessionDeleteUnsupportedError";
	}
};
/**
* A deleteSession request waited `deleteReleaseTimeoutMs` for the
* `workspace/session-stop` listeners to release the deletion set's live
* holders. Nothing was written; the release keeps running in the background,
* so a retry can succeed once it finishes.
*/
var WorkspaceSessionReleaseTimeoutError = class extends Error {
	sessionId;
	sessionIds;
	timeoutMs;
	/**
	* @param sessionId - The Session the caller asked to delete.
	* @param sessionIds - The deletion set whose release did not finish.
	* @param timeoutMs - The release wait that elapsed.
	*/
	constructor(sessionId, sessionIds, timeoutMs) {
		super(`cannot delete session '${sessionId}': releasing session(s) ${sessionIds.join(", ")} did not finish within ${String(timeoutMs)} ms`);
		this.sessionId = sessionId;
		this.sessionIds = sessionIds;
		this.timeoutMs = timeoutMs;
		this.name = "WorkspaceSessionReleaseTimeoutError";
	}
};
/**
* A deletion failed after it held every member's write lock: stored history
* could not be removed, or removing the deleted members from the registry
* failed. Members that still exist keep their registry state; members already
* removed from session persistence stay removed. Work that
* `workspace/session-stop` listeners stopped is not restarted.
*/
var WorkspaceSessionDeleteFailedError = class extends Error {
	sessionId;
	remainingSessionIds;
	/**
	* @param sessionId - The Session the caller asked to delete.
	* @param remainingSessionIds - Members of the deletion set that still exist;
	*   the whole set when removing members from the registry failed.
	* @param cause - The failure that stopped the deletion.
	*/
	constructor(sessionId, remainingSessionIds, cause) {
		super(`deleting session '${sessionId}' failed; session(s) ${remainingSessionIds.join(", ")} still exist`, { cause });
		this.sessionId = sessionId;
		this.remainingSessionIds = remainingSessionIds;
		this.name = "WorkspaceSessionDeleteFailedError";
	}
};
/**
* An archiveAllSessions request found at least one member that a
* `workspace/session-activity` listener reported active. Nothing was written;
* `sessions` lists every active member with what must stop first.
*/
var WorkspaceActiveSessionsError = class extends Error {
	workspaceId;
	sessions;
	/**
	* @param workspaceId - The Workspace whose Sessions were requested.
	* @param sessions - Every active member, in Workspace order.
	*/
	constructor(workspaceId, sessions) {
		super(`cannot archive the sessions of workspace '${workspaceId}': ${String(sessions.length)} session(s) are active (${sessions.map((entry) => entry.sessionId).join(", ")})`);
		this.workspaceId = workspaceId;
		this.sessions = sessions;
		this.name = "WorkspaceActiveSessionsError";
	}
};
/** A workspace reorder named a source or anchor absent from the durable registry order. */
var WorkspaceOrderInvalidError = class extends Error {
	workspaceId;
	/**
	* @param workspaceId - Missing source or anchor id.
	*/
	constructor(workspaceId) {
		super(`cannot reorder unknown workspace '${workspaceId}'`);
		this.workspaceId = workspaceId;
		this.name = "WorkspaceOrderInvalidError";
	}
};
/** Default maximum Session cwd resolutions in flight during the history bootstrap. */
const DEFAULT_INDEX_CONCURRENCY = 4;
/** Default wait for `workspace/session-stop` listeners during a deletion. */
const DEFAULT_DELETE_RELEASE_TIMEOUT_MS = 3e3;
/**
* Canonicalize one Session cwd for the history bootstrap. Resolution never rejects.
* @param cwd - Directory a stored Session header records.
* @returns the physical directory, or `undefined` when the cwd is relative, does not resolve, or names no directory.
*/
async function resolveSessionCwd(cwd) {
	try {
		const path = await realpathNormalize(cwd);
		return (await stat(path)).isDirectory() ? path : void 0;
	} catch {
		return;
	}
}
const sameIds = (left, right) => left.length === right.length && left.every((id, index) => id === right[index]);
const compareHeaders = (left, right) => right.createdAt - left.createdAt || String(left.id).localeCompare(String(right.id));
/**
* Durable workspace registry. Startup waits for `sessionPersistence`, gives
* every version 2 record a default environment, indexes the stored Session
* headers, and completes the one-time history bootstrap before the service
* becomes active. The persistence dependency is mandatory so an unavailable
* peer can never be mistaken for an empty history and commit the initialized
* marker.
*/
var WorkspaceRegistry = class WorkspaceRegistry extends Service {
	static inject = ["storageDomain", "sessionPersistence"];
	static Config = z.object({
		indexConcurrency: z.natural().min(1).default(DEFAULT_INDEX_CONCURRENCY),
		deleteReleaseTimeoutMs: z.natural().min(1).default(DEFAULT_DELETE_RELEASE_TIMEOUT_MS)
	});
	table;
	environmentTable;
	global;
	state;
	/** Bounds Session cwd resolutions of the history bootstrap. */
	indexLimit;
	deleteReleaseTimeoutMs;
	entities = /* @__PURE__ */ new Map();
	headers = /* @__PURE__ */ new Map();
	operationTail = Promise.resolve();
	/** Serializes Session deletions so their release and removal steps never interleave. */
	deletionTail = Promise.resolve();
	/**
	* The environments. Each workspace names exactly one as its default
	* environment and no two workspaces name the same one: the registry
	* creates an environment with its workspace and deletes it with its
	* workspace, so this store only reads one and replaces its resources.
	*/
	environments;
	/** The same store with the record writes that this registry orders with its workspace writes. */
	environmentRecords;
	host = {
		table: () => this.requireTable(),
		sessionIndexed: (id) => this.headers.has(id),
		readSessionHeader: (id) => this.readSessionHeader(id),
		sessionHeader: (id) => {
			const header = this.headers.get(id);
			/* v8 ignore next 3 -- `sessionIds` returns indexed ids only. */
			if (header === void 0) throw new Error(`workspace member '${id}' has no indexed session header`);
			return header;
		}
	};
	/**
	* @param ctx - the owning plugin context.
	* @param config - header indexing deployment policy.
	*/
	constructor(ctx, config = {}) {
		super(ctx, "workspaceRegistry");
		const resolved = WorkspaceRegistry.Config(config);
		this.indexLimit = pLimit(resolved.indexConcurrency);
		this.deleteReleaseTimeoutMs = resolved.deleteReleaseTimeoutMs;
		this.environmentRecords = new Environments({
			table: () => this.requireEnvironmentTable(),
			enqueue: (operation) => this.enqueueOperation(operation)
		});
		this.environments = this.environmentRecords;
	}
	/** Open the domain, rewrite version 2 records, finish bootstrap when required, and rebuild the ordered cache. */
	async [Service.init]() {
		const domain = await this.ctx.storageDomain.open(workspaceDomainSpec);
		this.ctx.effect(() => async () => {
			await this.deletionTail;
			await domain.close();
		}, "workspace.domainClose");
		this.table = domain.table("workspaces");
		this.environmentTable = domain.table("environments");
		this.global = domain.global;
		this.state = domain.global.get();
		await this.recoverPendingMutation();
		await this.rewriteDirectoryRecords();
		await this.removeUnownedEnvironments();
		this.validateStoredState(this.state);
		if (!this.state.initialized) {
			const headers = await this.listStoredHeaders();
			this.replaceHeaderIndex(headers);
			await this.bootstrap(headers);
		} else if (this.table.size > 0) this.replaceHeaderIndex(await this.listStoredHeaders());
		this.indexLiveSessions();
		this.validateStoredState(this.requireState());
		this.rebuildEntities();
		this.reportFilteredCandidates();
	}
	/**
	* Create a workspace for an existing directory, or return the first one in
	* registry order whose default environment has that directory as its main
	* directory. The fully qualified path is canonicalized through
	* `fs.realpath`; a relative, nonexistent, or non-directory path rejects. A
	* returned existing workspace keeps its title. A new workspace gets a new
	* environment of its own whose only resource is the directory, and is
	* prepended to the durable registry order.
	* @param path - Existing directory new Sessions start in, in a fully qualified path spelling.
	* @param title - Display title used only when a new record is created.
	* @returns the existing or newly durable workspace.
	*/
	async create(path, title) {
		const canonical = await realpathNormalize(path);
		if (!(await stat(canonical)).isDirectory()) throw new Error(`cannot create a workspace at '${canonical}': path is not a directory`);
		return await this.enqueueOperation(() => this.createCanonical(canonical, title));
	}
	/**
	* Initialize the default Workspace only while both the registry and Session
	* history are empty. Repeated requests reuse its durable identity; deleting
	* that registration permanently disables automatic creation.
	* @param resolveDirectory - resolve the absolute directory; called only for
	* eligible creation, inside the registry mutation queue. Missing directories
	* are created recursively before registration, and the initial title is the
	* requested directory's own final segment — not the canonical one, so a
	* symlink at that path does not retitle the Workspace after its target. The
	* directory becomes the only resource of the Workspace's default environment.
	* After resolution, caller cancellation does not roll back creation or registration.
	* @returns the initialized Workspace, or undefined when automatic creation is ineligible.
	*/
	initializeDefault(resolveDirectory) {
		return this.enqueueOperation(async () => {
			const state = this.requireState();
			if (state.defaultWorkspaceId !== void 0) return this.entities.get(state.defaultWorkspaceId);
			const sessions = this.ctx.get("sessions");
			if (sessions === void 0) throw new Error("default Workspace initialization requires the Session store");
			if (state.workspaceIds.length > 0 || state.archivedSessionIds.length > 0 || sessions.list().length > 0 || (await this.listStoredHeaders()).length > 0) return void 0;
			const path = await resolveDirectory();
			if (!fullyQualifiedWorkspacePath(path)) throw new TypeError(`Workspace path is not fully qualified: '${path}'`);
			await mkdir(path, { recursive: true });
			const canonical = await realpathNormalize(path);
			if ((await this.listStoredHeaders()).length > 0 || sessions.list().length > 0) return void 0;
			return this.createCanonical(canonical, defaultWorkspaceTitle(path), true);
		});
	}
	/**
	* Look up a workspace by id.
	* @param id - Workspace id.
	* @returns the workspace, or `undefined` when unknown.
	*/
	get(id) {
		return this.entities.get(id);
	}
	/**
	* Synchronous workspace projection in durable registry order. Every
	* entity's `sessionIds` getter is already filtered by the startup/live
	* header index; this method performs no persistence reads.
	* @returns a fresh ordered array of workspace entities.
	*/
	list() {
		return this.requireState().workspaceIds.map((id) => {
			const entity = this.entities.get(id);
			if (entity === void 0) throw new Error(`workspace registry order references missing workspace '${id}'`);
			return entity;
		});
	}
	/**
	* Delete one workspace registration and its environment while retaining
	* every directory and every session log. A Session that followed the
	* environment keeps its own directory and the record in its log, and has
	* no other directory from then on. The durable order is updated before
	* the table deletion; a failed table write restores the prior order and
	* keeps the entity published. Unknown ids are an idempotent no-op for
	* domain callers.
	* @param id - Workspace registration to remove.
	* @returns `true` when a record was deleted, `false` when it was unknown.
	*/
	delete(id) {
		return this.enqueueOperation(() => this.deleteKnown(id));
	}
	/**
	* Move one workspace within the durable display order, DOM-insertBefore-like.
	* With an anchor it lands before that workspace; without one it appends.
	* @param id - Workspace to move.
	* @param beforeId - Workspace anchor; omitted appends.
	* @returns the complete committed workspace order.
	*/
	insertBefore(id, beforeId) {
		return this.enqueueOperation(async () => {
			const state = this.requireState();
			if (!state.workspaceIds.includes(id)) throw new WorkspaceOrderInvalidError(id);
			if (beforeId !== void 0 && !state.workspaceIds.includes(beforeId)) throw new WorkspaceOrderInvalidError(beforeId);
			if (beforeId === id) return state.workspaceIds;
			const without = state.workspaceIds.filter((workspaceId) => workspaceId !== id);
			const at = beforeId === void 0 ? without.length : without.indexOf(beforeId);
			const workspaceIds = [
				...without.slice(0, at),
				id,
				...without.slice(at)
			];
			if (sameIds(workspaceIds, state.workspaceIds)) return state.workspaceIds;
			await this.setState({
				...state,
				workspaceIds
			});
			return workspaceIds;
		});
	}
	/**
	* The registry-global archive set: sessions hidden from every grouping
	* surface. Archiving never touches workspace accounting — an archived
	* session keeps its `sessionIds` slot so unarchiving restores its position.
	* @returns the archived session ids in archive order.
	*/
	get archivedSessionIds() {
		return this.requireState().archivedSessionIds;
	}
	/**
	* Archive one session durably. The session must exist (live or in session
	* persistence); its workspace accounting — or lack of one — is irrelevant.
	* Without `stopActivity` the session must also be inactive: the
	* `workspace/session-activity` waterfall is asked once, and any reported
	* activity rejects with {@link WorkspaceActiveSessionError} before anything
	* is written. With `stopActivity` the archive is written without an
	* activity check, and the `workspace/session-stop` providers are then asked
	* to stop the session's work: the durable archive set is what a provider's
	* `agent/pre-step` gate reads, so every wake the stops induce is already
	* blocked. Archiving drops the session's pin in the same durable write
	* (pinning and archival are mutually exclusive). An already archived id
	* resolves without writing, asking, or stopping.
	* @param sessionId - The session to archive.
	* @param options - Whether running work is stopped instead of refusing.
	* @returns resolution after durability, any stop requests, and follow-up admission.
	*/
	archiveSession(sessionId, options = {}) {
		return this.enqueueOperation(async () => {
			if (this.requireState().archivedSessionIds.includes(sessionId)) return;
			if (!await this.sessionKnown(sessionId)) throw new WorkspaceUnknownSessionError(sessionId, "archive");
			if (options.stopActivity !== true) {
				const activity = await this.ctx.waterfall("workspace/session-activity", { sessionId }, () => Promise.resolve([]));
				if (activity.length > 0) throw new WorkspaceActiveSessionError(sessionId, activity);
			}
			const state = this.requireState();
			await this.setState({
				...state,
				archivedSessionIds: [...state.archivedSessionIds, sessionId],
				pinnedSessionIds: state.pinnedSessionIds.filter((id) => id !== sessionId)
			});
			if (options.stopActivity === true) await this.stopSessionActivity(sessionId);
			await this.admitArchiveFollowUp(sessionId);
		});
	}
	/**
	* Archive every unarchived Session the Workspace accounts, in one durable
	* write that also drops those Sessions' pins. Archived members, the Workspace
	* itself, and every accounting slot stay as they are, so each Session can be
	* unarchived individually back to its position. The
	* `workspace/session-activity` waterfall is asked once per candidate; when
	* any candidate is active the call rejects with
	* {@link WorkspaceActiveSessionsError} and writes nothing. A later Workspace
	* deletion leaves the archive set unchanged.
	* @param workspaceId - The Workspace whose Sessions are archived.
	* @returns the newly archived Session ids in Workspace order (empty when none
	*   remained), or `undefined` when no Workspace has that id.
	*/
	archiveAllSessions(workspaceId) {
		return this.enqueueOperation(async () => {
			const entity = this.entities.get(workspaceId);
			if (entity === void 0) return void 0;
			const archived = new Set(this.requireState().archivedSessionIds);
			const candidates = entity.sessionIds.filter((id) => !archived.has(id));
			if (candidates.length === 0) return [];
			const active = [];
			for (const sessionId of candidates) {
				const activity = await this.ctx.waterfall("workspace/session-activity", { sessionId }, () => Promise.resolve([]));
				if (activity.length > 0) active.push({
					sessionId,
					activity
				});
			}
			if (active.length > 0) throw new WorkspaceActiveSessionsError(workspaceId, active);
			const state = this.requireState();
			const added = new Set(candidates);
			await this.setState({
				...state,
				archivedSessionIds: [...state.archivedSessionIds, ...candidates],
				pinnedSessionIds: state.pinnedSessionIds.filter((id) => !added.has(id))
			});
			await Promise.all(candidates.map((sessionId) => this.admitArchiveFollowUp(sessionId)));
			return candidates;
		});
	}
	/**
	* Unarchive one session durably by dropping it from the registry-global
	* archive set; the accounting slot was never touched, so the session
	* returns to its recorded position. Unarchiving runs no session-existence
	* check because removing an id cannot introduce an unknown one, so an
	* entry whose session is gone still resolves. An id that is not archived
	* resolves without writing.
	* @param sessionId - The session to unarchive.
	* @returns resolution after durability.
	*/
	unarchiveSession(sessionId) {
		return this.enqueueOperation(async () => {
			const state = this.requireState();
			if (!state.archivedSessionIds.includes(sessionId)) return;
			await this.ctx.parallel("workspace/session-unarchiving", { sessionId });
			await this.setState({
				...state,
				archivedSessionIds: state.archivedSessionIds.filter((id) => id !== sessionId)
			});
		});
	}
	/**
	* The registry-global pin set: sessions surfaced ahead of every unpinned
	* session on grouping surfaces. Pinning never touches workspace accounting.
	* @returns Session ids in pin order (most recently pinned first).
	*/
	get pinnedSessionIds() {
		return this.requireState().pinnedSessionIds;
	}
	/**
	* Pin one session durably, prepending it to the registry-global pin set.
	* The session must exist (live or in session persistence) and must not be
	* archived. An already pinned id resolves without writing or reordering.
	* @param sessionId - The session to pin.
	* @returns resolution after durability.
	*/
	pinSession(sessionId) {
		return this.enqueueOperation(async () => {
			if (this.requireState().pinnedSessionIds.includes(sessionId)) return;
			if (this.requireState().archivedSessionIds.includes(sessionId)) throw new WorkspaceArchivedSessionPinError(sessionId);
			if (!await this.sessionKnown(sessionId)) throw new WorkspaceUnknownSessionError(sessionId, "pin");
			const state = this.requireState();
			await this.setState({
				...state,
				pinnedSessionIds: [sessionId, ...state.pinnedSessionIds]
			});
		});
	}
	/**
	* Unpin one session durably by dropping it from the registry-global pin
	* set. Unpinning runs no session-existence check because removing an id
	* cannot introduce an unknown one, so an entry whose session is gone still
	* resolves. An id that is not pinned resolves without writing.
	* @param sessionId - The session to unpin.
	* @returns resolution after durability.
	*/
	unpinSession(sessionId) {
		return this.enqueueOperation(async () => {
			const state = this.requireState();
			if (!state.pinnedSessionIds.includes(sessionId)) return;
			await this.setState({
				...state,
				pinnedSessionIds: state.pinnedSessionIds.filter((id) => id !== sessionId)
			});
		});
	}
	/**
	* Permanently delete one Session together with its subagent and
	* side-conversation descendants, removing their stored history and every
	* registry reference. Deletions run one at a time, outside the queue of
	* other registry writes.
	*
	* Before anything is written the root must exist and must not be a
	* subagent whose creator still exists and session persistence must support
	* deletion. The registry dispatches `workspace/session-stop` for the whole
	* set, waits up to `deleteReleaseTimeoutMs`, and then takes each member's
	* write lock; a stop that does not finish in time or a member still owned
	* by another process refuses the deletion before any state changes. With
	* every lock held it removes the stored history, descendants first. It
	* then checks which members are gone and removes those from the header
	* index, their Workspace accounts, and the archive and pin sets; members
	* that still exist keep their registry state. `workspace/session-deleted`
	* announces the gone members, which is a subset of the set when some
	* member survives. The registry writes no state while
	* the deletion runs, so admission is not blocked, and a crash mid-deletion
	* is not recovered. The deletion dispatches no `workspace/session-archived`
	* and asks no `workspace/session-activity` provider.
	* @param sessionId - The Session to delete.
	* @returns the deleted Session ids, root first.
	* @throws {WorkspaceUnknownSessionError} when the root does not exist.
	* @throws {WorkspaceSessionDeleteOriginError} when the root is a subagent whose creator still exists.
	* @throws {WorkspaceSessionDeleteUnsupportedError} when session persistence cannot delete.
	* @throws {WorkspaceSessionReleaseTimeoutError} when releasing the live holders does not finish in time.
	* @throws {SessionAlreadyOwnedError} when another process holds a member's write lock.
	* @throws {WorkspaceSessionDeleteFailedError} when removing stored history or registry references fails.
	*/
	deleteSession(sessionId) {
		const result = this.deletionTail.then(() => this.deleteSerialized(sessionId));
		this.deletionTail = result.then(() => {}, () => {});
		return result;
	}
	async deleteSerialized(rootId) {
		const persistence = this.ctx.sessionPersistence;
		const root = await this.knownHeader(rootId);
		if (root === void 0) throw new WorkspaceUnknownSessionError(rootId, "delete");
		if (root.origin === "subagent" && root.parentSession !== void 0 && await this.sessionKnown(root.parentSession)) throw new WorkspaceSessionDeleteOriginError(rootId);
		if (!persistence.capabilities().delete) throw new WorkspaceSessionDeleteUnsupportedError(rootId);
		const sessionIds = collectDeletionSet(rootId, [...await this.listStoredHeaders(), ...(this.ctx.get("sessions")?.list() ?? []).map((session) => session.header)]);
		let reservations = [];
		try {
			reservations = await this.acquireDeletionReservations(rootId, sessionIds);
			if (!await this.sessionKnown(rootId)) throw new WorkspaceUnknownSessionError(rootId, "delete");
			let failure;
			try {
				for (const reservation of [...reservations].reverse()) await reservation.delete();
			} catch (error) {
				failure = { cause: error };
			}
			let remaining;
			try {
				const forgotten = await this.enqueueOperation(() => this.forgetDeletedSessions(sessionIds));
				remaining = forgotten.remaining;
				this.announceDeletion(forgotten.gone);
			} catch (error) {
				throw new WorkspaceSessionDeleteFailedError(rootId, sessionIds, failure === void 0 ? error : new AggregateError([failure.cause, error], `deleting session '${rootId}' and updating the registry both failed`));
			}
			if (failure !== void 0 || remaining.length > 0) throw new WorkspaceSessionDeleteFailedError(rootId, remaining, failure?.cause ?? /* @__PURE__ */ new Error(`session(s) ${remaining.join(", ")} still exist after deletion`));
			return sessionIds;
		} finally {
			await this.releaseReservations(reservations);
		}
	}
	/**
	* Stop the deletion set and take every member's write lock. A stop timeout
	* or a lock held by another process throws; every reservation already
	* taken is released first.
	*/
	async acquireDeletionReservations(rootId, sessionIds) {
		await this.stopDeletionSet(rootId, sessionIds);
		const persistence = this.ctx.sessionPersistence;
		const reservations = [];
		try {
			for (const id of sessionIds) reservations.push(await persistence.reserveDeletion(id));
			return reservations;
		} catch (error) {
			await this.releaseReservations(reservations);
			throw error;
		}
	}
	/** Release reservations, logging failures instead of masking the deletion outcome. */
	async releaseReservations(reservations) {
		for (const reservation of reservations) try {
			await reservation.release();
		} catch (error) {
			this.ctx.logger.warn(`workspace: releasing a session deletion reservation failed: ${String(error)}`);
		}
	}
	/** Dispatch `workspace/session-deleted` for the members confirmed gone. */
	announceDeletion(gone) {
		if (gone.length === 0) return;
		this.ctx.parallel("workspace/session-deleted", { sessionIds: gone }).catch((error) => {
			this.logListenerFailures(error, `announcing the deletion of session(s) ${gone.join(", ")} failed`);
		});
	}
	/**
	* Dispatch `workspace/session-stop` for a deletion set and wait for it up to
	* the configured timeout. A stop that outlives the timeout keeps running;
	* its failures are logged whenever they settle.
	*/
	async stopDeletionSet(rootId, sessionIds) {
		const released = this.ctx.parallel("workspace/session-stop", { sessionIds }).then(() => true, (error) => {
			this.logListenerFailures(error, `stopping deleted session(s) ${sessionIds.join(", ")} failed`);
			return true;
		});
		let timer;
		const timedOut = new Promise((resolve) => {
			timer = setTimeout(() => {
				resolve(false);
			}, this.deleteReleaseTimeoutMs);
		});
		try {
			if (!await Promise.race([released, timedOut])) throw new WorkspaceSessionReleaseTimeoutError(rootId, sessionIds, this.deleteReleaseTimeoutMs);
		} finally {
			clearTimeout(timer);
		}
	}
	/**
	* Remove the members of a deletion set that no longer exist from the header
	* index, every Workspace account, and the archive and pin sets. Members that
	* still exist keep their registry state.
	* @param sessionIds - The deletion set.
	* @returns the members that no longer exist and the members that still exist.
	*/
	async forgetDeletedSessions(sessionIds) {
		const remaining = [];
		const gone = /* @__PURE__ */ new Set();
		for (const id of sessionIds) if (this.ctx.get("sessions")?.get(id) !== void 0 || await this.ctx.sessionPersistence.stat(id) !== void 0) remaining.push(id);
		else gone.add(id);
		if (gone.size === 0) return {
			gone: [],
			remaining
		};
		for (const id of gone) this.headers.delete(id);
		for (const entity of this.entities.values()) {
			const record = currentWorkspaceRecord(entity.id, this.requireTable().get(entity.id));
			for (const id of record.sessionIds) if (gone.has(id)) await entity.detachSession(id);
		}
		const state = this.requireState();
		await this.setState({
			...state,
			archivedSessionIds: state.archivedSessionIds.filter((id) => !gone.has(id)),
			pinnedSessionIds: state.pinnedSessionIds.filter((id) => !gone.has(id))
		});
		return {
			gone: [...gone],
			remaining
		};
	}
	/** Log each listener failure that `ctx.parallel` aggregated. */
	logListenerFailures(error, message) {
		for (const failure of listenerFailures(error)) this.ctx.logger.warn(`workspace: ${message}: ${String(failure)}`);
	}
	/** The live or stored header of a Session, or `undefined` for a definite miss. */
	async knownHeader(id) {
		const live = this.ctx.get("sessions")?.get(id);
		if (live !== void 0) return live.header;
		if (!await this.sessionKnown(id)) return void 0;
		return this.headers.get(id);
	}
	/**
	* Whether a session is live, header-indexed, or present in a fresh
	* persistence listing. Only a definite miss returns false — a failing
	* `sessionPersistence.list()` propagates so storage faults never
	* masquerade as an unknown session.
	*/
	async sessionKnown(id) {
		if (this.ctx.get("sessions")?.get(id) !== void 0) return true;
		if (this.headers.has(id)) return true;
		this.indexHeaders(await this.listStoredHeaders());
		return this.headers.has(id);
	}
	/** Dispatch `workspace/session-archived` for a newly archived Session; a listener failure is logged without undoing archival. */
	async admitArchiveFollowUp(sessionId) {
		try {
			await this.ctx.parallel("workspace/session-archived", { sessionId });
		} catch (error) {
			this.ctx.logger.warn("Session archived, but archive follow-up admission failed: %s", error);
		}
	}
	/** Request every provider's stop; a failing provider is logged, never a reason to keep the session visible. */
	async stopSessionActivity(sessionId) {
		try {
			await this.ctx.parallel("workspace/session-stop", { sessionIds: [sessionId] });
		} catch (error) {
			this.logListenerFailures(error, `stopping session '${sessionId}' for archive failed`);
		}
	}
	/**
	* Find the workspace new Sessions in a directory belong to, without creating
	* or mutating anything. A missing path rejects during `realpath`.
	* @param path - Existing directory path in a fully qualified spelling.
	* @returns the first workspace in registry order whose default environment has the canonical path as its
	*   main directory, or `undefined` when none has.
	*/
	async resolveByPath(path) {
		return this.startingIn(await realpathNormalize(path)).at(0);
	}
	/**
	* Find every workspace that starts in a directory, without creating or mutating anything. Several
	* workspaces may start in one directory, so a caller that needs exactly one decides what several mean.
	* A missing path rejects during `realpath`.
	* @param path - Existing directory path in a fully qualified spelling.
	* @returns the workspaces, in registry order, whose default environment has the canonical path as its
	*   main directory; empty when none has.
	*/
	async findByMainDirectory(path) {
		return this.startingIn(await realpathNormalize(path));
	}
	/**
	* Find the workspace that accounts a Session, without persistence reads.
	* @param sessionId - Session id.
	* @returns the owning workspace, or `undefined` when no workspace accounts the id.
	*/
	resolveBySession(sessionId) {
		for (const entity of this.entities.values()) if (entity.accounts(sessionId)) return entity;
	}
	/** The workspaces, in registry order, whose default environment has `canonical` as its main directory. */
	startingIn(canonical) {
		const starting = [];
		for (const id of this.requireState().workspaceIds) {
			const entity = this.entities.get(id);
			if (entity !== void 0 && this.environments.mainDirectory(entity.defaultEnvironmentId) === canonical) starting.push(entity);
		}
		return starting;
	}
	async createCanonical(canonical, title, firstUse = false) {
		const existing = this.startingIn(canonical).at(0);
		if (existing !== void 0) return existing;
		const table = this.requireTable();
		const state = this.requireState();
		const id = brandString(randomUUID());
		const environmentId = this.environmentRecords.newId();
		const now = (/* @__PURE__ */ new Date()).toISOString();
		const record = {
			title: title ?? defaultWorkspaceTitle(canonical),
			defaultEnvironmentId: environmentId,
			sessionIds: [],
			createdAt: now,
			updatedAt: now
		};
		const entity = new WorkspaceEntity(this.host, id, record);
		this.entities.set(id, entity);
		const pendingState = {
			...state,
			pendingMutation: {
				operation: "create",
				workspaceId: id
			}
		};
		try {
			await this.setState(pendingState);
		} catch (error) {
			this.entities.delete(id);
			throw error;
		}
		try {
			await this.environmentRecords.create(environmentId, canonical, {
				createdAt: now,
				updatedAt: now
			});
			await table.put(id, record);
		} catch (error) {
			this.entities.delete(id);
			try {
				await this.environmentRecords.delete(environmentId);
				await this.setState(state);
			} catch (rollbackError) {
				throw new AggregateError([error, rollbackError], `workspace '${id}' record write and its rollback both failed; the pending marker remains recoverable`);
			}
			throw error;
		}
		try {
			await this.setState({
				...state,
				pendingMutation: void 0,
				initialized: true,
				...firstUse ? { defaultWorkspaceId: id } : {},
				workspaceIds: [id, ...state.workspaceIds]
			});
		} catch (error) {
			this.entities.delete(id);
			try {
				await table.delete(id);
				await this.environmentRecords.delete(environmentId);
			} catch (rollbackError) {
				throw new AggregateError([error, rollbackError], `workspace '${id}' order write and record rollback both failed; the pending marker remains recoverable`);
			}
			try {
				await this.setState(state);
			} catch (rollbackError) {
				throw new AggregateError([error, rollbackError], `workspace '${id}' order write and pending-marker rollback both failed`);
			}
			throw error;
		}
		return entity;
	}
	async deleteKnown(id) {
		const entity = this.entities.get(id);
		if (entity === void 0) return false;
		const state = this.requireState();
		const nextState = {
			...state,
			pendingMutation: void 0,
			initialized: true,
			workspaceIds: state.workspaceIds.filter((workspaceId) => workspaceId !== id)
		};
		await this.setState({
			...nextState,
			pendingMutation: {
				operation: "delete",
				workspaceId: id
			}
		});
		this.entities.delete(id);
		try {
			await this.requireTable().delete(id);
		} catch (error) {
			this.entities.set(id, entity);
			try {
				await this.setState(state);
			} catch (rollbackError) {
				this.entities.delete(id);
				throw new AggregateError([error, rollbackError], `workspace '${id}' record deletion and registry-order rollback both failed`);
			}
			throw error;
		}
		try {
			await this.environmentRecords.delete(entity.defaultEnvironmentId);
			await this.setState(nextState);
		} catch (error) {
			this.ctx.logger.warn(`workspace '${id}' was deleted but its environment or pending marker could not be cleared: ${String(error)}`);
		}
		return true;
	}
	/**
	* Complete the one mutation explicitly named by durable state. Unexplained
	* order/table divergence still reaches {@link validateStoredState} and
	* fails loud; this path never guesses which operation created a row from its shape alone.
	*/
	async recoverPendingMutation() {
		const state = this.requireState();
		const pending = state.pendingMutation;
		if (pending === void 0) return;
		if (state.workspaceIds.includes(pending.workspaceId)) throw new Error(`workspace domain is inconsistent: pending ${pending.operation} workspace '${pending.workspaceId}' is still present in registry order`);
		await this.requireTable().delete(pending.workspaceId);
		await this.removeUnownedEnvironments();
		await this.setState({
			...state,
			pendingMutation: void 0
		});
	}
	/**
	* Delete every environment that no workspace record names. Only a write
	* sequence that stopped halfway leaves one: a creation, a deletion, the
	* version 2 rewrite, or the history bootstrap. No operation of this
	* registry stores an environment without a workspace, so nothing but
	* Session logs can still refer to such a record, and those keep their
	* directories.
	*/
	async removeUnownedEnvironments() {
		const owned = /* @__PURE__ */ new Set();
		for (const [, record] of this.requireTable().entries()) if (!("path" in record)) owned.add(record.defaultEnvironmentId);
		await this.environmentRecords.deleteExcept(owned);
	}
	/**
	* Give every version 2 record a default environment: a new environment
	* whose only resource is the record's directory, then the record with
	* that environment's id in place of its directory. A rewrite that stopped
	* between the two writes repeats both at the next start, and
	* {@link removeUnownedEnvironments} deletes the environment the first
	* attempt stored.
	*/
	async rewriteDirectoryRecords() {
		const table = this.requireTable();
		for (const [id, record] of table.entries()) {
			if (!("path" in record)) continue;
			const defaultEnvironmentId = this.environmentRecords.newId();
			await this.environmentRecords.create(defaultEnvironmentId, record.path, {
				createdAt: record.createdAt,
				updatedAt: record.createdAt
			});
			await table.put(id, {
				title: record.title,
				defaultEnvironmentId,
				sessionIds: record.sessionIds,
				createdAt: record.createdAt,
				updatedAt: record.updatedAt
			});
		}
	}
	/**
	* Resolve the directory of each stored Session once per distinct cwd.
	* @param headers - Stored Session headers.
	* @returns the physical directory of every Session whose cwd names one.
	*/
	async resolveSessionPaths(headers) {
		const resolutions = /* @__PURE__ */ new Map();
		const resolutionOf = (cwd) => {
			let resolution = resolutions.get(cwd);
			if (resolution === void 0) {
				resolution = this.indexLimit(() => resolveSessionCwd(cwd));
				resolutions.set(cwd, resolution);
			}
			return resolution;
		};
		const paths = /* @__PURE__ */ new Map();
		await Promise.all(headers.map(async (header) => {
			if (header.cwd === void 0) return;
			const path = await resolutionOf(header.cwd);
			if (path !== void 0) paths.set(header.id, path);
		}));
		return paths;
	}
	async bootstrap(headers) {
		const table = this.requireTable();
		const state = this.requireState();
		const sessionPaths = await this.resolveSessionPaths(headers);
		const groupsByPath = /* @__PURE__ */ new Map();
		for (const header of headers) {
			const path = sessionPaths.get(header.id);
			if (path === void 0) continue;
			const group = groupsByPath.get(path);
			if (group === void 0) groupsByPath.set(path, [header]);
			else group.push(header);
		}
		const groups = [...groupsByPath].map(([path, groupHeaders]) => {
			groupHeaders.sort(compareHeaders);
			return {
				path,
				headers: groupHeaders,
				newestAt: groupHeaders[0].createdAt
			};
		}).sort((left, right) => right.newestAt - left.newestAt || left.path.localeCompare(right.path));
		const pathOf = /* @__PURE__ */ new Map();
		const byPath = /* @__PURE__ */ new Map();
		const accounted = /* @__PURE__ */ new Map();
		for (const [id, stored] of table.entries()) {
			const record = currentWorkspaceRecord(id, stored);
			const path = mainDirectoryOf(this.requireDefaultEnvironment(id, record));
			pathOf.set(id, path);
			if (!byPath.has(path)) byPath.set(path, id);
			for (const sessionId of record.sessionIds) accounted.set(sessionId, id);
		}
		for (const group of groups) {
			let id = byPath.get(group.path);
			if (id === void 0) {
				const sessionIds = group.headers.map((header) => header.id).filter((sessionId) => !accounted.has(sessionId));
				if (sessionIds.length === 0) continue;
				id = brandString(randomUUID());
				const createdAt = new Date(group.newestAt).toISOString();
				const defaultEnvironmentId = this.environmentRecords.newId();
				const record = {
					title: defaultWorkspaceTitle(group.path),
					defaultEnvironmentId,
					sessionIds,
					createdAt,
					updatedAt: createdAt
				};
				await this.environmentRecords.create(defaultEnvironmentId, group.path, {
					createdAt,
					updatedAt: createdAt
				});
				await table.put(id, record);
				pathOf.set(id, group.path);
				byPath.set(group.path, id);
				for (const sessionId of sessionIds) accounted.set(sessionId, id);
				continue;
			}
			const current = currentWorkspaceRecord(id, table.get(id));
			const historical = group.headers.map((header) => header.id).filter((sessionId) => accounted.get(sessionId) === void 0 || accounted.get(sessionId) === id);
			const historicalSet = new Set(historical);
			const sessionIds = [...historical, ...current.sessionIds.filter((sessionId) => !historicalSet.has(sessionId))];
			if (sameSessionIds(current.sessionIds, sessionIds)) continue;
			await table.update(id, (record) => ({
				...record,
				sessionIds,
				updatedAt: (/* @__PURE__ */ new Date()).toISOString()
			}));
			for (const sessionId of historical) accounted.set(sessionId, id);
		}
		const groupRank = new Map(groups.map((group) => [group.path, group.newestAt]));
		const rankOf = (id, record) => groupRank.get(pathOf.get(id)) ?? Date.parse(record.createdAt);
		const priorRank = new Map(state.workspaceIds.map((id, index) => [id, index]));
		const workspaceIds = [...table.entries()].sort(([leftId, left], [rightId, right]) => {
			return rankOf(rightId, right) - rankOf(leftId, left) || (priorRank.get(leftId) ?? Number.MAX_SAFE_INTEGER) - (priorRank.get(rightId) ?? Number.MAX_SAFE_INTEGER) || String(leftId).localeCompare(String(rightId));
		}).map(([id]) => id);
		if (!sameIds(state.workspaceIds, workspaceIds)) await this.setState({
			initialized: false,
			workspaceIds,
			archivedSessionIds: state.archivedSessionIds,
			pinnedSessionIds: state.pinnedSessionIds
		});
		await this.setState({
			initialized: true,
			workspaceIds,
			archivedSessionIds: state.archivedSessionIds,
			pinnedSessionIds: state.pinnedSessionIds
		});
	}
	validateStoredState(state) {
		const table = this.requireTable();
		const order = /* @__PURE__ */ new Set();
		for (const id of state.workspaceIds) {
			if (order.has(id)) throw new Error(`workspace domain is inconsistent: registry order repeats workspace '${id}'`);
			if (table.get(id) === void 0) throw new Error(`workspace domain is inconsistent: registry order references missing workspace '${id}'`);
			order.add(id);
		}
		if (state.initialized && order.size !== table.size) {
			const orphan = [...table.keys()].find((id) => !order.has(id));
			throw new Error(`workspace domain is inconsistent: workspace '${orphan}' is absent from registry order`);
		}
		const accounted = /* @__PURE__ */ new Map();
		const owners = /* @__PURE__ */ new Map();
		for (const [id, stored] of table.entries()) {
			const record = currentWorkspaceRecord(id, stored);
			this.requireDefaultEnvironment(id, record);
			const owner = owners.get(record.defaultEnvironmentId);
			if (owner !== void 0) throw new Error(`workspace domain is inconsistent: environment '${record.defaultEnvironmentId}' is named by both workspace '${owner}' and workspace '${id}'`);
			owners.set(record.defaultEnvironmentId, id);
			for (const sessionId of record.sessionIds) {
				const holder = accounted.get(sessionId);
				if (holder !== void 0) throw new Error(`workspace domain is inconsistent: session '${sessionId}' is accounted by both workspace '${holder}' and workspace '${id}'`);
				accounted.set(sessionId, id);
			}
		}
	}
	/** The stored default environment of a record; a record that names a missing one is an inconsistent domain. */
	requireDefaultEnvironment(id, record) {
		const profile = this.environments.get(record.defaultEnvironmentId);
		if (profile === void 0) throw new Error(`workspace domain is inconsistent: workspace '${id}' names the missing environment '${record.defaultEnvironmentId}'`);
		return profile;
	}
	rebuildEntities() {
		this.entities.clear();
		for (const id of this.requireState().workspaceIds) {
			const record = currentWorkspaceRecord(id, this.requireTable().get(id));
			this.entities.set(id, new WorkspaceEntity(this.host, id, record));
		}
	}
	replaceHeaderIndex(headers) {
		this.headers.clear();
		this.indexHeaders(headers);
	}
	/** Index headers by Session id; a later header of one id replaces the earlier one. */
	indexHeaders(headers) {
		for (const header of headers) this.headers.set(header.id, header);
	}
	/** Every stored session's header, projected from the persistence snapshot listing. */
	async listStoredHeaders() {
		return (await this.ctx.sessionPersistence.list()).map((snapshot) => snapshot.header);
	}
	indexLiveSessions() {
		const sessions = this.ctx.get("sessions");
		if (sessions === void 0) return;
		this.indexHeaders(sessions.list().map((session) => session.header));
	}
	reportFilteredCandidates() {
		for (const entity of this.entities.values()) {
			const record = currentWorkspaceRecord(entity.id, this.requireTable().get(entity.id));
			for (const sessionId of record.sessionIds) {
				if (this.headers.has(sessionId)) continue;
				this.ctx.logger.warn(`workspace '${entity.id}' filtered session '${sessionId}' from membership: session header is missing`);
			}
		}
	}
	async readSessionHeader(id) {
		const live = this.ctx.get("sessions")?.get(id);
		if (live !== void 0) {
			this.headers.set(id, live.header);
			return live.header;
		}
		const cached = this.headers.get(id);
		if (cached !== void 0) return cached;
		this.indexHeaders(await this.listStoredHeaders());
		const header = this.headers.get(id);
		if (header === void 0) throw new Error(`cannot validate session '${id}': session persistence holds no such session`);
		return header;
	}
	requireTable() {
		if (this.table === void 0) throw new Error("workspace registry is not started yet");
		return this.table;
	}
	requireEnvironmentTable() {
		if (this.environmentTable === void 0) throw new Error("workspace registry is not started yet");
		return this.environmentTable;
	}
	requireState() {
		if (this.state === void 0) throw new Error("workspace registry is not started yet");
		return this.state;
	}
	async setState(state) {
		await this.global.set(state);
		this.state = state;
	}
	enqueueOperation(operation) {
		const result = this.operationTail.then(async () => {
			await this.recoverPendingMutation();
			return await operation();
		});
		this.operationTail = result.then(() => {}, () => {});
		return result;
	}
};
const sameSessionIds = (left, right) => left.length === right.length && left.every((id, index) => id === right[index]);
/**
* Flatten the listener aggregations `ctx.parallel` nests: it wraps each
* rejection in its own `AggregateError`, so an owner that already aggregated
* its failures would otherwise be logged as one summary line.
*/
function listenerFailures(error) {
	if (!(error instanceof AggregateError)) return [error];
	return Array.from(error.errors).flatMap((failure) => listenerFailures(failure));
}
//#endregion
export { EnvironmentResourcesInvalidError, EnvironmentUnknownError, WorkspaceActiveSessionError, WorkspaceActiveSessionsError, WorkspaceArchivedSessionPinError, WorkspaceId, WorkspaceMoveInvalidError, WorkspaceOrderInvalidError, WorkspaceRegistry, WorkspaceRegistry as default, WorkspaceSessionDeleteFailedError, WorkspaceSessionDeleteOriginError, WorkspaceSessionDeleteUnsupportedError, WorkspaceSessionOwnedError, WorkspaceSessionReleaseTimeoutError, WorkspaceUnknownSessionError, realpathNormalize, workspaceDomainSpec, workspaceDomainState, workspaceRecord };
