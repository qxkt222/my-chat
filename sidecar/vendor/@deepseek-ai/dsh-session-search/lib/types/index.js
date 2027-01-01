/**
 * Standalone session full-text search Service Definition (`ctx.sessionSearch`).
 *
 * Providers maintain their own disposable full-text index and expose ranked,
 * highlighted matches across all sessions, selected workspaces, or one session
 * without depending on `SessionQueryEngine` or `SessionObservation`.
 * @module @deepseek-ai/dsh-session-search
 */
import { Service } from '@deepseek-ai/cordis';
import { HarnessError } from '@deepseek-ai/dsh-error';
/**
 * Every semantic field in canonical display order. The `Record` key type fails compilation when
 * `SessionSearchField` gains or loses a member that this list does not.
 */
const SESSION_SEARCH_FIELD_GATE = {
    'title': true,
    'prompt': true,
    'response': true,
    'thinking': true,
    'tool-call': true,
    'tool-result': true,
};
/** Every semantic field known to the session-search contract, in canonical display order. */
export const SESSION_SEARCH_FIELDS = Object.keys(SESSION_SEARCH_FIELD_GATE);
/**
 * Typed failure raised by `ctx.sessionSearch` implementations and consumers.
 */
export class SessionSearchError extends HarnessError {
    code;
    /**
     * @param message - human-readable failure diagnostic.
     * @param code - closed machine-routable failure classification.
     * @param options - optional underlying cause.
     */
    constructor(message, code, options) {
        super(message, code, options);
        this.code = code;
    }
}
/**
 * Abstract standalone session full-text search service (`ctx.sessionSearch`).
 *
 * Concrete providers implement {@link capabilities}, {@link stream}, and
 * {@link searchSession}; {@link search} collects {@link stream} frames into one
 * bounded result for unary callers such as model tools.
 */
export class SessionSearchService extends Service {
    constructor(ctx) {
        super(ctx, 'sessionSearch');
    }
    /**
     * Collect the streamed cross-session or workspace-scoped hits into one bounded result, in arrival order,
     * and stop reading the stream at its first `done` frame.
     * @param query - search text, scope, field selection, session filters, and result limit.
     * @param options - cancellation signal, content-excerpt preference, and continuation flag, passed to {@link stream}.
     * @returns collected session hits with the `hasMore` and `complete` indicators.
     */
    async search(query, options) {
        const items = [];
        for await (const frame of this.stream(query, options)) {
            if (frame.type === 'matches') {
                items.push(...frame.items);
            }
            else {
                return { items, hasMore: frame.hasMore, complete: frame.complete };
            }
        }
        throw new SessionSearchError('session search stream ended without a terminal done frame', 'SESSION_SEARCH_INDEX_FAILED');
    }
}
export default SessionSearchService;
//# sourceMappingURL=index.js.map