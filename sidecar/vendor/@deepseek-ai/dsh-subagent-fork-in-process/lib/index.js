import z from "@deepseek-ai/schemastery";
//#region lib/types/index.js
/**
* In-process provider whose children inherit the parent's completed steps.
* @module @deepseek-ai/dsh-subagent-fork-in-process
*/
const name = "subagent-fork-in-process";
const inject = ["subagents"];
const Config = z.object({ providerName: z.string().default("fork") });
/** A fork inherits the parent preset and can override the model route. */
var ForkInProcessProvider = class {
	name;
	capabilities = {
		agentOptions: true,
		agentPreset: false,
		depthLimit: true
	};
	inheritsParentContext = true;
	continuable = true;
	constructor(name) {
		this.name = name;
	}
};
function apply(ctx, config) {
	ctx.subagents.registerProvider(new ForkInProcessProvider(config.providerName));
}
//#endregion
export { Config, apply, inject, name };
