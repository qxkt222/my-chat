/** Reconnect-safe Workspace baseline and increment producer. */
import { brandString } from '@deepseek-ai/dsh-brand';
import { Deque } from '@deepseek-ai/dsh-deque';
import { workspaceDomainState, workspaceRecord, } from '@deepseek-ai/dsh-workspace';
/**
 * Project one authoritative Workspace entity into its Remote value.
 * @param workspace - authoritative registry entity.
 * @param environments - the registry's environments, which hold the Workspace's main directory.
 * @returns detached Workspace projection for Remote consumers.
 */
export function workspaceView(workspace, environments) {
    return {
        workspaceId: workspace.id,
        defaultEnvironmentId: workspace.defaultEnvironmentId,
        path: environments.mainDirectory(workspace.defaultEnvironmentId),
        title: workspace.title,
        sessionIds: [...workspace.sessionIds],
        createdAt: workspace.createdAt,
        updatedAt: viewUpdatedAt(workspace.updatedAt, environments, workspace.defaultEnvironmentId),
    };
}
/**
 * The later of a Workspace record's last change and its environment's. A view shows both records, and a client
 * keeps the newer of two views by this instant, so a view from before an environment change must compare as older.
 */
function viewUpdatedAt(updatedAt, environments, environmentId) {
    const environment = environments.require(environmentId).updatedAt;
    return Date.parse(environment) > Date.parse(updatedAt) ? environment : updatedAt;
}
/**
 * Project one saved environment into its Remote value.
 * @param environment - registry snapshot.
 * @returns detached environment projection for Remote consumers.
 */
