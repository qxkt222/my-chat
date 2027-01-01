/** Durable Host-wide Schedule tasks, independently of Session activation. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { brandString } from '@deepseek-ai/dsh-brand';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { decodeScheduleRecord } from './domain.js';
const recordSchema = z.unknown().transform((value, context) => {
    try {
        return decodeScheduleRecord(value);
    }
    catch (error) {
        context.addIssue({ code: 'custom', message: String(error) });
    }
    return z.NEVER;
});
/** Canonical millisecond UTC instant with a four-digit year. */
const instantSchema = z.iso.datetime({ precision: 3 }).refine(value => !value.startsWith('0000-'), {
    message: 'Expected a canonical four-digit-year UTC calendar instant',
});
/** Identity of one delivered inbox message: non-empty, without surrounding whitespace. */
const messageIdSchema = z.string().min(1).refine(value => value.trim() === value).transform(brandString);
/** Non-empty saved Session identity. */
const sessionIdSchema = z.string().min(1).transform(brandString);
const deliveryReceiptSchema = z.object({
    scheduledAt: instantSchema,
    deliveredAt: instantSchema,
    messageId: messageIdSchema,
    targetSessionId: sessionIdSchema.optional(),
}).strict();
const deliveryHistorySchema = z.object({
    records: z.array(deliveryReceiptSchema.extend({ prompt: z.string().exactOptional() }).strict()),
    earlierRecordsUnavailable: z.boolean(),
    earlierRecordsPruned: z.boolean().default(false),
}).strict().refine(history => new Set(history.records.map(record => record.messageId)).size === history.records.length, {
    message: 'Delivery history message identities must be unique within a task',
});
const destinationSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('workspace'), workspaceId: z.string().min(1).transform(brandString) }).strict(),
    z.object({ kind: z.literal('directory'), cwd: z.string().min(1) }).strict(),
    z.object({ kind: z.literal('default') }).strict(),
]);
const createSpecSchema = z.union([
    z.object({ destination: destinationSchema, agentPreset: z.string().min(1).exactOptional() }).strict(),
    z.object({ cwd: z.string().min(1).exactOptional(), agentPreset: z.string().min(1).exactOptional() }).strict(),
]);
/**
 * The directory of a creation value written before version 3, which still names the Workspace that starts there.
 * @param create - Stored creation values.
 * @returns the directory, or undefined for a version 3 value and for an earlier one that named no directory.
 */
export function legacyDirectoryOf(create) {
    return 'destination' in create ? undefined : create.cwd;
}
/**
 * Read where a stored creation value starts its Session. A directory written before version 3 reads as a
 * directory: its Session starts there, and {@link legacyDirectoryOf} tells that it still names a Workspace.
 * @param create - Stored creation values.
 * @returns the destination.
 */
export function destinationOf(create) {
    if ('destination' in create)
        return create.destination;
    if (create.cwd === undefined)
        return { kind: 'default' };
    return { kind: 'directory', cwd: create.cwd };
}
/**
 * Give the creation values the management API reports for a stored value.
 * @param create - Stored creation values.
 * @returns `workspaceId`, `cwd`, or neither, with the Agent preset when one is stored.
 */
export function createSpecOf(create) {
    const destination = destinationOf(create);
    const preset = create.agentPreset === undefined ? {} : { agentPreset: create.agentPreset };
    switch (destination.kind) {
        case 'workspace': return { workspaceId: destination.workspaceId, ...preset };
        case 'directory': return { cwd: destination.cwd, ...preset };
        case 'default': return preset;
        /* v8 ignore next 4 -- the cases cover every destination kind. */
        default: {
            const unreachable = destination;
            throw /* plain-error: static exhaustiveness guard of a closed same-process union */ new Error(`schedule: unknown destination ${String(unreachable)}`);
        }
    }
}
/**
 * Give the destination the management API reports for a stored one.
 * @param target - Stored destination.
 * @returns the same destination with public creation values.
 */
