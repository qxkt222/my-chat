import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import { errorMessage } from '@deepseek-ai/dsh-error';
import { assertNever, deepFreeze, snapshotJsonValue } from '@deepseek-ai/dsh-util-values';
import { HostUnsupportedError, TOOL_ABORTED, TOOL_ABORTED_BEFORE_DISPATCH, ToolCompositionError, ToolNotFoundError, ToolOutputError } from './contracts.js';
import { APPROVAL_CANCELLED, APPROVAL_ERROR_NAME, APPROVAL_REJECTED, APPROVAL_UNAVAILABLE } from './error-codes.js';
import { validateJsonSchemaValue } from './json-schema.js';
/**
 * Shared invocation stages for batch and program schedulers. Schedulers order
 * prepare and complete calls while dispatch may overlap. Use executeToolBatch
 * for complete calls, including a single-call batch.
 */
export class ToolExecutionPipeline {
    ctx;
    source;
    tools;
    /**
     * @param ctx - registry context owning policy events and approval lookup.
     * @param source - registry lookup and refusals for every call this pipeline runs.
     */
    constructor(ctx, source) {
        this.ctx = ctx;
        this.source = source;
        // Accepted calls retain their event subject while the service is withdrawn during shutdown.
        this.tools = ctx.tools;
    }
    resolveExecution(exec) {
        return this.source.get(exec.name, exec.agent, exec.toolStep);
    }
    /**
     * Run one source lookup or refusal for a call being prepared or dispatched.
     * A composition failure, such as two definitions that appear under the
     * call's name during a step, is logged once with its message, and the call
     * fails with a message the model can act on.
     * @param call - name, call id, and Agent of the call the lookup serves.
     * @param lookup - source lookup or refusal.
     * @returns the lookup result.
     * @throws ToolCompositionError with the model-facing message when the lookup meets a composition failure.
     */
    lookup(call, lookup) {
        try {
            return lookup();
        }
        catch (error) {
            if (!(error instanceof ToolCompositionError))
                throw error;
            const caller = call.agent === undefined ? '' : ` from Agent ${call.agent.id}`;
            this.ctx.logger.warn(`tool "${call.name}" (call ${call.callId}${caller}) cannot run: ${error.message}`);
            throw new ToolCompositionError(`tool "${call.name}" cannot run because it is misconfigured in this environment; do not retry it; use another tool or tell the user`);
        }
    }
    /**
     * The definition prepare captured for one call, while the source still offers exactly it; checked as dispatch starts.
     * @throws ToolNotFoundError when prepare captured none or the source now resolves another definition or none.
     * @throws ToolCompositionError when the lookup meets a composition failure.
     */
    capturedDefinition(exec) {
        const definition = this.dispatchedDefinition(exec);
        if (this.lookup(exec, () => this.resolveExecution(exec)) !== definition)
            throw new ToolNotFoundError(exec.name);
        return definition;
    }
    /**
     * The definition whose output contract a dispatched call's result follows. A
     * call that started keeps it even if its source withdraws the tool meanwhile.
     * @throws ToolNotFoundError when prepare captured no definition.
     */
    dispatchedDefinition(exec) {
        const definition = exec.definition;
        if (definition === undefined)
            throw new ToolNotFoundError(exec.name);
        return definition;
    }
    /** Context deferred by a running tool body, keyed by its scheduler-owned execution. */
    deferredContexts = new WeakMap();
    /** Executions whose tool body declared the current turn complete. */
    concludingExecutions = new WeakSet();
    /** Original caller cancellation, kept outside the wrapper-mutable execution object. */
    cancellationStates = new WeakMap();
    /** Definition-owned final content transform snapshotted before policy begins. */
    contentFinalizers = new WeakMap();
    /** Execution-prepared content installed before post-execute policy. */
    contentProjectors = new WeakMap();
    /**
     * Classify a pending call through the caller's visible tool definition. Only
     * an exact `true` is parallel; unknown, hidden, undeclared, invalid, or
     * throwing classifiers are exclusive, and so is a call whose lookup throws,
     * which preparation then fails alone.
     * @param exec - call name, parsed arguments, and optional agent scope.
     * @returns the fail-closed scheduling mode.
     */
    executionMode(exec) {
        try {
            const tool = this.resolveExecution(exec);
            if (!tool?.isConcurrencySafe)
                return { kind: 'exclusive' };
            const concurrencySafe = tool.isConcurrencySafe(exec.arguments);
            return concurrencySafe === true ? { kind: 'parallel' } : { kind: 'exclusive' };
        }
        catch {
            // Preparation repeats the lookup and settles the call with its failure.
            return { kind: 'exclusive' };
        }
    }
    createExecution(exec) {
        const deferredContexts = [];
        const token = createExecutionToken();
        const callId = exec.callId;
        const rootCallId = exec.rootCallId ?? callId;
        const name = exec.name;
        const agent = exec.agent;
        const parent = exec.parent;
        const signal = exec.signal;
        // Refused calls settle before policy; other unknown tools run policy and fail at dispatch.
        // A lookup that throws, such as on an ambiguity that appears during a step, fails only this call, before policy.
        let visible;
        let refusal;
        try {
            // The snapshotted identity keeps the input's getters from running again.
            const call = { name, callId, ...agent !== undefined ? { agent } : {} };
            visible = this.lookup(call, () => this.source.get(name, agent, exec.toolStep));
            const rejection = this.lookup(call, () => this.source.reject?.(exec));
            if (rejection !== undefined)
                refusal = { error: rejection };
        }
        catch (error) {
            refusal = { error };
        }
        // Capture callbacks before argument getters run; a refused call carries no definition, so none of its callbacks run.
        if (refusal !== undefined)
            visible = undefined;
        let capturedFinalizer = visible?.finalizeContent?.bind(visible);
        const capturedProjector = visible?.projectContent?.bind(visible);
        let args;
        try {
            const detached = snapshotJsonValue(exec.arguments);
            if (detached === undefined) {
                throw new TypeError('tool execution arguments must be losslessly JSON-serializable');
            }
            args = { value: deepFreeze(detached) };
        }
        catch (error) {
            args = { error };
        }
        let host;
        if (visible !== undefined && 'value' in args) {
            try {
                host = this.resolveCallHost({
                    callId, rootCallId, name, signal, arguments: args.value,
                    ...agent !== undefined ? { agent } : {},
                    ...exec.toolStep !== undefined ? { toolStep: exec.toolStep } : {},
                    ...parent !== undefined ? { parent } : {},
                }, visible);
            }
            catch (error) {
                refusal = { error };
                visible = undefined;
                capturedFinalizer = undefined;
            }
        }
        const concludingExecutions = this.concludingExecutions;
        const base = {
            token,
            callId,
            rootCallId,
            name,
            signal,
            ...agent !== undefined ? { agent } : {},
            ...exec.toolStep !== undefined ? { toolStep: exec.toolStep } : {},
            ...visible !== undefined ? { definition: visible } : {},
            ...parent !== undefined ? { parent } : {},
            ...exec.schema !== undefined ? { schema: exec.schema } : {},
            ...host !== undefined ? { host } : {},
            deferContext(context) {
                deferredContexts.push(context);
            },
            concludeTurn() {
                concludingExecutions.add(this);
            },
        };
        if ('error' in args) {
            const execution = { ...base, arguments: undefined };
            this.contentFinalizers.set(execution, capturedFinalizer);
            return { kind: 'final-result', exec: execution, result: toolErrorResult(args.error) };
        }
        const execution = { ...base, arguments: args.value };
        this.deferredContexts.set(execution, deferredContexts);
        this.contentFinalizers.set(execution, capturedFinalizer);
        this.cancellationStates.set(execution, {
            callerSignal: signal,
            bodyInvoked: false,
        });
        if (refusal !== undefined) {
            const result = signal.aborted ? toolAbortedBeforeDispatchResult() : toolErrorResult(refusal.error);
            return { kind: 'final-result', exec: execution, result };
        }
        this.contentProjectors.set(execution, capturedProjector);
        return { kind: 'ready', exec: execution };
    }
    /**
     * The target one call runs on: none for an `'explicit'` or `'independent'`
     * tool; otherwise a program call inherits the target its enclosing execution
     * was prepared with, and a root call asks its definition. The definition must
     * support it.
     * @param exec - the call with its snapshotted arguments.
     * @param definition - the definition the call resolved.
     * @returns the target, or undefined for the local host.
     * @throws HostUnsupportedError when the definition does not support the host.
     */
    resolveCallHost(exec, definition) {
        if (definition.host === 'explicit' || definition.host === 'independent')
            return undefined;
        // A program call runs where its enclosing execution runs; that target travels in the input, so a pipeline that
        // never saw the enclosing execution still inherits it.
        const host = exec.parent === undefined
            ? definition.resolveHost?.(exec.arguments, exec)
            : exec.parent.host;
        if (host !== undefined && definition.host !== 'bound') {
            throw new HostUnsupportedError(definition.name, host.id);
        }
        return host;
    }
    /**
     * Snapshot input, assign its correlation token, settle a call the source
     * refuses, and run ordered pre-execute policy and guards for the others.
     * A refused call reaches no policy, approval, guard, or execution wrapper.
     * Cancellation skips a body that has not started and takes precedence over
     * a refusal.
     * @param input - the caller-supplied execution input.
     * @returns the prepared execution plus the next scheduler stage.
     */
    async prepare(input) {
        const created = this.createExecution(input);
        if (created.kind !== 'ready')
            return created;
        const exec = created.exec;
        if (this.callerCancelled(exec)) {
            return { kind: 'final-result', exec, result: toolAbortedBeforeDispatchResult() };
        }
        try {
            const carrier = scopeTarget(this.tools, exec.agent);
            const gate = await this.ctx.waterfall(carrier, 'tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' }));
            const askResolution = gate.kind === 'ask'
                ? await this.serviceAsk(exec, gate)
                : { decision: gate, approvalCancelled: false };
            const { decision } = askResolution;
            if (this.callerCancelled(exec) && askResolution.approvalCancelled) {
                return { kind: 'post-result', exec, result: toolAbortedBeforeDispatchResult() };
            }
            if (decision.kind === 'cancel') {
                return { kind: 'post-result', exec, result: toolAbortedBeforeDispatchResult() };
            }
            const denial = decision.kind === 'allow' ? this.tools.checkGuards(exec) : decision;
            if (denial !== undefined) {
                const { reason: denialReason, info: denialInfo } = denial;
                return {
                    kind: 'post-result',
                    exec,
                    result: this.materializeFinalResult({
                        content: [{ type: 'text', text: `Error: ${denialReason}` }],
                        isError: true,
                        error: { message: denialReason, ...denialInfo === undefined ? {} : { info: denialInfo } },
                    }),
                };
            }
            if (this.callerCancelled(exec)) {
                return { kind: 'post-result', exec, result: toolAbortedBeforeDispatchResult() };
            }
            return { kind: 'dispatch', exec };
        }
        catch (error) {
            return { kind: 'final-result', exec, result: toolErrorResult(error) };
        }
    }
    /** Whether the original caller signal is currently aborted. */
    callerCancelled(exec) {
        const state = this.cancellationStates.get(exec);
        /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
        if (state === undefined)
            throw new Error('tool registry scheduler invariant violated: missing cancellation state');
        return state.callerSignal.aborted;
    }
    /** Canonical cancellation outcome selected by whether the tool body started. */
    cancellationResult(exec, prior) {
        const state = this.cancellationStates.get(exec);
        /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
        if (state === undefined)
            throw new Error('tool registry scheduler invariant violated: missing cancellation state');
        return state.bodyInvoked
            ? toolAbortedResult(prior)
            : toolAbortedBeforeDispatchResult(prior);
    }
    /**
     * Preserve caller cancellation across signal replacements and drain started bodies. Normalize signal
     * reasons and unbranded AbortError failures after cancellation. Preserve HarnessError identity and
     * unrelated failures.
     */
    async dispatchToolBody(exec) {
        const state = this.cancellationStates.get(exec);
        /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
        if (state === undefined)
            throw new Error('tool registry scheduler invariant violated: missing cancellation state');
        const wrapperSignal = exec.signal;
        const fused = fuseToolSignals(state.callerSignal, wrapperSignal);
        const signal = fused.signal;
        if (isAborted(signal)) {
            fused.dispose();
            return toolAbortedBeforeDispatchResult();
        }
        exec.signal = signal;
        try {
            const tool = this.capturedDefinition(exec);
            state.bodyInvoked = true;
            const returned = await tool.execute(exec.arguments, exec);
            const result = this.createSuccessResult(exec, tool, returned);
            return isAborted(signal)
                ? toolAbortedResult(result)
                : result;
        }
        catch (error) {
            return isAborted(signal) && isUnclassifiedCancellation(error, signal)
                ? cancellationErrorResult(error, true)
                : toolErrorResult(error);
        }
        finally {
            fused.dispose();
            exec.signal = wrapperSignal;
        }
    }
    /**
     * Run around-dispatch and the tool body. Tool and unknown-tool failures still
     * receive post-execute; pipeline failures are already final. Started bodies
     * drain on cancellation before a successful outcome becomes `ABORTED`. After
     * caller cancellation, a wrapper that throws the caller signal's reason or an
     * `Error` named `AbortError` without `HarnessError` identity keeps its message,
     * or the canonical abort message for a messageless reason object, and gains
     * `ABORTED`, or `ABORTED_BEFORE_DISPATCH` when the body never started; a
     * wrapper's `HarnessError` and other failures stay unchanged.
     * @param exec - the execution returned by this pipeline's prepare stage.
     * @returns whether the result still needs post-execute.
     */
    async dispatch(exec) {
        try {
            const mutableExec = exec;
            const carrier = scopeTarget(this.tools, exec.agent);
            const result = await this.ctx.waterfall(carrier, 'tools/execute', mutableExec, () => this.dispatchToolBody(mutableExec));
            const normalized = this.normalizeDispatchResult(exec, result);
            const deferredContexts = this.deferredContexts.get(exec);
            /* v8 ignore next -- dispatch only receives executions minted by this registry's prepare stage */
            if (deferredContexts === undefined)
                throw new Error('tool registry scheduler invariant violated: unprepared execution');
            const resultWithDeferredContexts = deferredContexts.length === 0
                ? normalized
                : this.markCanonical(exec, {
                    ...normalized,
                    additionalContexts: [
                        ...deferredContexts,
                        ...normalized.additionalContexts ?? [],
                    ],
                });
            return {
                kind: 'post-result',
                result: this.callerCancelled(exec) && !resultWithDeferredContexts.isError
                    ? this.cancellationResult(exec, resultWithDeferredContexts)
                    : resultWithDeferredContexts,
            };
        }
        catch (error) {
            return { kind: 'final-result', result: this.wrapperFailureResult(exec, error) };
        }
    }
    /** Classify a failure thrown around dispatch; see {@link dispatch}. */
    wrapperFailureResult(exec, error) {
        const state = this.cancellationStates.get(exec);
        /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
        if (state === undefined)
            throw new Error('tool registry scheduler invariant violated: missing cancellation state');
        if (!isAborted(state.callerSignal) || !isUnclassifiedCancellation(error, state.callerSignal))
            return toolErrorResult(error);
        return cancellationErrorResult(error, state.bodyInvoked);
    }
    /**
     * Run post-execute when required, apply definition-owned content finalization,
     * and publish the lossless, frozen result. Policy and finalization failures
     * become error results. Cancellation replaces a successful outcome before
     * final materialization; tool-owned errors remain intact.
     * @param exec - the execution returned by this pipeline's prepare stage.
     * @param outcome - the preparation or dispatch result awaiting completion.
     * @returns the same materialized result delivered to final observers.
     */
    async complete(exec, outcome) {
        switch (outcome.kind) {
            case 'final-result':
                return this.finish(exec, outcome.result);
            case 'post-result':
                break;
            /* v8 ignore next -- closed-union exhaustiveness guard */
            default:
                return assertNever(outcome, 'scheduled tool outcome');
        }
        const { result } = outcome;
        try {
            const project = this.contentProjectors.get(exec);
            this.contentProjectors.delete(exec);
            const content = project?.(exec, result);
            const projected = content === undefined
                ? result
                : this.markCanonical(exec, this.materializeFinalResult({ ...result, content }));
            const postResult = await this.postExecute(exec, projected);
            return this.finish(exec, this.callerCancelled(exec) && !postResult.isError
                ? this.cancellationResult(exec, postResult)
                : postResult);
        }
        catch (error) {
            return this.finish(exec, toolErrorResult(error));
        }
    }
    /**
     * Materialize the candidate, apply definition-owned content finalization,
     * then materialize and notify the authoritative result.
     * @param exec - the prepared execution.
     * @param result - final result.
     * @returns the materialized final result.
     * @internal
     */
    finish(exec, result) {
        let materializedResult;
        try {
            materializedResult = this.materializeFinalResult(result);
        }
        catch (error) {
            materializedResult = this.materializeFinalResult(toolErrorResult(error));
        }
        let finalResult;
        try {
            finalResult = this.materializeFinalResult(this.applyFinalContent(exec, materializedResult));
        }
        catch (error) {
            finalResult = this.materializeFinalResult(toolErrorResult(error));
        }
        this.notifyResult(exec, finalResult);
        return finalResult;
    }
    /** Apply the snapshotted tool-owned content transform without exposing other result fields. */
    applyFinalContent(exec, result) {
        const finalizeContent = this.contentFinalizers.get(exec);
        if (finalizeContent === undefined)
            return result;
        const content = finalizeContent(exec, result);
        return content === undefined ? result : { ...result, content };
    }
    /** Notify observers without exposing a mutation or error channel into the outcome. */
    notifyResult(exec, result) {
        // Freeze the registry's live object before observers receive its readonly
        // WeakMap-keyable view.
        Object.freeze(exec);
        const { name: toolName, callId } = exec;
        const reportFailure = (error) => {
            this.ctx.logger.warn(`tool "${toolName}" (${callId}): tools/result observer failed: ${errorMessage(error)}`);
        };
        const callbacks = this.ctx.events.dispatch('emit', [
            scopeTarget(this.tools, exec.agent), 'tools/result', exec, result,
        ]);
        for (const callback of callbacks) {
            try {
                const returned = callback(exec, result);
                void Promise.resolve(returned).catch(reportFailure);
            }
            catch (error) {
                reportFailure(error);
            }
        }
    }
    /**
     * Deny when the agent or approval service is missing, including after unload. Preserve distinct
     * refusal, cancellation and unavailable codes so the caller can distinguish a human decision from
     * missing approval.
     */
    async serviceAsk(exec, ask) {
        const approval = this.ctx.get('approval');
        if (approval === undefined) {
            return {
                decision: approvalDenial(ask.reason ?? `tool "${exec.name}" requires approval (not yet supported)`, APPROVAL_UNAVAILABLE),
                approvalCancelled: false,
            };
        }
        if (exec.agent === undefined) {
            return {
                decision: approvalDenial(`tool "${exec.name}" requires approval, but the call has no agent to route it through`, APPROVAL_UNAVAILABLE),
                approvalCancelled: false,
            };
        }
        const outcome = await approval.request({
            agent: exec.agent,
            toolName: exec.name,
            callId: exec.callId,
            ...ask.reason !== undefined ? { reason: ask.reason } : {},
            ...ask.displayReason !== undefined ? { displayReason: ask.displayReason } : {},
            signal: exec.signal,
        });
        switch (outcome) {
            case 'allowed-once': return { decision: { kind: 'allow' }, approvalCancelled: false };
            case 'rejected': return {
                decision: approvalDenial(`the user rejected tool "${exec.name}"`, APPROVAL_REJECTED),
                approvalCancelled: false,
            };
            case 'cancelled': return {
                decision: approvalDenial(`approval for tool "${exec.name}" was cancelled`, APPROVAL_CANCELLED),
                approvalCancelled: true,
            };
            case 'unavailable': return {
                decision: approvalDenial(`tool "${exec.name}" requires approval, but no approval channel is available`, APPROVAL_UNAVAILABLE),
                approvalCancelled: false,
            };
            default: return assertNever(outcome, 'ApprovalOutcome');
        }
    }
    /**
     * Preserve deferred tool context only on acceptance. Blocking replaces the result with corrective
     * feedback and exposes only the blocking decision's explicit contexts. Listener failures become tool
     * errors.
     */
    async postExecute(exec, result) {
        const decision = await this.ctx.waterfall(scopeTarget(this.tools, exec.agent), 'tools/post-execute', exec, result, () => Promise.resolve({ kind: 'accept' }));
        const decisionContexts = decision.additionalContexts ?? [];
        if (decision.kind === 'block') {
            const message = failureMessageFromContent(decision.feedback);
            return this.markCanonical(exec, {
                content: decision.feedback,
                isError: true,
                error: { message, ...decision.info === undefined ? {} : { info: decision.info } },
                ...decisionContexts.length > 0 ? { additionalContexts: decisionContexts } : {},
            });
        }
        if (Object.hasOwn(decision, 'content') && Object.hasOwn(decision, 'value')) {
            throw new TypeError('tools/post-execute accept decision cannot replace both value and content');
        }
        const additionalContexts = [
            ...result.additionalContexts ?? [],
            ...decisionContexts,
        ];
        if (Object.hasOwn(decision, 'value')) {
            if (result.isError) {
                throw new TypeError('tools/post-execute cannot replace the value of a failed result');
            }
            const replaced = this.createSuccessResult(exec, this.dispatchedDefinition(exec), decision.value);
            return this.markCanonical(exec, {
                ...replaced,
                ...additionalContexts.length > 0 ? { additionalContexts } : {},
            });
        }
        return this.markCanonical(exec, {
            ...result,
            ...decision.content !== undefined ? { content: decision.content } : {},
            ...additionalContexts.length > 0 ? { additionalContexts } : {},
        });
    }
    /** Registry-normalized results and the exact dispatch that validated each value. */
    canonicalResults = new WeakMap();
    /** Mark one registry-normalized result as canonical only for its owning dispatch. */
    markCanonical(exec, result) {
        this.canonicalResults.set(result, exec.token);
        return result;
    }
    /** Snapshot, validate, render, and optionally project one successful body value. */
    createSuccessResult(exec, tool, candidate) {
        const detached = snapshotToolValue(tool.name, candidate);
        const violations = validateJsonSchemaValue(tool.output.schema, detached, 'value');
        if (violations.length > 0)
            throw new ToolOutputError(tool.name, violations);
        const value = deepFreeze(detached);
        let rendered;
        try {
            rendered = tool.output.render(exec.arguments, value);
        }
        catch (error) {
            throw projectionError(tool.name, 'render', error);
        }
        const content = snapshotProjection(tool.name, 'render', rendered);
        let meta;
        if (tool.output.presentationMeta !== undefined) {
            let projected;
            try {
                projected = tool.output.presentationMeta(exec.arguments, value);
            }
            catch (error) {
                throw projectionError(tool.name, 'presentationMeta', error);
            }
            meta = snapshotProjection(tool.name, 'presentationMeta', projected);
        }
        const concludesTurn = this.concludingExecutions.has(exec);
        return this.markCanonical(exec, this.materializeFinalResult({
            isError: false,
            value,
            content,
            ...meta !== undefined ? { meta } : {},
            ...concludesTurn ? { concludesTurn: true } : {},
        }));
    }
    /** Normalize an around-dispatch wrapper's authored result through the owning output contract. */
    normalizeDispatchResult(exec, result) {
        if (this.canonicalResults.get(result) === exec.token)
            return result;
        if (result.isError) {
            return this.markCanonical(exec, {
                isError: true,
                error: result.error,
                content: result.content,
                ...result.meta !== undefined ? { meta: result.meta } : {},
                ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
            });
        }
        const normalized = this.createSuccessResult(exec, this.dispatchedDefinition(exec), result.value);
        return this.markCanonical(exec, {
            ...normalized,
            ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
        });
    }
    /** Materialize the authoritative commit outcome once, immediately before `tools/result`. */
    materializeFinalResult(result) {
        const presentation = {
            content: result.content,
            ...result.meta !== undefined ? { meta: result.meta } : {},
            ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
        };
        if (result.isError) {
            return materializePresentation({ isError: true, error: result.error, ...presentation });
        }
        const detached = materializePresentation({
            isError: false,
            ...presentation,
            ...result.concludesTurn === true ? { concludesTurn: true } : {},
        });
        return deepFreeze({ ...detached, value: result.value });
    }
}
/** Convert one projector exception into the canonical invalid-output failure. */
function projectionError(toolName, projector, error) {
    return new ToolOutputError(toolName, [`output.${projector} failed: ${errorMessage(error)}`]);
}
/** Snapshot one projector result before later durable-result materialization. */
function snapshotProjection(toolName, projector, candidate) {
    try {
        const detached = snapshotJsonValue(candidate);
        if (detached === undefined) {
            throw new ToolOutputError(toolName, [`output.${projector} returned non-lossless JSON`]);
        }
        return detached;
    }
    catch (error) {
        if (error instanceof ToolOutputError)
            throw error;
        throw projectionError(toolName, projector, error);
    }
}
/** Snapshot one body or policy value into the canonical invalid-output failure class. */
function snapshotToolValue(toolName, candidate) {
    try {
        const detached = snapshotJsonValue(candidate);
        if (detached === undefined)
            throw new ToolOutputError(toolName, ['value is not lossless JSON']);
        return detached;
    }
    catch (error) {
        if (error instanceof ToolOutputError)
            throw error;
        throw new ToolOutputError(toolName, [`value snapshot failed: ${errorMessage(error)}`]);
    }
}
/** Derive one failure message from policy feedback without changing its rendered blocks. */
function failureMessageFromContent(content) {
    const text = content
        .map(block => block.type === 'text' ? block.text : `[${block.type} content]`)
        .join('\n');
    return text.length > 0 ? text : 'tool result blocked by post-execute policy';
}
/** Snapshot and freeze one durable tool-result projection or reject lossy data. */
function materializePresentation(candidate) {
    const detached = snapshotJsonValue(candidate);
    if (detached === undefined) {
        throw new TypeError('tool result must be losslessly JSON-serializable');
    }
    return deepFreeze(detached);
}
/** Structured `{ name, code }` for a thrown HarnessError, else undefined. */
function errorInfo(error) {
    try {
        return error instanceof HarnessError ? { name: error.name, code: error.code } : undefined;
    }
    catch {
        return undefined;
    }
}
/** Materialize a non-granting approval outcome as a denial with routable `ApprovalError` identity. */
function approvalDenial(reason, code) {
    return { kind: 'deny', reason, info: { name: APPROVAL_ERROR_NAME, code } };
}
/** Whether a value thrown after cancellation is that cancellation and carries no identity of its own. */
function isUnclassifiedCancellation(error, signal) {
    if (errorInfo(error) !== undefined)
        return false;
    try {
        return error === signal.reason || (error instanceof Error && error.name === 'AbortError');
    }
    catch {
        // A value whose prototype or `name` cannot be read is not a recognizable cancellation.
        return false;
    }
}
/**
 * Result for a recognized cancellation: the thrown message, or the canonical
 * abort message when the thrown value is an object without a string `message`,
 * such as an `AgentCancelCause` signal reason.
 */
