/**
 * Package-private workspace entity: the single {@link Workspace}
 * implementation. Holds a record snapshot that is swapped in place after each
 * durable mutation; every write funnels through the private `mutate` so
 * `updatedAt` stamping and invalid-account pruning happen exactly once.
 * Not re-exported from the package entrypoint — consumers see only the
 * `Workspace` interface.
 * @module @deepseek-ai/dsh-workspace/src/entity
 */
import { HarnessError } from '@deepseek-ai/dsh-error';
/** An insertSessionBefore request named a session or anchor not on the account (storage failures stay plain errors). */
export class WorkspaceMoveInvalidError extends Error {
    /**
     * @param message - Which id was unaccounted and where.
     */
    constructor(message) {
        super(message);
        this.name = 'WorkspaceMoveInvalidError';
    }
}
/**
 * An attachSession request named a session that another workspace already accounts. Nothing was written.
 * Code `WORKSPACE_SESSION_OWNED`.
 */
export class WorkspaceSessionOwnedError extends HarnessError {
    sessionId;
    ownerId;
    /**
     * @param sessionId - The session that stays where it is.
     * @param ownerId - The workspace that accounts it.
     */
    constructor(sessionId, ownerId) {
        super(`cannot attach session '${sessionId}': workspace '${ownerId}' already accounts it`, 'WORKSPACE_SESSION_OWNED');
        this.sessionId = sessionId;
        this.ownerId = ownerId;
    }
}
/**
 * Narrow a stored record to the current form.
 * @param id - The record's key, for the failure message.
 * @param record - The record as the table stores it.
 * @returns the same record.
 * @throws when the record still has the version 2 form, which the registry rewrites before it builds any entity.
 */
export function currentWorkspaceRecord(id, record) {
    if ('path' in record) {
        throw /* plain-error: a defect; the startup rewrite leaves no version 2 record */ new Error(`workspace '${id}' still has its version 2 record`);
    }
    return record;
}
/** Chain-slot abort sentinel thrown by the update fn when the record needs no change; only `mutate` observes it. */
const unchangedSentinel = new Error('workspace record unchanged (internal sentinel)');
/** The single {@link Workspace} implementation; constructed only by the registry. */
export class WorkspaceEntity {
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
        return this.record.sessionIds.filter(id => this.host.sessionIndexed(id));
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
        return this.sessionIds.map(id => this.host.sessionHeader(id));
    }
    async setTitle(title) {
        await this.mutate(record => ({ ...record, title }));
    }
    async attachSession(sessionId) {
        // The read rejects an unknown id and indexes the header, so the new entry
        // passes the `sessionIds` filter. Ownership is decided on the write chain
        // inside `mutate`, never on this snapshot.
        if (!this.record.sessionIds.includes(sessionId))
            await this.host.readSessionHeader(sessionId);
        await this.mutate((record) => {
            if (record.sessionIds.includes(sessionId))
                return record;
            // Every write of the domain passes through one chain, so the other
            // records read here are the ones current at this write's slot.
            for (const [ownerId, other] of this.host.table().entries()) {
                if (ownerId !== this.id && other.sessionIds.includes(sessionId)) {
                    throw new WorkspaceSessionOwnedError(sessionId, ownerId);
                }
            }
            return { ...record, sessionIds: [sessionId, ...record.sessionIds] };
        });
    }
    async insertSessionBefore(sessionId, beforeSessionId) {
        await this.mutate((record) => {
            if (!record.sessionIds.includes(sessionId)) {
                throw new WorkspaceMoveInvalidError(`cannot move session '${sessionId}' in workspace '${this.id}': the session is not accounted`);
            }
            if (beforeSessionId !== undefined && !record.sessionIds.includes(beforeSessionId)) {
                throw new WorkspaceMoveInvalidError(`cannot move session '${sessionId}' before '${beforeSessionId}' in workspace '${this.id}': `
                    + 'the anchor session is not accounted');
            }
            if (beforeSessionId === sessionId)
                return record;
            const without = record.sessionIds.filter(id => id !== sessionId);
            const at = beforeSessionId === undefined ? without.length : without.indexOf(beforeSessionId);
            const sessionIds = [...without.slice(0, at), sessionId, ...without.slice(at)];
            return sessionIds.every((id, index) => id === record.sessionIds[index])
                ? record
                : { ...record, sessionIds };
        });
    }
    async detachSession(sessionId) {
        await this.mutate(record => record.sessionIds.includes(sessionId)
            ? { ...record, sessionIds: record.sessionIds.filter(id => id !== sessionId) }
            : record);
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
                const sessionIds = changed.sessionIds.filter(id => this.host.sessionIndexed(id));
                if (changed === current && sessionIds.length === current.sessionIds.length) {
                    throw unchangedSentinel;
                }
                return { ...changed, sessionIds, updatedAt: new Date().toISOString() };
            }));
        }
        catch (error) {
            if (error === unchangedSentinel)
                return;
            throw error;
        }
        this.record = next;
    }
}
//# sourceMappingURL=entity.js.map