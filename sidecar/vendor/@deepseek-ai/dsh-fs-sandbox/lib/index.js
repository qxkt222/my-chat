import { LocalFileSystem } from "@deepseek-ai/dsh-fs-local";
import { FsError, fsErrorFromErrno } from "@deepseek-ai/dsh-fs";
import { writableRoots } from "@deepseek-ai/dsh-sandbox";
import { stat } from "node:fs/promises";
import { dirname, sep } from "node:path";
//#region lib/types/containment.js
/**
* Path-containment mechanics for the filesystem sandbox. Canonical spellings
* take the fast lexical path; filesystem identity supplies the conservative
* fallback for alias-equivalent roots such as Windows 8.3 names and casing.
* @module @deepseek-ai/dsh-fs-sandbox/containment
*/
const MISSING_CODES = new Set(["ENOENT", "ENOTDIR"]);
function isMissing(error) {
	const code = error.code;
	return MISSING_CODES.has(code);
}
function comparablePath(path, caseSensitive) {
	return caseSensitive ? path : path.toLowerCase();
}
function isLexicallyUnder(path, root, caseSensitive) {
	const comparableTarget = comparablePath(path, caseSensitive);
	const comparableRoot = comparablePath(root, caseSensitive);
	if (comparableTarget === comparableRoot) return true;
	const prefix = comparableRoot.endsWith(sep) ? comparableRoot : comparableRoot + sep;
	return comparableTarget.startsWith(prefix);
}
async function statIfPresent(path) {
	try {
		return await stat(path, { bigint: true });
	} catch (error) {
		if (isMissing(error)) return void 0;
		throw fsErrorFromErrno("stat", path, error);
	}
}
function sameIdentity(left, right) {
	return left.dev === right.dev && left.ino === right.ino;
}
/**
* Determine whether a canonical target is a writable root or lies beneath it.
* The lexical fast path handles normal canonical spellings. When spellings
* differ, walk the target's existing ancestors and compare filesystem identity
* with the root; this recognizes Windows long-name/8.3 aliases and casing
* without weakening containment to a textual approximation.
* @param path - canonical target key, which may end in a missing suffix.
* @param root - canonical writable root.
* @param caseSensitive - whether lexical comparison preserves case; defaults
*   to the host filesystem convention used by supported platforms.
* @returns whether the target is the root or a descendant of it.
* @throws FsError when an ancestor or the root cannot be inspected, coded by the Node errno.
*/
async function isPathUnder(path, root, caseSensitive = process.platform !== "win32") {
	if (isLexicallyUnder(path, root, caseSensitive)) return true;
	const rootInfo = await statIfPresent(root);
	if (!rootInfo) return false;
	let ancestor = path;
	while (true) {
		const ancestorInfo = await statIfPresent(ancestor);
		if (ancestorInfo && sameIdentity(ancestorInfo, rootInfo)) return true;
		const parent = dirname(ancestor);
		if (parent === ancestor) return false;
		ancestor = parent;
	}
}
//#endregion
//#region lib/types/index.js
/**
* Applies per-call policy to model-selected mutation paths. Recheck the canonical target immediately
* before delegating to LocalFileSystem. This narrows the ancestor symlink race but cannot isolate
* untrusted code. Reads pass through in every mode.
* @see [Threat model](../README.md#threat-model)
* @module @deepseek-ai/dsh-fs-sandbox
*/
/**
* Sandbox-enforcing filesystem backend. Registers as `ctx.fs` (loading it
* INSTEAD OF `dsh-fs-local`, together with a `ctx.sandboxPolicy`, is the whole
* swap — the model-facing tools are untouched). Its configured default mode is
* the capability fact exposed by {@link sandboxMode}; `dsh-tool-fs` resolves
* each session's mode and cwd into a policy for every mutation, while an
* approved escalation may stamp a strictly wider mode for one call.
*/
var SandboxedFileSystem = class extends LocalFileSystem {
	static inject = ["sandboxPolicy"];
	defaultMode;
	constructor(ctx, config) {
		super(ctx, config);
		this.defaultMode = ctx.sandboxPolicy.defaultMode;
	}
	/** The deployment default mode — the capability fact the tool layer reads to advertise escalation. */
	get sandboxMode() {
		return this.defaultMode;
	}
	/**
	* Fence the write by the per-call policy, then delegate to the inherited
	* atomic write. See {@link checkedTarget}.
	* @param target - the resolved target to write.
	* @param content - the full new file content.
	* @param expected - the write intent guarding the write; omit for unconditional.
	* @param signal - aborts before atomic publication takes effect.
	* @param sandboxPolicy - the per-call mode and workspace root; omit to use
	*   the deployment fallback.
	* @returns the write outcome from the inherited backend.
	*/
	async writeText(target, content, expected, signal, sandboxPolicy) {
		return super.writeText(await this.checkedTarget(target, sandboxPolicy), content, expected, signal);
	}
	/**
	* Fence the byte write by the per-call policy, then delegate to the inherited
	* atomic write. See {@link checkedTarget}.
	* @param target - the resolved target to write.
	* @param data - the exact bytes to store.
	* @param expected - the write intent guarding the write; omit for unconditional.
	* @param signal - aborts before atomic publication takes effect.
	* @param sandboxPolicy - the per-call mode and workspace root; omit to use
	*   the deployment fallback.
	* @returns the write outcome from the inherited backend.
	*/
	async writeBytes(target, data, expected, signal, sandboxPolicy) {
		return super.writeBytes(await this.checkedTarget(target, sandboxPolicy), data, expected, signal);
	}
	/**
	* Fence the edit by the per-call policy, then delegate to the inherited
	* atomic edit. See {@link checkedTarget}.
	* @param target - the resolved target to edit.
	* @param edit - the literal search/replace request.
	* @param expected - the version guard; omit for an unconditional edit.
	* @param signal - aborts before atomic publication takes effect.
	* @param sandboxPolicy - the per-call mode and workspace root; omit to use
	*   the deployment fallback.
	* @returns the edit outcome from the inherited backend.
	*/
	async editText(target, edit, expected, signal, sandboxPolicy) {
		return super.editText(await this.checkedTarget(target, sandboxPolicy), edit, expected, signal);
	}
	/**
	* Fence the mutation before delegating to the local provider.
	* @param sandboxPolicy - per-call mode and workspace root; omit for the deployment fallback.
	*/
	async patchText(target, hunks, expected, signal, sandboxPolicy) {
		return super.patchText(await this.checkedTarget(target, sandboxPolicy), hunks, expected, signal);
	}
	/**
	* Fence the mutation before delegating to the local provider.
	* @param sandboxPolicy - per-call mode and workspace root; omit for the deployment fallback.
	*/
	async deleteFile(target, expected, signal, sandboxPolicy) {
		return super.deleteFile(await this.checkedTarget(target, sandboxPolicy), expected, signal);
	}
	/**
	* Fence the mutation before delegating to the local provider.
	* @param sandboxPolicy - per-call mode and workspace root; omit for the deployment fallback.
	*/
	async moveFile(source, destination, options, signal, sandboxPolicy) {
		const checkedSource = await this.checkedTarget(source, sandboxPolicy);
		const checkedDestination = await this.checkedTarget(destination, sandboxPolicy);
		return super.moveFile(checkedSource, checkedDestination, options, signal);
	}
	/**
	* Mutate the exact target returned by this check. Workspace mode resolves the target again
	* immediately before use to narrow the symlink race. Refusal raises FS_SANDBOX_DENIED.
	*/
	async checkedTarget(target, sandboxPolicy) {
		const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve();
		const { mode } = policy;
		if (mode === "danger-full-access") return target;
		if (mode === "read-only") throw new FsError(`cannot write "${target.displayPath}": file access denied under read-only mode`, "FS_SANDBOX_DENIED");
		const fresh = await this.resolve(target.displayPath);
		let contained = false;
		for (const root of writableRoots(policy)) if (await isPathUnder(fresh.targetKey, root)) {
			contained = true;
			break;
		}
		if (!contained) throw new FsError(`cannot write "${target.displayPath}": file access denied under workspace-write mode`, "FS_SANDBOX_DENIED");
		return fresh;
	}
};
//#endregion
export { SandboxedFileSystem, SandboxedFileSystem as default };