function cancellationErrorResult(error, bodyInvoked) {
    if (isMessagelessObject(error))
        return bodyInvoked ? toolAbortedResult() : toolAbortedBeforeDispatchResult();
    return toolErrorResult(error, { name: 'AbortError', code: bodyInvoked ? TOOL_ABORTED : TOOL_ABORTED_BEFORE_DISPATCH });
}
/** Whether a thrown value is a non-Error object without a string `message`; its own `toString` is not consulted. */
function isMessagelessObject(error) {
    try {
        return typeof error === 'object' && error !== null && !(error instanceof Error)
            && !('message' in error && typeof error.message === 'string');
    }
    catch {
        // A value whose prototype or `message` cannot be read keeps the generic message path.
        return false;
    }
}
/** Mint a same-process correlation token whose identity is its value. */
function createExecutionToken() {
    return Symbol('dsh.tool.execution');
}
function toolErrorResult(error, info = errorInfo(error)) {
    const message = errorMessage(error);
    return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
        error: { message, ...info ? { info } : {} },
    };
}
/** Read live abort state across an await without treating it as synchronously immutable. */
function isAborted(signal) {
    return signal.aborted;
}
/**
 * Fuse caller and wrapper cancellation without nesting `AbortSignal.any`.
 * Keeping the relay dispatch-scoped also removes listeners when work settles.
 */