export function publicTarget(target) {
    if (target.kind === 'session')
        return target;
    return { ...target, create: createSpecOf(target.create) };
}
const targetSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('session'), sessionId: sessionIdSchema }).strict(),
    z.object({ kind: z.literal('new_once'), sessionId: sessionIdSchema.optional(), create: createSpecSchema.default({}) }).strict(),
    z.object({ kind: z.literal('new'), create: createSpecSchema.default({}) }).strict(),
]);
/** Stable reservation for a task without a saved destination; reads never allocate or persist a Session. */
function defaultSessionId(id) {
    return brandString(`session-schedule-${createHash('sha256').update(id).digest('hex')}`);
}
/**
 * Version-3 task schema accepting version-1 and version-2 rows. New metadata is optional on disk. An explicit target
 * ignores the former Session binding; a missing target uses that binding or a stable create-once destination.
 * Normal decoding does not write. The next edit or delivery writes this current shape without `sessionId`.
 */
export const scheduleTaskSchema = z.object({
    record: recordSchema,
    sessionId: z.unknown().optional(),
    target: targetSchema.optional(),
    involvedSessionIds: z.array(sessionIdSchema).optional(),
    status: z.enum(['active', 'paused', 'ended', 'inactive']).default('active'),
    createdAt: instantSchema.optional(),
    updatedAt: instantSchema.optional(),
    lastDelivery: deliveryReceiptSchema.optional(),
    deliveryHistory: deliveryHistorySchema.optional(),
    pendingDelivery: z.object({ targetSessionId: sessionIdSchema }).strict().optional(),
}).strict().transform(({ sessionId, target: savedTarget, lastDelivery, deliveryHistory, ...task }, context) => {
    const binding = savedTarget === undefined && sessionId !== undefined ? sessionIdSchema.safeParse(sessionId) : undefined;
    if (binding?.success === false) {
        context.addIssue({ code: 'custom', path: ['sessionId'], message: 'A missing target requires a valid stored Session binding' });
        return z.NEVER;
    }
    const target = savedTarget === undefined
        ? binding?.success === true
            ? { kind: 'session', sessionId: binding.data }
            : { kind: 'new_once', sessionId: defaultSessionId(task.record.id), create: {} }
        : savedTarget.kind === 'new_once'
            ? { ...savedTarget, sessionId: savedTarget.sessionId ?? defaultSessionId(task.record.id) }
            : savedTarget;
    const hasReceiptTarget = savedTarget === undefined
        ? binding?.success === true
        : savedTarget.kind !== 'new' && savedTarget.sessionId !== undefined;
    const receipts = [lastDelivery, ...(deliveryHistory?.records ?? [])];
    if (!hasReceiptTarget && receipts.some(value => value !== undefined && value.targetSessionId === undefined)) {
        context.addIssue({ code: 'custom', message: 'A saved delivery without an existing destination must name its target Session' });
        return z.NEVER;
    }
    const receipt = (value) => {
        if (value.targetSessionId !== undefined)
            return { ...value, targetSessionId: value.targetSessionId };
        /* v8 ignore next -- the receipt-destination validation above rejects this combination before normalization. */
        if (target.kind === 'new')
            throw new Error('A delivery to a fresh Session must name its target Session');
        return { ...value, targetSessionId: target.sessionId };
    };
    const last = lastDelivery === undefined ? undefined : receipt(lastDelivery);
    const history = deliveryHistory === undefined
        ? { records: last === undefined ? [] : [last], earlierRecordsUnavailable: true, earlierRecordsPruned: false }
        : { ...deliveryHistory, records: deliveryHistory.records.map(value => receipt(value)) };
    return {
        ...task,
        target,
        status: task.status === 'inactive' ? 'ended' : task.status,
        involvedSessionIds: task.involvedSessionIds ?? (target.kind === 'new' ? [] : [target.sessionId]),
        ...(last === undefined ? {} : { lastDelivery: last }),
        deliveryHistory: history,
    };
}).refine((task) => {
    const latest = task.deliveryHistory.records.at(-1);
    if (latest === undefined)
        return task.lastDelivery === undefined;
    const { prompt: _prompt, ...receipt } = latest;
    return isDeepStrictEqual(receipt, task.lastDelivery);
}, {
    message: 'Last delivery must match the latest saved delivery receipt',
});
/**
 * Authoritative Host tasks retain their domain, backend routing, and envelope. Version 3 stores the destination of
 * a creation target by kind and also reads versions 1 and 2, whose directory targets keep their form until a
 * Workspace is found for them. Opening and decoding write nothing.
 */
export const scheduleDomain = defineDomain({
    name: 'schedule', version: 3, compatibleVersions: [1, 2],
    tables: { tasks: domainTable(scheduleTaskSchema) },
});
//# sourceMappingURL=storage.js.map