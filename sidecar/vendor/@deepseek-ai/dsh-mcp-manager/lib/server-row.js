import z from "@deepseek-ai/schemastery";
import { MAX_TIMER_DELAY_MS } from "@deepseek-ai/dsh-timeout";
//#region lib/types/entry.js
/**
* The fields of one managed server and the schema that resolves their defaults. The manager resolves every
* `servers` entry and every registration through the schema, and the server row builds its `Config` from the
* schema's fields.
*
* @module
*/
/**
* Schema of {@link McpManagedServerEntry}. `oauth` and `reconnect` pass through unresolved: the MCP client host
* owns their fields, defaults, and bounds, and validates them with the rest of the client configuration.
*/
const ServerEntrySchema = z.object({
	oauth: z.any(),
	transport: z.union(["stdio", "streamable-http"]).required(),
	command: z.string().default(""),
	args: z.array(String).default([]),
	env: z.dict(String).default({}),
	cwd: z.string().default(""),
	url: z.string().default(""),
	headers: z.dict(String).default({}),
	enabled: z.boolean().default(true),
	toolCallTimeoutMs: z.number(),
	startupTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(3e4),
	closeTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS),
	reconnect: z.any(),
	toolLoading: z.union(["eager", "on-demand"]).default("eager")
});
//#endregion
//#region lib/types/server-row.js
/**
* Registers one MCP server for this Loader row's lifetime. Disable the row to withdraw its tools. A name
* collision leaves the original server running and fails only the conflicting row.
* @see [Declaring a server as its own row](../README.md#declaring-a-server-as-its-own-row)
* @module @deepseek-ai/dsh-mcp-manager/server
*/
const name = "mcp-manager-server";
const inject = ["mcpManager"];
/**
* The fields of a row: `serverName` beside the fields of one `servers` entry. `enabled` accepts no value: a
* registration is enabled while it exists, so an `enabled: false` copied from a `servers` entry would start the server.
*/
const rowFields = {
	serverName: z.string().required(),
	...ServerEntrySchema.dict,
	enabled: z.never().description("Not accepted on a server row. Switch the server off with the row's \"disabled\" field.")
};
/** Schema for {@link Config}. */
const Config = z.object(rowFields);
/**
* Register this row's server with the manager for the row's lifetime.
* @param ctx - the row's plugin context; its disposal removes the server.
* @param config - the row's resolved config.
* @throws when the manager refuses the registration.
*/
function apply(ctx, config) {
	const { serverName, ...entry } = config;
	ctx.mcpManager.register(serverName, entry);
}
//#endregion
export { Config, apply, inject, name };
