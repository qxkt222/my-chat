import { HarnessError } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
/** A fixed route requires both provider and model identifiers. */
const exact = z.object({
	provider: z.string().min(1).required(),
	model: z.string().min(1).required()
});
/** An omitted effort delegates to the task's inherited policy. */
const reasoningEffort = z.string().min(1);
//#endregion
//#region lib/types/slot.js
const name = "auxiliary-model-slot";
const inject = ["auxiliaryModel"];
const Config = z.object({
	model: z.union([
		"auxiliary",
		"primary",
		exact
	]).volatile(),
	reasoningEffort: reasoningEffort.volatile()
});
/** Register this row's live preference for the lifetime of its Loader entry. */
function apply(ctx, config) {
	const id = ctx.fiber.entry?.options.id;
	if (!id?.startsWith("auxiliary-model-") || id === "auxiliary-model-") throw new HarnessError("Use auxiliary-model-<task> as the model preference row id.", "AUXILIARY_SLOT_ID_INVALID");
	ctx.effect(() => ctx.auxiliaryModel.registerPreference(id.slice(16), () => ({
		model: config.model.get(),
		reasoningEffort: config.reasoningEffort.get()
	})));
	ctx.inject(["settings"], (child) => {
		child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
	});
}
//#endregion
export { Config, apply, inject, name };
