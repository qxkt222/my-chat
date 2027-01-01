var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
/** Independent task preferences over the primary model and one shared auxiliary model. */
import { addAbortListener } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { HarnessError, LlmError } from '@deepseek-ai/dsh-llm';
import { exact, reasoningEffort, SLOT_PREFIX } from './preference.js';
/** A missing primary model or a duplicate task declaration. */
export class AuxiliaryModelError extends HarnessError {
    constructor(message, code) {
        super(message, code);
        this.name = 'AuxiliaryModelError';
    }
}
function conflict(id) {
    return new AuxiliaryModelError(`Conflicting declarations for auxiliary task "${id}"`, 'AUXILIARY_TASK_CONFLICT');
}
function capture(task, target, effort, inherited) {
    if (!target)
        throw new AuxiliaryModelError('Select a primary model or set an auxiliary model.', 'AUXILIARY_MODEL_UNAVAILABLE');
    const { provider, model } = target;
    return {
        route: { provider, model },
        ...effort === undefined ? {} : { requestedEffort: effort },
        configure(controls, info) {
            const levels = info.reasoning?.efforts;
            if (effort !== undefined) {
                const supported = levels?.find(item => item.id === effort);
                if (supported)
                    return { ...controls, reasoningEffort: supported.id };
                const message = `${task.id}: ${provider}/${model} does not support reasoning effort "${effort}"`;
                if (!inherited)
                    throw new LlmError(message, 'UNSUPPORTED_REASONING_EFFORT');
                inherited(message);
            }
            const lowest = task.defaultEffort === 'lowest' ? levels?.[0] : undefined;
            return lowest ? { ...controls, reasoningEffort: lowest.id } : controls;
        },
    };
}
/** Profile preferences and active declarations for auxiliary tasks. */
export class AuxiliaryModel extends Service {
    config;
    static inject = ['llm'];
    static Config = z.object({
        model: z.union(['automatic', exact]).default('automatic').volatile(),
        reasoningEffort: reasoningEffort.volatile(),
        candidates: z.array(exact).default([
            { provider: 'deepseek-account', model: 'deepseek-flash' },
            { provider: 'deepseek-official', model: 'deepseek-flash' },
        ]),
    });
    preferences = new Map();
    tasks = new Map();
    lifetime = new AbortController();
    pending = new Set();
    lookups = new Map();
    constructor(ctx, config) {
        super(ctx, 'auxiliaryModel');
        this.config = config;
        const invalidate = () => { this.lookups.clear(); };
        ctx.on('llm/adapters-updated', invalidate);
        ctx.on('llm/models-updated', invalidate);
        ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)); });
        ctx.effect(() => async () => {
            this.lifetime.abort();
            await Promise.allSettled(this.pending);
        });
    }
    /**
     * Declare one task for the caller's lifetime. Compositions without this service follow the primary model.
     * @param ctx - declaring plugin context.
     * @param task - stable task name, display label and default source.
     * @param page - use a visible bundle's row or opt into a built-in page for standalone and hidden plugins.
     * @returns a handle that follows service replacement and live preference edits.
     * @throws If an active owner already declares different metadata or policy for this id.
     */
    static bindSlot(ctx, task, page = 'bundle') {
        const owner = ctx.fiber.entry?.options.id;
        const rowId = page === 'bundle' ? owner : undefined;
        const descriptor = { ...task, settingsNs: SLOT_PREFIX + task.id, ...rowId === undefined ? {} : { rowId } };
        ctx.get('auxiliaryModel')?.checkDeclaration(descriptor);
        let lastWarning;
        const warn = (message) => {
            if (lastWarning === message)
                return;
            lastWarning = message;
            ctx.logger.warn(message);
        };
        const binding = ctx.inject(['auxiliaryModel'], (child) => {
            child.effect(() => child.auxiliaryModel.register(descriptor));
        });
        return {
            async resolve(primary, signal) {
                signal?.throwIfAborted();
                const service = ctx.get('auxiliaryModel');
                if (!service)
                    return capture(descriptor, typeof primary === 'function' ? await primary() : primary);
                // A service installed after its callers can reject an incompatible declaration during injection.
                if (!service.tasks.get(task.id)?.includes(descriptor))
                    await binding.await();
                if (owner && !service.preferences.has(task.id)) {
                    warn(`Missing or disabled ${descriptor.settingsNs} row for ${owner}. Using the declared model policy.`);
                }
                return service.select(descriptor, warn, primary, signal);
            },
        };
    }
    /**
     * Read active task metadata without querying any provider.
     * @returns tasks in declaration order.
     */
    list() { return [...this.tasks.values()].flatMap(owners => owners.slice(0, 1)); }
    /**
     * Preview Automatic against already loaded provider listings without contacting a provider.
     * @param catalog - advertised models by provider. A null list marks a provider lookup failure.
     * @returns the first listed route, 'primary' after exhausting the candidates, or null on a blocked lookup.
     */
    previewAutomatic(catalog) {
        for (const { provider, model } of this.config.candidates) {
            const listing = catalog.get(provider);
            if (listing === null)
                return null;
            if (listing?.some(item => item.id === model))
                return { provider, model };
        }
        return 'primary';
    }
    /**
     * Attach one independently configured preference row. The task may load before or after it.
     * @param task - stable name passed to bindSlot.
     * @param read - read this row's current model and effort at the start of each operation.
     * @returns a disposer that restores the task's declared defaults.
     * @throws If another row already supplies preferences for the same task.
     */
    registerPreference(task, read) {
        if (this.preferences.has(task))
            throw new AuxiliaryModelError(`Duplicate preferences for "${task}"`, 'AUXILIARY_TASK_CONFLICT');
        this.preferences.set(task, read);
        return () => { this.preferences.delete(task); };
    }
    checkDeclaration(task) {
        const first = this.tasks.get(task.id)?.[0];
        if (first && !isDeepStrictEqual({ ...first, rowId: undefined }, { ...task, rowId: undefined })) {
            throw conflict(task.id);
        }
    }
    register(task) {
        this.checkDeclaration(task);
        const owners = this.tasks.get(task.id) ?? [];
        owners.push(task);
        this.tasks.set(task.id, owners);
        if (owners.length === 1)
            this.notify();
        return () => {
            const index = owners.indexOf(task);
            owners.splice(index, 1);
            if (owners.length === 0)
                this.tasks.delete(task.id);
            if (!owners.length || (index === 0 && owners[0]?.rowId !== task.rowId))
                this.notify();
        };
    }
    notify() {
        for (const listener of this.ctx.events.dispatch('emit', ['auxiliary-model/changed'])) {
            try {
                void Promise.resolve(listener()).catch((error) => { this.ctx.logger.error(error); });
            }
            catch (error) {
                this.ctx.logger.error(error);
            }
        }
    }
    async select(task, warn, primary, signal) {
        const active = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
        active.throwIfAborted();
        const override = this.preferences.get(task.id)?.();
        const source = override?.model ?? task.defaultModel;
        const selection = source === 'auxiliary' ? this.config.model.get() : source;
        const inherit = source === 'auxiliary' && task.defaultEffort === 'inherit' && override?.reasoningEffort === undefined;
        const effort = inherit ? this.config.reasoningEffort.get() : override?.reasoningEffort;
        const selectRoute = (route) => capture(task, route, effort, inherit ? warn : undefined);
        if (typeof selection === 'object')
            return selectRoute(selection);
        const fallback = typeof primary === 'function' ? primary : primary && { ...primary };
        if (selection === 'automatic') {
            for (const { provider, model } of this.config.candidates) {
                const listed = await this.wait(provider, model, active);
                active.throwIfAborted();
                if (listed)
                    return selectRoute({ provider, model });
            }
        }
        const route = typeof fallback === 'function' ? await fallback() : fallback;
        active.throwIfAborted();
        return selectRoute(route);
    }
    /** Discovery can outlive a caller deadline. Drain outstanding provider work when the service stops. */
    async wait(provider, model, signal) {
        const env_1 = { stack: [], error: void 0, hasError: false };
        try {
            const key = JSON.stringify([provider, model]);
            const started = this.lookups.get(key);
            const work = started ?? this.ctx.llm.isModelInCatalog(provider, model);
            if (!started) {
                this.lookups.set(key, work);
                this.pending.add(work);
                const forget = () => {
                    this.pending.delete(work);
                    if (this.lookups.get(key) === work)
                        this.lookups.delete(key);
                };
                void work.then(forget, forget);
            }
            const cancelled = Promise.withResolvers();
            const _listener = __addDisposableResource(env_1, addAbortListener(signal, () => {
                cancelled.reject(signal.reason);
            }), false);
            return await Promise.race([work, cancelled.promise]);
        }
        catch (e_1) {
            env_1.error = e_1;
            env_1.hasError = true;
        }
        finally {
            __disposeResources(env_1);
        }
    }
}
export default AuxiliaryModel;
//# sourceMappingURL=index.js.map