import { isAbsolute } from "node:path";
import { Service } from "@deepseek-ai/cordis";
import { z } from "zod";
import z$1 from "@deepseek-ai/schemastery";
import { SandboxInvalidRootError } from "@deepseek-ai/dsh-sandbox";
//#region lib/types/session-mode.js
/**
* Projects sandbox/mode events over the deployment default for both model context and tool execution. A
* granted escalation takes precedence for that operation only.
* @see [The per-session store](../README.md#the-per-session-store)
* @module dsh-sandbox-policy/session-mode
*/
/** Every {@link SandboxMode}, for option advertisement and runtime validation of untrusted mode strings. */
const SANDBOX_MODES = [
	"read-only",
	"workspace-write",
	"danger-full-access"
];
/**
* THE write path for a session's sandbox-mode override: appends exactly one
* `sandbox/mode` event — the switch IS its event; nothing mutates mode state
* out of band. Takes effect on the session's next confined call (bash or fs)
* — consumers read the shared projection state.
* @param session - the session the override belongs to.
* @param mode - the mode every subsequent confined call in this session runs
*   under (until the next switch).
*/
function setSandboxMode(session, mode) {
	session.append("sandbox/mode", { mode });
}
//#endregion
//#region lib/types/index.js
/**
* Resolves one policy per operation for filesystem, shell and terminal enforcement. Publish that policy
* through the logged request context so replay sees the same mode and roots. Backends own enforcement.
* @see [Resolution precedence](../README.md#resolution-precedence)
* @module @deepseek-ai/dsh-sandbox-policy
*/
/** Whether a path is usable as an execution-world grant: absolute and free of NUL bytes. */
function isExecutionWorldPath(path) {
	return isAbsolute(path) && !path.includes("\0");
}
/**
* Validate and detach the configured extra writable directories. They stay in
* their execution-world spelling here: a local host must not canonicalize a
* remote path. The enforcing host validates each physical directory before granting.
* @param roots - the configured extra roots, or the empty schema default.
* @returns a frozen copy, or `undefined` when no extra grant exists.
*/
function resolveAdditionalWritableRoots(roots) {
	if (roots === void 0 || roots.length === 0) return void 0;
	for (const root of roots) if (!isAbsolute(root) || root.includes("\0")) throw new Error("sandbox-policy: writable directories must be absolute execution-world paths without NUL bytes");
	return Object.freeze([...new Set(roots)]);
}
/** Render the policy without claiming which capabilities are mounted. */
function renderPolicyContext(policy) {
	switch (policy.mode) {
		case "read-only": return "Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode. Do not refuse a required modification from this policy alone: try an available tool normally and follow any denial and escalation guidance it returns.";
		case "workspace-write": {
			const additional = policy.additionalWritableRoots;
			const extra = additional === void 0 ? "" : ` Additional writable directories: ${JSON.stringify(additional)}. On Windows, these additional grants apply to file tools only, not sandboxed processes.`;
			return `Current DSH file policy: workspace-write. Any available operation enforced by the DSH file sandbox may modify files under the session workspace: ${JSON.stringify(policy.workspaceRoot)}.${extra} Some platform temporary areas may also be writable.`;
		}
		case "danger-full-access": return "Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.";
		/* v8 ignore next 4 -- SandboxMode is a typed same-process closed union; this branch is only the static exhaustiveness guard. */
		default: {
			const mode = policy.mode;
			throw new Error(`unreachable sandbox mode: ${String(mode)}`);
		}
	}
}
/** The sandbox-mode projection's state schema (state equals the public shape). */
const sandboxModeStateSchema = z.union([
	z.literal("read-only"),
	z.literal("workspace-write"),
	z.literal("danger-full-access")
]).nullable();
/**
* The sandbox-policy service (`ctx.sandboxPolicy`). Owns the deployment
* default mode, fallback workspace root, session-scoped directory grants,
* transient execution-scoped escalation overrides (`registerExecutionMode`), and
* request-time policy section. Tool layers call {@link resolve} for each execution so a session's
* mode, any active parent execution escalation, and current workspace root travel together to every enforcing capability.
*/
var SandboxPolicyService = class extends Service {
	static Config = z$1.object({
		mode: z$1.union([
			"read-only",
			"workspace-write",
			"danger-full-access"
		]).default("read-only"),
		workspaceRoot: z$1.string(),
		additionalWritableRoots: z$1.array(z$1.string()).default([])
	});
	static inject = ["sessionProjections"];
	/** The deployment default mode — the fallback beneath a session override. */
	defaultMode;
	/** The absolute `workspace-write` fallback root for calls without a session cwd. */
	workspaceRoot;
	/** The frozen extra writable directories shared by every resolved policy, or `undefined` for none. */
	additionalWritableRoots;
	/** Independently owned grants for each live Session; never restored from its log. */
	writableRootRegistrations = /* @__PURE__ */ new WeakMap();
	/** Transient, non-persisted execution-token escalation overrides; cleared when the owning execution finishes. */
	executionModeOverrides = /* @__PURE__ */ new Map();
	sandboxModeProjectionHandle;
	constructor(ctx, config) {
		super(ctx, "sandboxPolicy");
		this.defaultMode = config.mode;
		const workspaceRoot = config.workspaceRoot ?? process.cwd();
		if (!isExecutionWorldPath(workspaceRoot)) throw new Error("sandbox-policy: workspace root must be an absolute execution-world path without NUL bytes");
		this.workspaceRoot = workspaceRoot;
		this.additionalWritableRoots = resolveAdditionalWritableRoots(config.additionalWritableRoots);
	}
	async [Service.init]() {
		const ctx = this.ctx;
		this.sandboxModeProjectionHandle = await ctx.sessionProjections.register({
			key: "sandboxMode",
			stateVersion: 1,
			stateSchema: sandboxModeStateSchema,
			init: () => null,
			apply: (state, event) => event.type === "sandbox/mode" ? event.data.mode : state
		});
		ctx.inject(["systemPrompt"], (scope) => {
			scope.systemPrompt.context({
				name: "sandbox:policy",
				order: scope.systemPrompt.getContextOrder("SANDBOX_POLICY"),
				text: (context) => {
					const session = context.agent?.session;
					return session === void 0 ? "" : renderPolicyContext(this.contextPolicy(session));
				}
			});
		});
	}
	/**
	* The policy the model reads: the resolved one or, while a selected execution host is the agent's only machine, the
	* policy that host's calls carry as `remoteSandboxPolicy` derives it: rooted at the selected directory, without this
	* machine's additional writable directories.
	*/
	contextPolicy(session) {
		const policy = this.resolve({ session });
		if (this.ctx.get("execHostPolicy")?.canSwitchHosts(session) !== false) return policy;
		const onlyHost = this.ctx.get("workingDirectory")?.host(session);
		if (onlyHost === void 0) return policy;
		return {
			mode: policy.mode,
			workspaceRoot: onlyHost.cwd
		};
	}
	/**
	* Scope an approved sandbox escalation to one enclosing execution token so
	* nested tool calls inherit it without re-prompting.
	* @param token - enclosing execution identity.
	* @param mode - approved sandbox mode for the duration of that execution.
	* @returns disposer that clears the scoped override when the execution settles.
	*/
	registerExecutionMode(token, mode) {
		this.executionModeOverrides.set(token, mode);
		return () => {
			this.executionModeOverrides.delete(token);
		};
	}
	/**
	* Resolve the complete policy for one capability call. Precedence from
	* highest to lowest: an approved explicit `mode`, an enclosing `parent`
	* execution token's registered escalation, the session's last `sandbox/mode`
	* event, and the deployment default. A session's working directory is its
	* workspace-write boundary, so a Host move of the Session moves the boundary;
	* the configured root is the fallback for agentless calls and, without the
	* working-directory service, sessions without a header directory. Configured
	* extra roots and this Session's active registrations are snapshotted
	* together; existing operations and processes keep their policy.
	* @param request - optional session, approved mode override, and enclosing execution token.
	* @returns the fully resolved per-call mode and absolute workspace root.
	* @throws `SandboxInvalidRootError` (`SANDBOX_INVALID_ROOT`) when the session's directory is
	*   relative or contains a NUL byte.
	*/
	resolve(request = {}) {
		const { session } = request;
		const registrations = session === void 0 ? void 0 : this.writableRootRegistrations.get(session);
		const additionalWritableRoots = registrations === void 0 ? this.additionalWritableRoots : resolveAdditionalWritableRoots([...this.additionalWritableRoots ?? [], ...registrations.values()]);
		const parentMode = request.parent === void 0 ? void 0 : this.executionModeOverrides.get(request.parent);
		return {
			mode: request.mode ?? parentMode ?? (session === void 0 ? void 0 : this.overrideOf(session)) ?? this.defaultMode,
			workspaceRoot: this.sessionWorkspaceRoot(session),
			...additionalWritableRoots === void 0 ? {} : { additionalWritableRoots },
			...session === void 0 ? {} : { sessionId: session.id }
		};
	}
	/**
	* The workspace-write boundary: the session's directory from the working-directory service; without
	* that service its header directory, else the configured root.
	*/
	sessionWorkspaceRoot(session) {
		if (session === void 0) return this.workspaceRoot;
		const cwd = this.ctx.get("workingDirectory")?.get(session) ?? session.header.cwd;
		if (cwd === void 0) return this.workspaceRoot;
		if (!isExecutionWorldPath(cwd)) throw new SandboxInvalidRootError(cwd, "the Session working directory must be an absolute execution-world path without NUL bytes", "sandbox workspace root");
		return cwd;
	}
	/**
	* Permit writes under one directory in this Session's future workspace-write
	* operations. The calling context owns the effect; disposal removes only this
	* registration. Other grants to the directory remain effective. Existing
	* operations and persistent processes retain their resolved permissions.
	* Grants are runtime-only and must be registered again after resume or fork.
	* On Windows, only harness file tools honor extra grants; process permissions stay unchanged.
	* @param session - exact live Session receiving the grant; other Sessions and agentless calls are unaffected.
	* @param directory - absolute execution-world path; execution rejects missing, non-directory, or symlinked paths.
	* @returns the exact Cordis effect disposer for this registration.
	* @throws when the directory is relative or contains a NUL byte.
	*/
	registerWritableRoot(session, directory) {
		resolveAdditionalWritableRoots([directory]);
		return this.ctx.effect(() => {
			let registrations = this.writableRootRegistrations.get(session);
			if (registrations === void 0) {
				registrations = /* @__PURE__ */ new Map();
				this.writableRootRegistrations.set(session, registrations);
			}
			const key = Symbol();
			registrations.set(key, directory);
			return () => {
				registrations.delete(key);
				if (registrations.size === 0) this.writableRootRegistrations.delete(session);
			};
		}, "sandboxPolicy.registerWritableRoot()");
	}
	/**
	* Read the session override without applying the deployment default.
	* @param session - session whose log supplies the override.
	* @returns the last logged mode, or `undefined` without one.
	*/
	overrideOf(session) {
		return this.sandboxModeProjectionHandle.stateOf(session) ?? void 0;
	}
};
//#endregion
export { SANDBOX_MODES, SandboxPolicyService, SandboxPolicyService as default, setSandboxMode };