export function environmentView(environment) {
    return {
        environmentId: environment.id,
        resources: environment.resources,
        createdAt: environment.createdAt,
        updatedAt: environment.updatedAt,
    };
}
/** Project a committed record that the registry entity does not hold yet. */
function changedWorkspaceView(workspaceId, record, environments) {
    return {
        workspaceId: brandString(workspaceId),
        defaultEnvironmentId: record.defaultEnvironmentId,
        path: environments.mainDirectory(record.defaultEnvironmentId),
        title: record.title,
        sessionIds: [...record.sessionIds],
        createdAt: record.createdAt,
        updatedAt: viewUpdatedAt(record.updatedAt, environments, record.defaultEnvironmentId),
    };
}
/** The feed frame of an authoritative Workspace entity and the default environment it names. */
function workspaceUpsert(workspace, environments) {
    return {
        type: 'upsert',
        workspace: workspaceView(workspace, environments),
        defaultEnv: environmentView(environments.require(workspace.defaultEnvironmentId)),
    };
}
/** Owns Workspace domain observation and all active follow generations. */
export class WorkspaceFeed {
    ctx;
    followers = new Set();
    knownIds;
    order;
    archived;
    pinned;
    /** @param ctx - Host context containing the authoritative Workspace registry. */
    constructor(ctx) {
        this.ctx = ctx;
        const baseline = ctx.workspaceRegistry.list();
        this.knownIds = new Set(baseline.map(workspace => String(workspace.id)));
        this.order = baseline.map(workspace => String(workspace.id));
        this.archived = ctx.workspaceRegistry.archivedSessionIds.map(String);
        this.pinned = ctx.workspaceRegistry.pinnedSessionIds.map(String);
        ctx.on('domain/changed', (change) => { this.changed(change); });
        ctx.effect(() => () => {
            for (const follower of this.followers)
                follower.close();
            this.followers.clear();
        }, 'workspace-controller.feed');
    }
    /**
     * Read the complete current projection synchronously.
     * @returns all active Workspaces, the default environment of each, and the archived and pinned Session identities.
     */
    baseline() {
        const { environments } = this.ctx.workspaceRegistry;
        const workspaces = this.ctx.workspaceRegistry.list();
        return {
            items: workspaces.map(workspace => workspaceView(workspace, environments)),
            environments: workspaces.map(workspace => environmentView(environments.require(workspace.defaultEnvironmentId))),
            archivedSessionIds: [...this.ctx.workspaceRegistry.archivedSessionIds],
            pinnedSessionIds: [...this.ctx.workspaceRegistry.pinnedSessionIds],
        };
    }
    /**
     * Open one generation beginning with a complete baseline.
     * @param signal - generation cancellation.
     * @returns baseline followed by ordered Workspace increments.
     */
    async *follow(signal) {
        signal.throwIfAborted();
        const follower = new WorkspaceFollower();
        this.followers.add(follower);
        try {
            yield { type: 'baseline', value: this.baseline() };
            yield* follower.read(signal);
        }
        finally {
            this.followers.delete(follower);
            follower.close();
        }
    }
    changed(change) {
        if (change.domain !== 'workspace')
            return;
        if (change.table === '') {
            if (change.operation !== 'put')
                return;
            const state = workspaceDomainState.parse(change.value);
            const nextOrder = state.workspaceIds.map(String);
            const orderChanged = !sameStrings(this.order, nextOrder);
            for (const id of state.workspaceIds) {
                if (this.knownIds.has(id))
                    continue;
                const workspace = this.ctx.workspaceRegistry.get(id);
                if (workspace === undefined) {
                    throw new Error(`committed Workspace registry references missing Workspace "${id}"`);
                }
                this.knownIds.add(id);
                this.publish(workspaceUpsert(workspace, this.ctx.workspaceRegistry.environments));
            }
            this.order = nextOrder;
            if (orderChanged)
                this.publish({ type: 'order', workspaceIds: [...state.workspaceIds] });
            const nextArchived = state.archivedSessionIds.map(String);
            if (!sameStrings(this.archived, nextArchived)) {
                this.archived = nextArchived;
                this.publish({ type: 'archived', archivedSessionIds: [...state.archivedSessionIds] });
            }
            const nextPinned = state.pinnedSessionIds.map(String);
            if (!sameStrings(this.pinned, nextPinned)) {
                this.pinned = nextPinned;
                this.publish({ type: 'pinned', pinnedSessionIds: [...state.pinnedSessionIds] });
            }
            return;
        }
        if (change.table === 'environments') {
            const environmentId = brandString(change.key);
            if (change.operation !== 'put') {
                this.publish({ type: 'environmentRemoved', environmentId });
                return;
            }
            const { environments } = this.ctx.workspaceRegistry;
            const environment = environments.get(environmentId);
            /* v8 ignore next -- a record deleted before this change was dispatched is reported by its own change. */
            if (environment === undefined)
                return;
            this.publish({ type: 'environment', environment: environmentView(environment) });
            // A changed environment can move the main directory of the Workspace that names it. The registry stores a
            // new Workspace's environment before the Workspace itself, and that write finds no listed Workspace.
            for (const workspace of this.ctx.workspaceRegistry.list()) {
                if (workspace.defaultEnvironmentId === change.key)
                    this.publish(workspaceUpsert(workspace, environments));
            }
            return;
        }
        if (change.table !== 'workspaces')
            return;
        if (change.operation === 'deleted') {
            if (!this.knownIds.delete(change.key))
                return;
            this.publish({ type: 'remove', workspaceId: brandString(change.key) });
            return;
        }
        if (!this.knownIds.has(change.key))
            return;
        const record = workspaceRecord.parse(change.value);
        const { environments } = this.ctx.workspaceRegistry;
        this.publish({
            type: 'upsert',
            workspace: changedWorkspaceView(change.key, record, environments),
            defaultEnv: environmentView(environments.require(record.defaultEnvironmentId)),
        });
    }
    publish(frame) {
        for (const follower of this.followers)
            follower.push(frame);
    }
}
function sameStrings(left, right) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}
class WorkspaceFollower {
    frames = new Deque();
    waiting;
    closed = false;
    push(frame) {
        /* v8 ignore next -- closed followers are removed before later publication can reach them. */
        if (this.closed)
            return;
        this.frames.pushBack(frame);
        this.waiting?.();
    }
    close() {
        if (this.closed)
            return;
        this.closed = true;
        this.waiting?.();
    }
    async *read(signal) {
        while (!this.closed && !signal.aborted) {
            const frame = this.frames.popFront();
            if (frame !== undefined) {
                yield frame;
                continue;
            }
            await this.wait(signal);
        }
    }
    wait(signal) {
        return new Promise((resolve) => {
            const finish = () => {
                signal.removeEventListener('abort', finish);
                /* v8 ignore next -- one read owns the sole installed wait callback. */
                if (this.waiting === finish)
                    this.waiting = undefined;
                resolve();
            };
            this.waiting = finish;
            signal.addEventListener('abort', finish, { once: true });
            /* v8 ignore next -- native signals and the private queue cannot change during this synchronous setup. */
            if (signal.aborted || this.closed || this.frames.size > 0)
                finish();
        });
    }
}
//# sourceMappingURL=feed.js.map