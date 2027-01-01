import { HarnessError } from '@deepseek-ai/dsh-llm';
import z from '@deepseek-ai/schemastery';
import { exact, reasoningEffort, SLOT_PREFIX } from './preference.js';
export const name = 'auxiliary-model-slot';
export const inject = ['auxiliaryModel'];
export const Config = z.object({
    model: z.union(['auxiliary', 'primary', exact]).volatile(),
    reasoningEffort: reasoningEffort.volatile(),
});
/** Register this row's live preference for the lifetime of its Loader entry. */
export function apply(ctx, config) {
    const id = ctx.fiber.entry?.options.id;
    if (!id?.startsWith(SLOT_PREFIX) || id === SLOT_PREFIX) {
        throw new HarnessError('Use auxiliary-model-<task> as the model preference row id.', 'AUXILIARY_SLOT_ID_INVALID');
    }
    ctx.effect(() => ctx.auxiliaryModel.registerPreference(id.slice(SLOT_PREFIX.length), () => ({
        model: config.model.get(), reasoningEffort: config.reasoningEffort.get(),
    })));
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)); });
}
//# sourceMappingURL=slot.js.map