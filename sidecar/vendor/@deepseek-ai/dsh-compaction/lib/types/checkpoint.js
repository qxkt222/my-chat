/**
 * Creates and recognizes persisted checkpoint messages without loading Cordis. Clients import the source
 * type through the types entry to avoid Host Context declarations.
 * @see [Recognizing condensed history](../README.md#recognizing-condensed-history)
 * @module @deepseek-ai/dsh-compaction/checkpoint
 */
const COMPACT_CHECKPOINT_MARKER = Object.freeze({ kind: 'compact-checkpoint' });
/**
 * Create a checkpoint source correlated with one compaction transaction.
 * @param compactionId - owning compaction identity.
 * @param sourceCommandId - initiating manual command, when present.
 * @returns immutable checkpoint source.
 */
export function compactCheckpointSource(compactionId, sourceCommandId) {
    return Object.freeze({
        ...COMPACT_CHECKPOINT_MARKER,
        compactionId,
        ...sourceCommandId === undefined ? {} : { sourceCommandId },
    });
}
/**
 * Test whether a persisted message source identifies a compaction checkpoint.
 * @param source - source restored from a surface user message.
 * @returns whether the source carries the backend-independent checkpoint marker.
 */
export function isCompactCheckpointSource(source) {
    return source.kind === 'compact-checkpoint';
}
//# sourceMappingURL=checkpoint.js.map