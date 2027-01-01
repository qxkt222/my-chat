/** Composable tool registries and the batches `ctx.tools.execute()` runs. @module */
import { HarnessError } from '@deepseek-ai/dsh-llm';
/** A drained batch failed internally; only the included results are committed. */
export class ToolBatchExecutionError extends Error {
    partial;
    constructor(cause, partial) {
        super('Tool batch execution failed', { cause });
        this.partial = partial;
        this.name = 'ToolBatchExecutionError';
    }
}
/** The selected root registry is missing or unloaded; another registry must not take its calls. */
export class ToolRegistryUnavailableError extends HarnessError {
    constructor() {
        super('The selected tool registry is unavailable. Load a native or PTC tool registry in this composition before running the agent.', 'TOOL_REGISTRY_UNAVAILABLE');
        this.name = 'ToolRegistryUnavailableError';
    }
}
//# sourceMappingURL=registry.js.map