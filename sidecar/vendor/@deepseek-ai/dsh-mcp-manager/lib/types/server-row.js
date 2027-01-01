/**
 * Registers one MCP server for this Loader row's lifetime. Disable the row to withdraw its tools. A name
 * collision leaves the original server running and fails only the conflicting row.
 * @see [Declaring a server as its own row](../README.md#declaring-a-server-as-its-own-row)
 * @module @deepseek-ai/dsh-mcp-manager/server
 */
import z from '@deepseek-ai/schemastery';
import { ServerEntrySchema } from './entry.js';
export const name = 'mcp-manager-server';
export const inject = ['mcpManager'];
/**
 * The fields of a row: `serverName` beside the fields of one `servers` entry. `enabled` accepts no value: a
 * registration is enabled while it exists, so an `enabled: false` copied from a `servers` entry would start the server.
 */
const rowFields = {
    serverName: z.string().required(),
    ...ServerEntrySchema.dict,
    enabled: z.never().description('Not accepted on a server row. Switch the server off with the row\'s "disabled" field.'),
};
/** Schema for {@link Config}. */
export const Config = z.object(rowFields);
/**
 * Register this row's server with the manager for the row's lifetime.
 * @param ctx - the row's plugin context; its disposal removes the server.
 * @param config - the row's resolved config.
 * @throws when the manager refuses the registration.
 */
export function apply(ctx, config) {
    const { serverName, ...entry } = config;
    ctx.mcpManager.register(serverName, entry);
}
//# sourceMappingURL=server-row.js.map