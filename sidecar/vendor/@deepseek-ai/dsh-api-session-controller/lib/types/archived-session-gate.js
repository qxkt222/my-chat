/**
 * Prevent archived Sessions and their descendants from running model steps. Check retained ancestry too
 * because an intermediate Session may already have been released.
 * @see [Use this package](../README.md#use-this-package)
 */
/**
 * The gate as a plugin for `ctx.plugin(...)`: it loads once the Agent
 * registry, Session store, and Workspace registry are available and unwinds
 * with the plugin's fiber. A late waking delivery to an archived Session — a
 * subagent settlement, a queued follow-up — proposes a step the gate rejects,
 * which the loop ends as `blocked` without a request; unarchiving lifts the
 * gate for the whole lineage.
 */
export const ArchivedSessionGate = {
    name: 'archived-session-gate',
    inject: ['agents', 'sessions', 'workspaceRegistry'],
    apply(ctx) {
        ctx.on('agent/pre-step', (payload, next) => underArchivedSession(ctx, payload.agent)
            ? Promise.resolve({ kind: 'reject' })
            : next());
    },
};
/**
 * Whether the Agent's Session, or a Session above it in its subagent lineage,
 * is archived. This header-only check follows the durable fields through
 * subagent-origin Sessions only: a fork of an archived Session is an
 * independent conversation. The Subagent runtime separately checks managed
 * ancestry when an intermediate Session is unavailable here.
 * @param ctx - Host context.
 * @param agent - the Agent proposing a step.
 * @returns whether an archived Session owns the step.
 */
export function underArchivedSession(ctx, agent) {
    const archived = ctx.workspaceRegistry.archivedSessionIds;
    let header = agent.session.header;
    const visited = new Set();
    while (!visited.has(header.id)) {
        if (archived.includes(header.id))
            return true;
        visited.add(header.id);
        if (header.origin !== 'subagent' || header.parentSession === undefined)
            return false;
        const parent = ctx.sessions.get(header.parentSession);
        if (parent === undefined)
            return archived.includes(header.parentSession);
        header = parent.header;
    }
    return false;
}
//# sourceMappingURL=archived-session-gate.js.map