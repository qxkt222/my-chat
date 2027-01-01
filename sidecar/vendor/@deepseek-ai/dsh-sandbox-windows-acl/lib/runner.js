import { a as workspaceWriteSid, i as tempWriteSid, l as win32, s as assertTempRootOutsideWorkspace, t as AclSandbox } from "./types-DpMPFq4V.js";
import { closeSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { SUBPROCESS_CONTROL_ENV, SUBPROCESS_CONTROL_FD } from "@deepseek-ai/dsh-subprocess/control";
//#region lib/types/runner.js
/**
* Runs the command with a restricted token and inherited stdio. A supplied SID pair leaves grant
* management to the caller. Otherwise workspace-write owns a private child of the temp root. Set TMP and
* TEMP before spawning because an explicit environment block fails through koffi. Mirror the child exit
* code or report runner failures with the windows-acl-run prefix and exit 127.
* @see [The confinement runner](../README.md#the-confinement-runner)
* @module @deepseek-ai/dsh-sandbox-windows-acl/runner
*/
const RUNNER_SIGNATURE = "windows-acl-run";
const RUNNER_FAILURE_EXIT = 127;
var RunnerFailure = class extends Error {};
/** Print the runner-failure signature line and unwind. */
function fail(detail) {
	process.stderr.write(`${RUNNER_SIGNATURE}: ${detail}\n`);
	throw new RunnerFailure(detail);
}
function parseArgs(raw) {
	let workspace;
	let temp;
	let mode;
	let writeSid;
	let parsedTempWriteSid;
	let index = 0;
	for (; index < raw.length; index++) {
		const token = raw[index];
		if (token === "--") {
			index++;
			break;
		}
		index++;
		const value = raw[index];
		if (value === void 0) fail(`missing value after ${token}`);
		switch (token) {
			case "--workspace":
				workspace = value;
				break;
			case "--temp":
				temp = value;
				break;
			case "--mode":
				mode = value;
				break;
			case "--write-sid":
				writeSid = value;
				break;
			case "--temp-write-sid":
				parsedTempWriteSid = value;
				break;
			default: fail(`unknown argument: ${token}`);
		}
	}
	if (workspace === void 0) fail("missing --workspace");
	if (temp === void 0) fail("missing --temp");
	if (mode !== "read-only" && mode !== "workspace-write") fail(`unknown mode: ${String(mode)}`);
	const argv = raw.slice(index);
	const command = argv[0];
	if (command === void 0) fail("missing command after --");
	return {
		workspace,
		temp,
		mode,
		writeSid,
		tempWriteSid: parsedTempWriteSid,
		command,
		args: argv.slice(1)
	};
}
function requireDirectory(label, path) {
	if (!existsSync(path) || !statSync(path).isDirectory()) fail(`${label} is not an existing directory: ${path}`);
}
async function main() {
	const parsed = parseArgs(process.argv.slice(2));
	requireDirectory("--workspace", parsed.workspace);
	requireDirectory("--temp", parsed.temp);
	const seamManaged = parsed.writeSid !== void 0 || parsed.tempWriteSid !== void 0;
	if (parsed.mode === "read-only" && seamManaged) fail("read-only does not accept --write-sid or --temp-write-sid");
	if (parsed.mode === "workspace-write" && parsed.writeSid === void 0 !== (parsed.tempWriteSid === void 0)) fail("workspace-write requires --write-sid and --temp-write-sid together");
	if (parsed.mode === "workspace-write") assertTempRootOutsideWorkspace(parsed.workspace, parsed.temp);
	const api = await win32();
	if (api.setConsoleCtrlHandler(null, 1) === 0) fail(`SetConsoleCtrlHandler failed (Win32 ${api.getLastError()})`);
	let ownedTempDir;
	let sandbox;
	let initialized = false;
	try {
		let privateTempDir = null;
		let writeSid;
		let privateTempSid;
		if (parsed.mode === "workspace-write") {
			writeSid = workspaceWriteSid(parsed.workspace);
			if (seamManaged) {
				if (parsed.writeSid !== writeSid) fail("--write-sid does not match --workspace");
				privateTempDir = parsed.temp;
				privateTempSid = tempWriteSid(privateTempDir);
				if (parsed.tempWriteSid !== privateTempSid) fail("--temp-write-sid does not match --temp");
			} else {
				ownedTempDir = mkdtempSync(join(parsed.temp, "dsh-"));
				privateTempDir = ownedTempDir;
				privateTempSid = tempWriteSid(privateTempDir);
			}
		}
		sandbox = new AclSandbox({
			writableDirs: parsed.mode === "workspace-write" ? [parsed.workspace] : [],
			tempDir: privateTempDir,
			mode: parsed.mode,
			...writeSid === void 0 ? {} : { writeSid },
			...privateTempSid === void 0 ? {} : { tempWriteSid: privateTempSid },
			manageDacls: !seamManaged
		});
		await sandbox.init();
		initialized = true;
		if (privateTempDir !== null) {
			if (api.setEnvironmentVariableW("TMP", privateTempDir) === 0) fail(`SetEnvironmentVariableW TMP failed (Win32 ${api.getLastError()})`);
			if (api.setEnvironmentVariableW("TEMP", privateTempDir) === 0) fail(`SetEnvironmentVariableW TEMP failed (Win32 ${api.getLastError()})`);
		}
		const child = sandbox.spawn({
			command: parsed.command,
			args: parsed.args,
			stdio: "inherit",
			...process.env[SUBPROCESS_CONTROL_ENV] === "pipe" ? { controlFileDescriptor: SUBPROCESS_CONTROL_FD } : {}
		});
		if (process.env[SUBPROCESS_CONTROL_ENV] === "pipe") closeSync(SUBPROCESS_CONTROL_FD);
		return (await child.wait()).exitCode;
	} finally {
		if (initialized) try {
			sandbox?.dispose();
		} catch (error) {
			process.stderr.write(`${RUNNER_SIGNATURE}: cleanup: ${error instanceof Error ? error.message : String(error)}\n`);
		}
		if (ownedTempDir !== void 0) try {
			rmSync(ownedTempDir, {
				recursive: true,
				force: true
			});
		} catch (error) {
			process.stderr.write(`${RUNNER_SIGNATURE}: cleanup: ${error instanceof Error ? error.message : String(error)}\n`);
		}
	}
}
main().then((exitCode) => {
	process.exitCode = exitCode;
}, (error) => {
	if (!(error instanceof RunnerFailure)) process.stderr.write(`${RUNNER_SIGNATURE}: ${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = RUNNER_FAILURE_EXIT;
});
//#endregion
export {};
