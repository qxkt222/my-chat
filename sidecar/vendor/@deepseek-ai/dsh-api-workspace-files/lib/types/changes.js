/**
 * Target-scoped filesystem watches and `fs/observed` invalidations for `changes`.
 * Each generation sends `ready` after watcher initialization, then reads current
 * target metadata for matching queued and live invalidations.
 */
import { Deque } from '@deepseek-ai/dsh-deque';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { authorizeLocation } from './scope-auth.js';
/** Owns target watches, instrumented observations, and every open `changes` generation. */
export class WorkspaceChangeFeed {
    ctx;
    followers = new Set();
    /** @param ctx - Host context carrying the filesystem the observations come from. */
    constructor(ctx) {
        this.ctx = ctx;
        ctx.on('fs/observed', (target, observation) => {
            for (const follower of this.followers)
                follower.push([target, observation]);
        });
        ctx.effect(() => async () => {
            const followers = [...this.followers];
            await Promise.all(followers.map(follower => follower.close()));
            this.followers.clear();
        }, 'workspace-files.changes');
    }
    /**
     * Open one target watch. When the target is a directory (initially or after a later change),
     * {@link authorizeLocation} confines it to `scope`'s authorized roots once before watching starts
     * or a change frame is emitted.
     * @param scope - authorized Session filesystem context resolved at the lookup gate.
     * @param location - target host and absolute path; Host metadata determines whether it is a file or directory.
     * @param signal - generation cancellation.
     * @returns `ready` after watching starts, then current metadata for target invalidations.
     */
    async *follow(scope, location, signal) {
        signal.throwIfAborted();
        const { path } = location;
        // Instrumented observations remain queued while the target resolves.
        const follower = new ChangeFollower(() => {
            signal.removeEventListener('abort', cancel);
            this.followers.delete(follower);
        });
        signal = AbortSignal.any([signal, follower.controller.signal]);
        const aborted = () => signal.aborted;
        const cancel = () => {
            void follower.close().catch((error) => { this.ctx.logger.error(error); });
        };
        signal.addEventListener('abort', cancel, { once: true });
        this.followers.add(follower);
        let unwatch;
        try {
            // Setup shares cancellation, so a late resolution cannot acquire a watcher.
            const target = await this.ctx.fs.resolve(path, { signal }).catch((error) => {
                if (aborted())
                    return undefined;
                throw error;
            });
            if (target === undefined || aborted())
                return;
            let directoryAuthorized = false;
            const stat = async () => {
                const info = await this.ctx.fs.stat(target, signal).catch((error) => {
                    if (aborted())
                        return undefined;
                    throw error;
                });
                if (aborted())
                    return undefined;
                if (info?.type === 'directory' && !directoryAuthorized) {
                    await authorizeLocation(scope, location, { fs: this.ctx.fs, signal, target }).catch((error) => {
                        if (aborted())
                            return;
                        throw error;
                    });
                    if (aborted())
                        return undefined;
                    directoryAuthorized = true;
                }
                return info;
            };
            await stat();
            if (aborted())
                return;
            try {
                unwatch = await this.ctx.fs.watch(target, (error) => {
                    if (error !== undefined)
                        follower.fail(error);
                    else if (!follower.isClosed)
                        follower.push([target]);
                }, signal);
                if (follower.error !== undefined)
                    throw follower.error;
            }
            catch (error) {
                if (aborted() && follower.error === undefined)
                    return;
                const failure = follower.error ?? error;
                throw new RemoteError('workspace-file/watch-unsupported', failure instanceof Error ? failure.message : String(failure), { path });
            }
            follower.initialized.resolve(unwatch);
            if (aborted())
                return;
            yield { kind: 'ready' };
            for await (const [observed] of follower.read()) {
                if (observed.targetKey !== target.targetKey)
                    continue;
                const info = await stat();
                if (aborted())
                    return;
                const absolutePath = this.ctx.fs.processPath(target);
                yield {
                    kind: 'change',
                    change: info !== undefined
                        ? { absolutePath, version: info.version }
                        : { absolutePath, absent: true },
                };
            }
        }
        finally {
            follower.initialized.resolve(unwatch);
            await follower.close();
        }
    }
}
/** One generation's queue: observations wait here until its consumer pulls them. */
class ChangeFollower {
    release;
    controller = new AbortController();
    initialized = Promise.withResolvers();
    error;
    queue = new Deque();
    wake;
    closed = false;
    closing;
    constructor(release) {
        this.release = release;
    }
    /** Whether this generation has stopped accepting invalidations. */
    get isClosed() {
        return this.closed;
    }
    push(observed) {
        if (this.closed)
            return;
        this.queue.pushBack(observed);
        this.wake?.();
    }
    close() {
        if (this.closing !== undefined)
            return this.closing;
        this.closed = true;
        this.closing = this.initialized.promise.then(unwatch => unwatch?.()).finally(this.release);
        this.controller.abort();
        this.wake?.();
        return this.closing;
    }
    fail(error) {
        this.error = error;
        this.controller.abort();
    }
    /** Drain until closed or aborted; anything still queued then is dropped with the generation. */
    async *read() {
        while (!this.closed) {
            const observed = this.queue.popFront();
            if (observed !== undefined) {
                yield observed;
                continue;
            }
            await new Promise((resolve) => { this.wake = resolve; });
            this.wake = undefined;
        }
        if (this.error !== undefined)
            throw this.error;
    }
}
//# sourceMappingURL=changes.js.map