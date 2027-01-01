import { z } from "zod";
import { isAbsolute, relative, sep } from "node:path";
import { brandString } from "@deepseek-ai/dsh-brand";
//#region lib/types/directories.js
/**
* Which of the other directories of a Session's environment can be granted and listed, read through the
* execution-world filesystem. The module holds no state.
* @module
*/
/**
* Whether physical `path` is physical `root` or lies below it; the test is lexical.
* @param root - physical absolute directory.
* @param path - physical absolute path.
* @returns whether `root` contains `path`.
*/
function within(root, path) {
	const rest = relative(root, path);
	return rest === "" || rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}
/**
* Resolve a path to the existing directory it names.
* @param fs - execution-world filesystem.
* @param path - absolute directory path.
* @param signal - cancellation of the reads.
* @returns the physical directory, or undefined when the path names no existing directory.
*/
async function physicalDirectory(fs, path, signal) {
	const target = await fs.resolve(path, { signal });
	return (await fs.stat(target, signal))?.type === "directory" ? fs.processPath(target) : void 0;
}
/**
* Choose the listed directories a Session can use right now, in listed order. A directory is left out when
* it is not an existing directory under its own physical path, which is what the sandbox requires of a
* write root; when it is the Session's main folder or lies inside it, where the workspace root already
* covers it; or when another chosen directory contains it.
* @param inspect - resolves an absolute path to the existing physical directory it names, or to undefined.
* @param main - physical main folder of the Session, or undefined when its header records no directory.
* @param roots - the other directories of the environment the Session follows.
* @returns the directories to grant and list.
*/
async function usableDirectories(inspect, main, roots) {
	const candidates = [...new Set(roots)].filter((root) => isAbsolute(root));
	const physical = await Promise.all(candidates.map(inspect));
	const present = candidates.filter((root, index) => physical[index] === root && (main === void 0 || !within(main, root)));
	return present.filter((root) => !present.some((other) => other !== root && within(other, root)));
}
//#endregion
//#region lib/types/follow.js
/**
* Which directories of a followed environment are a Session's other directories, decided from the registry's
* current records. The module holds no state and performs no I/O.
* @module
*/
/**
* List the directories of the environment a Session follows besides the directory the Session started in.
* @param registry - the saved environments, or undefined where no workspace registry is mounted.
* @param id - the environment the Session's log names.
* @param cwd - the directory the Session's header records, or undefined when it records none.
* @returns the directories in the environment's order; empty without a registry and for an environment the
*   registry no longer stores.
*/
function otherDirectories(registry, id, cwd) {
	const environment = registry?.environments.get(brandString(id));
	if (environment === void 0) return [];
	return environment.resources.map((resource) => resource.path).filter((path) => path !== cwd);
}
//#endregion
//#region lib/types/index.js
/**
* Records and applies the saved environment a Session follows. The Session event `environment/change`
* names the environment; the workspace registry stores its directories. When a turn starts, the plugin
* records the environment of a Session whose log names none and lists the environment's directories from
* the registry. Before each model request it grants `workspace-write` under the listed other directories
* that can be used and names the same directories in the model context. Neither the grants nor the context
* are stored; the [README](../README.md) states which environment a Session follows and when the
* directories are listed and inspected.
* @module @deepseek-ai/dsh-session-environment
*/
/** Cordis plugin name. */
const name = "session-environment";
/** Services that find live Agents, read the directories, hold the grants, fold the record, and carry the model context. */
const inject = [
	"agents",
	"fs",
	"sandboxPolicy",
	"sessionProjections",
	"systemPrompt"
];
/** Whether two lists hold the same directories in the same order. */
function sameOrder(left, right) {
	return left.length === right.length && left.every((directory, index) => directory === right[index]);
}
/**
* Record which saved environment each Session follows, and keep the other directories of each live Session
* in step with it.
* @param ctx - plugin context that owns every registration.
*/
async function apply(ctx) {
	const followed = await ctx.sessionProjections.register({
		key: "environment",
		stateVersion: 1,
		stateSchema: z.object({ id: z.string().min(1) }).nullable(),
		init: () => null,
		apply: (state, event) => event.type === "environment/change" ? { id: event.data.id } : state
	});
	const registered = /* @__PURE__ */ new WeakMap();
	const disposed = /* @__PURE__ */ new WeakSet();
	const pending = /* @__PURE__ */ new WeakMap();
	const reads = /* @__PURE__ */ new Set();
	const lifetime = new AbortController();
	ctx.effect(() => async () => {
		lifetime.abort(/* @__PURE__ */ new Error("session-environment disposed"));
		await Promise.allSettled(reads);
	});
	/**
	* What a live Agent's Session has registered. An Agent this plugin first meets, at its creation or at a step
	* after the plugin was mounted, starts with nothing and takes over from an earlier Agent of the Session.
	*/
	const stateOf = (agent) => {
		if (disposed.has(agent)) return void 0;
		const known = registered.get(agent.session);
		if (known?.agent === agent) return known;
		known?.dispose();
		const state = {
			agent,
			listed: void 0,
			directories: [],
			dispose: () => {}
		};
		registered.set(agent.session, state);
		return state;
	};
	/** Replace what a Session has registered with `directories`. */
	const register = (state, directories) => {
		state.dispose();
		const session = state.agent.session;
		const disposers = [];
		state.directories = directories;
		state.dispose = () => {
			for (const dispose of disposers.splice(0)) dispose();
			state.directories = [];
		};
		try {
			for (const directory of directories) disposers.push(ctx.sandboxPolicy.registerWritableRoot(session, directory));
		} catch (error) {
			state.dispose();
			ctx.logger.debug(`session-environment: could not register the directories of Session ${JSON.stringify(session.id)}: ${String(error)}`);
		}
	};
	/** Report once per Session and directory that a directory could not be inspected. */
	const unreadable = /* @__PURE__ */ new WeakMap();
	const reportUnreadable = (session, path, error) => {
		const reported = unreadable.get(session) ?? /* @__PURE__ */ new Set();
		unreadable.set(session, reported);
		if (reported.has(path)) return;
		reported.add(path);
		ctx.logger.warn(`session-environment: could not inspect ${JSON.stringify(path)} for Session ${JSON.stringify(session.id)}; it is treated as missing: ${String(error)}`);
	};
	/**
	* Resolve a path to the existing physical directory it names; never rejects. A directory that cannot be
	* inspected counts as missing, because the sandbox refuses a write root it cannot read.
	*/
	const inspect = async (session, path, signal) => {
		try {
			return await physicalDirectory(ctx.fs, path, signal);
		} catch (error) {
			if (!signal.aborted) reportUnreadable(session, path, error);
			return;
		}
	};
	/** The physical directory a Session started in, or its recorded spelling while that directory is missing. */
	const mainFolder = async (session, signal) => {
		const { cwd } = session.header;
		if (cwd === void 0) return void 0;
		return await inspect(session, cwd, signal) ?? cwd;
	};
	/**
	* The saved environment a Session follows as a turn starts. A Session whose log names none first records
	* the one it starts to follow: the default environment of the workspace that accounts it, or, for the
	* Session of a subagent, the environment the log of its live creator names. A Session that neither rule
	* covers follows none, and its next turn asks again.
	*/
	const followedAtTurnStart = (session) => {
		const recorded = followed.stateOf(session);
		if (recorded !== null) return recorded.id;
		const registry = ctx.get("workspaceRegistry");
		const { origin, parentSession } = session.header;
		const creator = origin === "subagent" && parentSession !== void 0 ? ctx.agents.get(parentSession) : void 0;
		const id = registry?.resolveBySession(session.id)?.defaultEnvironmentId ?? (creator === void 0 ? void 0 : followed.stateOf(creator.session)?.id);
		if (id !== void 0) session.append("environment/change", { id });
		return id;
	};
	/**
	* Choose the usable other directories of the environment a Session follows and register them. The
	* directories are listed from the registry at the Agent's first read and at the start of a turn; later
	* steps of the turn inspect the same list. A Session that follows none, whose environment the registry no
	* longer stores, or that runs without a workspace registry has none, and no directory is inspected for it.
	*/
	const read = async (agent, caller, turnStart) => {
		const session = agent.session;
		const state = stateOf(agent);
		const signal = caller === void 0 ? lifetime.signal : AbortSignal.any([lifetime.signal, caller]);
		const cancelled = () => signal.aborted;
		if (state === void 0 || cancelled()) return;
		if (turnStart || state.listed === void 0) {
			const id = turnStart ? followedAtTurnStart(session) : followed.stateOf(session)?.id;
			state.listed = id === void 0 ? [] : otherDirectories(ctx.get("workspaceRegistry"), id, session.header.cwd);
		}
		const { listed } = state;
		let directories = [];
		if (listed.length > 0) directories = await usableDirectories((path) => inspect(session, path, signal), await mainFolder(session, signal), listed);
		if (cancelled() || registered.get(session) !== state) return;
		if (!sameOrder(state.directories, directories)) register(state, directories);
	};
	/**
	* Queue one read behind the Session's earlier ones; never rejects, and the plugin's unload waits for it. A
	* read that fails leaves the record and the registrations as they are, and the next step reads again.
	*/
	const refresh = (agent, caller, turnStart = false) => {
		const tracked = (pending.get(agent.session) ?? Promise.resolve()).then(() => read(agent, caller, turnStart)).catch((error) => {
			ctx.logger.warn(`session-environment: could not apply the environment of Session ${JSON.stringify(agent.session.id)}; its registrations stay as they are: ${String(error)}`);
		}).finally(() => reads.delete(tracked));
		reads.add(tracked);
		pending.set(agent.session, tracked);
		return tracked;
	};
	ctx.systemPrompt.context({
		name: "session-environment:other-directories",
		order: ctx.systemPrompt.getContextOrder("OTHER_DIRECTORIES"),
		required: true,
		interpolate: false,
		text: ({ agent }) => {
			const directories = agent === void 0 ? void 0 : registered.get(agent.session)?.directories;
			if (directories === void 0 || directories.length === 0) return "";
			return `Other directories of this session: ${JSON.stringify(directories)}.`;
		}
	});
	ctx.on("agent/created", async ({ agent, signal }) => {
		await refresh(agent, signal);
	});
	ctx.on("agent/pre-step", async ({ agent, step, signal }, next) => {
		await refresh(agent, signal, step === 1);
		return await next();
	});
	ctx.on("agent/disposed", ({ agent }) => {
		disposed.add(agent);
		const state = registered.get(agent.session);
		if (state?.agent !== agent) return;
		state.dispose();
		registered.delete(agent.session);
	});
}
//#endregion
export { apply, inject, name };