function fuseToolSignals(caller, wrapper) {
    if (caller === wrapper)
        return { signal: caller, dispose() { } };
    const controller = new AbortController();
    let listening = false;
    const dispose = () => {
        if (!listening)
            return;
        listening = false;
        caller.removeEventListener('abort', abortFromCaller);
        wrapper.removeEventListener('abort', abortFromWrapper);
    };
    const abortFrom = (source) => {
        const reason = source.reason;
        controller.abort(reason);
        dispose();
    };
    const abortFromCaller = () => { abortFrom(caller); };
    const abortFromWrapper = () => { abortFrom(wrapper); };
    if (wrapper.aborted)
        abortFromWrapper();
    else if (caller.aborted)
        abortFromCaller();
    else {
        listening = true;
        caller.addEventListener('abort', abortFromCaller, { once: true });
        wrapper.addEventListener('abort', abortFromWrapper, { once: true });
    }
    return { signal: controller.signal, dispose };
}
/** Canonical result when cancellation supersedes success after body invocation. */
function toolAbortedResult(prior) {
    const additionalContexts = prior?.additionalContexts ?? [];
    return {
        content: [{ type: 'text', text: 'Error: tool call aborted' }],
        isError: true,
        error: {
            message: 'tool call aborted',
            info: { name: 'AbortError', code: TOOL_ABORTED },
        },
        ...additionalContexts.length > 0 ? { additionalContexts } : {},
    };
}
/** Canonical result when cancellation prevents tool body invocation. */
function toolAbortedBeforeDispatchResult(prior) {
    const additionalContexts = prior?.additionalContexts ?? [];
    return {
        content: [{ type: 'text', text: 'Error: tool call aborted before dispatch' }],
        isError: true,
        error: {
            message: 'tool call aborted before dispatch',
            info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
        },
        ...additionalContexts.length > 0 ? { additionalContexts } : {},
    };
}
export { DEFAULT_MAX_PARALLEL_TOOL_CALLS, executeToolBatch } from './batch.js';
export { ToolEntries } from './entries.js';
export { ToolStep } from './step.js';
export { NativeToolRegistry } from './native-registry.js';
export { AgentToolRegistry } from './agent-tools.js';
//# sourceMappingURL=pipeline.js.map