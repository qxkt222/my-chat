//#region lib/types/index.js
/** Cordis plugin name. */
const name = "progress-updates";
/** Service that owns scoped prompt sections. */
const inject = ["systemPrompt"];
/**
* Ask the agent to report progress at natural checkpoints.
* @param ctx - Scope in which the guidance applies.
*/
function apply(ctx) {
	ctx.systemPrompt.section({
		name: "behavior:progress-updates",
		order: ctx.systemPrompt.getSectionOrder("BEHAVIOR_PROGRESS_UPDATES"),
		text: "Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next."
	});
}
//#endregion
export { apply, inject, name };
