/** Tool definitions and invocation data shared by tool registries. @module */
import { HarnessError } from '@deepseek-ai/dsh-llm';
import { HOST_UNAVAILABLE, HOST_UNSUPPORTED, TOOL_CONTEXT_UNAVAILABLE } from './error-codes.js';
/** Reserved model-facing program transport name. */
export const RUN_CODE_NAME = 'run_code';
/**
 * A tool name resolves to more than one candidate in the scope that decides it,
 * or a registry inclusion reaches the registry that is being queried.
 */
export class ToolCompositionError extends HarnessError {
    /**
     * @param message - names the ambiguous tool or the inclusion cycle.
     */
    constructor(message) {
        super(message, 'INVALID_TOOL_COMPOSITION');
        this.name = 'ToolCompositionError';
    }
}
/** A call targets a non-local host that its tool does not support. */
export class HostUnsupportedError extends HarnessError {
    toolName;
    host;
    /**
     * @param toolName - called tool.
     * @param host - host the call targets.
     */
    constructor(toolName, host) {
        super(`tool "${toolName}" runs only on the local host, but this call targets host "${host}"; switch back to the local host or use a tool that supports execution hosts`, HOST_UNSUPPORTED);
        this.toolName = toolName;
        this.host = host;
        this.name = 'HostUnsupportedError';
    }
}
/** A call targets a non-local host, but no execution host registry is loaded to run it. */
export class HostUnavailableError extends HarnessError {
    host;
    /** @param host - host the call targets. */
    constructor(host) {
        super(`host "${host}" is unavailable: no execution host registry is loaded`, HOST_UNAVAILABLE);
        this.host = host;
        this.name = 'HostUnavailableError';
    }
}
/** Canonical error code for cancellation after a tool body was invoked. */
export const TOOL_ABORTED = 'ABORTED';
/** Canonical error code for cancellation before a tool body was invoked. */
export const TOOL_ABORTED_BEFORE_DISPATCH = 'ABORTED_BEFORE_DISPATCH';
/**
 * Thrown (internally) when a call names no definition its caller may execute.
 * Extends {@link HarnessError} (`code: 'UNKNOWN_TOOL'`) so an unknown-tool
 * failure is as routable as a tool-thrown one — retry/sandbox/replay code can
 * distinguish it from a tool body's own error.
 */
export class ToolNotFoundError extends HarnessError {
    /**
     * @param toolName - the name the caller asked for.
     * @param callable - the entries the caller can call directly, which the message
     *   lists; given when the name is a tool the caller can reach only from those
     *   entries, such as a program binding, and omitted otherwise. An empty list
     *   adds nothing to the message.
     */
    constructor(toolName, callable = []) {
        super(callable.length === 0
            ? `unknown tool "${toolName}"`
            : `unknown tool "${toolName}"; tools you can call directly: ${callable.join(', ')}`, 'UNKNOWN_TOOL');
        this.name = 'ToolNotFoundError';
    }
}
/**
 * Thrown by a tool body when its composition or call lacks context the tool
 * requires, such as a calling Agent, an injected service, or an open turn.
 * The failure is not an argument the model can correct; `message` names the
 * missing context.
 */
export class ToolContextUnavailableError extends HarnessError {
    /**
     * @param message - names the tool and the missing context.
     * @param options - standard `cause` chaining.
     */
    constructor(message, options) {
        super(message, TOOL_CONTEXT_UNAVAILABLE, options);
        this.name = 'ToolContextUnavailableError';
    }
}
/** Thrown when a tool body or post-policy value violates its declared output. */
export class ToolOutputError extends HarnessError {
    /** Schema/value violations in validation order. */
    violations;
    constructor(toolName, violations) {
        super(`tool "${toolName}" returned invalid output: ${violations.join('; ')}`, 'INVALID_TOOL_OUTPUT');
        this.name = 'ToolOutputError';
        this.violations = violations;
    }
}
//# sourceMappingURL=contracts.js.map