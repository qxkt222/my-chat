import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { CompactionEngine, ManualCompactionError, compactCheckpointSource, isCompactCheckpointSource, toolPairingBalancedAfter, toolPairingBalancedBefore } from "@deepseek-ai/dsh-compaction";
import { BlockAssembler, CONTEXT_WINDOW_EXCEEDED_CODE, HarnessError, IMAGE_OFFLOAD_REQUIRED_CODE, LlmError, contentHasImage, createUserMessage, errorChain, freezeMessage } from "@deepseek-ai/dsh-llm";
import { assertNever, deepFreeze } from "@deepseek-ai/dsh-util-values";
import { z as z$1 } from "zod";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { brandString } from "@deepseek-ai/dsh-brand";
import { ROLE_OVERHEAD, estimateContent, estimateToolsTokens } from "@deepseek-ai/dsh-token-meter/estimate";
import { SessionSeq } from "@deepseek-ai/dsh-session";
//#region lib/types/answered-route.js
/**
* Host-only Session projection of the route that produced the latest assistant message.
*
* @module @deepseek-ai/dsh-compaction-basic/answered-route
*/
/**
* Fold of every `assistant/message` source. A request that ends without an
* assistant message, such as one the provider rejects, leaves the state unchanged.
*/
const answeredRouteProjectionDefinition = {
	key: "compactionAnsweredRoute",
	stateVersion: 1,
	stateSchema: z$1.object({
		provider: z$1.string(),
		model: z$1.string()
	}).strict().nullable(),
	init: () => null,
	apply: (state, event) => {
		if (event.type !== "assistant/message") return state;
		const { provider, model } = event.data.message.source;
		return state?.provider === provider && state.model === model ? state : {
			provider,
			model
		};
	}
};
//#endregion
//#region lib/types/output-cap.js
/**
* Output space of a summary request inside the summary model's context window.
*
* The input is an estimate, so part of the room it leaves stays unused: a
* quarter of the room, at most 32,768 tokens.
*
* @module
*/
/** Largest part of the room held back for estimate error. */
const MARGIN_TOKENS = 32768;
/** The margin is one part in this many of the room, up to {@link MARGIN_TOKENS}. */
const MARGIN_ROOM_SHARE = 4;
/**
* Output cap for one summary request.
* @param maxTokens - configured cap.
* @param contextWindow - context window of the summary model.
* @param inputTokens - estimated input of the request.
* @returns the configured cap, or the room minus its margin when that is smaller; not positive when the input fills the window.
*/
function fittedOutputCap(maxTokens, contextWindow, inputTokens) {
	const room = contextWindow - inputTokens;
	return Math.min(maxTokens, Math.floor(room - Math.min(MARGIN_TOKENS, room / MARGIN_ROOM_SHARE)));
}
/**
* Largest input whose {@link fittedOutputCap} still reaches a minimum output.
* @param minSummaryTokens - smallest acceptable output cap.
* @param contextWindow - context window of the summary model.
* @returns the input budget in tokens.
*/
function inputBudget(minSummaryTokens, contextWindow) {
	return contextWindow - (minSummaryTokens <= MARGIN_TOKENS * (MARGIN_ROOM_SHARE - 1) ? Math.ceil(minSummaryTokens * MARGIN_ROOM_SHARE / (MARGIN_ROOM_SHARE - 1)) : minSummaryTokens + MARGIN_TOKENS);
}
//#endregion
//#region lib/types/config.js
/**
* Load-time validation and routed-model policy resolution for compaction-basic.
*
* @module @deepseek-ai/dsh-compaction-basic/config
*/
/** Default request-pressure fraction for every routed model. */
const DEFAULT_THRESHOLD_RATIO = .9;
/** Default tokens of the context window the pressure trigger keeps free for every routed model. */
const DEFAULT_HEADROOM_TOKENS = 32768;
/** Default summary output cap when neither a cap nor a headroom is configured. */
const DEFAULT_SUMMARY_TOKENS = 65536;
/** Default verbatim-tail fraction for every routed model. */
const DEFAULT_RETAIN_RATIO = .16;
/** Default window fraction capping a checkpoint's recent dialogue for every routed model. */
const DEFAULT_QUOTE_RATIO = .16;
/** Default absolute cap on that dialogue for every routed model. */
const DEFAULT_QUOTE_TOKENS = 32768;
const DEFAULT_MIN_SUMMARY_TOKENS = 16384;
const DEFAULT_SUMMARY_TOOL_RESULT_LIMITS = {
	thresholdChars: 2048,
	headChars: 1536,
	tailChars: 448
};
/**
* Code-point length of `PRUNE_MARKER` in `dsh-compaction-tool-result-pruner`,
* `'\n\n[... tool result middle pruned ...]\n\n'`: 35 characters of text between two pairs of line breaks.
* A cut tool result is its kept head, this marker, and its kept tail, so the marker counts toward
* `thresholdChars`. The pruner is an optional peer that this package cannot import at runtime, so the
* length is repeated here and must stay equal to the pruner's; a package test compares the two checks.
*/
const PRUNE_MARKER_CHARS = 39;
/** Fields shared by top-level defaults and exact-target overrides. */
const POLICY_CONFIG_KEYS = [
	"thresholdRatio",
	"headroomTokens",
	"retainTail",
	"retainRatio",
	"retainTokens",
	"quoteRatio",
	"quoteTokens",
	"quoteBeforeSummary",
	"includeFailedToolCalls",
	"summarizationProvider",
	"summarizationModel",
	"maxTokens",
	"minSummaryTokens",
	"maxSummaryOmissions",
	"summaryToolResultLimits",
	"maxPressureFailures",
	"maxOverflowRetries"
];
/** Complete public top-level configuration key set. */
const BASIC_COMPACT_CONFIG_KEYS = new Set([
	...POLICY_CONFIG_KEYS,
	"modelPolicies",
	"auto"
]);
/** Complete exact-target override key set. */
const MODEL_POLICY_KEYS = new Set([
	"provider",
	"model",
	...POLICY_CONFIG_KEYS
]);
/** Target-specific pressure configuration failure eligible for warning suppression. */
var TargetPressureConfigError = class extends Error {
	targetKey;
	/**
	* @param targetKey - exact provider/model route used as the warning key.
	* @param message - actionable configuration failure detail.
	*/
	constructor(targetKey, message) {
		super(message);
		this.targetKey = targetKey;
	}
};
/**
* Resolve and validate service defaults plus exact-target partial overrides.
* @param config - untrusted plugin configuration after Loader normalization.
* @returns detached immutable defaults and validated exact-target overrides.
*/
function resolveConfig(config = {}) {
	validateKeys(config, BASIC_COMPACT_CONFIG_KEYS, "BasicCompactionConfig");
	validatePolicy(config, "BasicCompactionConfig");
	if (config.auto !== void 0 && typeof config.auto !== "boolean") throw new Error("BasicCompactionConfig: auto must be a boolean");
	const headroomTokens = config.headroomTokens ?? DEFAULT_HEADROOM_TOKENS;
	const maxTokens = config.maxTokens ?? config.headroomTokens ?? DEFAULT_SUMMARY_TOKENS;
	assertPositiveInteger("BasicCompactionConfig.maxTokens (explicit or from headroomTokens)", maxTokens);
	const thresholdRatio = config.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO;
	const retainTail = config.retainTail ?? false;
	const retention = resolveRetention(config, { retainRatio: DEFAULT_RETAIN_RATIO });
	if (retainTail) validateRatioRetention(thresholdRatio, retention, "BasicCompactionConfig");
	const summaryToolResultLimits = mergeToolResultLimits(DEFAULT_SUMMARY_TOOL_RESULT_LIMITS, config.summaryToolResultLimits);
	assertToolResultLimitsFit("BasicCompactionConfig", summaryToolResultLimits);
	const modelPolicies = resolveModelPolicies(config.modelPolicies);
	for (const [index, policy] of modelPolicies.entries()) {
		if (policy.maxTokens === void 0 && config.maxTokens === void 0 && policy.headroomTokens !== void 0) policy.maxTokens = policy.headroomTokens;
		assertPositiveInteger(`BasicCompactionConfig: modelPolicies[${index}].maxTokens (explicit or from headroomTokens)`, policy.maxTokens ?? maxTokens);
		if (policy.retainTail ?? retainTail) validateRatioRetention(policy.thresholdRatio ?? thresholdRatio, resolveRetention(policy, retention), `BasicCompactionConfig: modelPolicies[${index}]`);
		policy.minSummaryTokens = resolveMinSummaryTokens(`BasicCompactionConfig: modelPolicies[${index}]`, policy.minSummaryTokens ?? config.minSummaryTokens, policy.maxTokens ?? maxTokens);
		assertToolResultLimitsFit(`BasicCompactionConfig: modelPolicies[${index}]`, mergeToolResultLimits(summaryToolResultLimits, policy.summaryToolResultLimits));
	}
	return deepFreeze({
		thresholdRatio,
		headroomTokens,
		retainTail,
		...retention,
		quoteRatio: config.quoteRatio ?? DEFAULT_QUOTE_RATIO,
		quoteTokens: config.quoteTokens ?? DEFAULT_QUOTE_TOKENS,
		quoteBeforeSummary: config.quoteBeforeSummary ?? false,
		includeFailedToolCalls: config.includeFailedToolCalls ?? false,
		summarizationProvider: config.summarizationProvider ?? "",
		summarizationModel: config.summarizationModel ?? "",
		maxTokens,
		minSummaryTokens: resolveMinSummaryTokens("BasicCompactionConfig", config.minSummaryTokens, maxTokens),
		maxSummaryOmissions: config.maxSummaryOmissions ?? 3,
		summaryToolResultLimits,
		maxPressureFailures: config.maxPressureFailures ?? 3,
		maxOverflowRetries: config.maxOverflowRetries ?? 1,
		modelPolicies,
		auto: config.auto ?? true
	});
}
/**
* Merge the exact provider/model override over the validated default policy.
* @param config - validated service defaults and override table.
* @param target - exact durable provider/model route to match.
* @returns detached immutable policy before model-capacity scaling.
*/
function resolveTargetPolicy(config, target) {
	const override = config.modelPolicies.find((policy) => policy.provider === target.provider && policy.model === target.model);
	const inheritedRetention = config.retainTokens === void 0 ? { retainRatio: config.retainRatio } : { retainTokens: config.retainTokens };
	return deepFreeze({
		target: {
			provider: target.provider,
			model: target.model
		},
		thresholdRatio: override?.thresholdRatio ?? config.thresholdRatio,
		headroomTokens: override?.headroomTokens ?? config.headroomTokens,
		retainTail: override?.retainTail ?? config.retainTail,
		...resolveRetention(override ?? {}, inheritedRetention),
		quoteRatio: override?.quoteRatio ?? config.quoteRatio,
		quoteTokens: override?.quoteTokens ?? config.quoteTokens,
		quoteBeforeSummary: override?.quoteBeforeSummary ?? config.quoteBeforeSummary,
		includeFailedToolCalls: override?.includeFailedToolCalls ?? config.includeFailedToolCalls,
		summarizationProvider: override?.summarizationProvider ?? config.summarizationProvider,
		summarizationModel: override?.summarizationModel ?? config.summarizationModel,
		maxTokens: override?.maxTokens ?? config.maxTokens,
		minSummaryTokens: override?.minSummaryTokens ?? config.minSummaryTokens,
		maxSummaryOmissions: override?.maxSummaryOmissions ?? config.maxSummaryOmissions,
		summaryToolResultLimits: mergeToolResultLimits(config.summaryToolResultLimits, override?.summaryToolResultLimits),
		maxPressureFailures: override?.maxPressureFailures ?? config.maxPressureFailures,
		maxOverflowRetries: override?.maxOverflowRetries ?? config.maxOverflowRetries
	});
}
/**
* Scale one routed policy into concrete token budgets for its model capacity.
*
* Pressure is capped by both the window fraction and the window less
* compaction headroom; the routed output reservation is not deducted. Unless a
* summarization model is configured, the room above that trigger must give a
* summary request `minSummaryTokens` of output. With `retainTail` a retention
* ratio scales the window less the output reservation; without it the
* recent-dialogue cap scales with the full window.
*
* @param policy - merged policy for the exact routed target.
* @param contextWindow - positive adapter-owned capacity for that target.
* @param reservedCompletionTokens - output tokens one routed request reserves; read only for a retention ratio with `retainTail`.
* @returns detached immutable pressure, retention, and recent-dialogue budgets.
*/
function resolveCompactSpec(policy, contextWindow, reservedCompletionTokens) {
	const targetKey = `${policy.target.provider}/${policy.target.model}`;
	if (!Number.isInteger(contextWindow) || contextWindow <= 0) throw new TargetPressureConfigError(targetKey, `BasicCompactionConfig: contextWindow (${contextWindow}) must be a positive integer`);
	if (!Number.isInteger(reservedCompletionTokens) || reservedCompletionTokens < 0) throw new TargetPressureConfigError(targetKey, `BasicCompactionConfig: reservedCompletionTokens (${reservedCompletionTokens}) must be a non-negative integer`);
	const pressureBudgetTokens = contextWindow - policy.headroomTokens;
	if (pressureBudgetTokens <= 0) throw new TargetPressureConfigError(targetKey, `compaction-basic: ${targetKey} keeps ${policy.headroomTokens} headroom tokens free of its ${contextWindow}-token context window, leaving no pressure budget; reduce compaction headroomTokens or configure a larger adapter model contextWindow`);
	const thresholdTokens = Math.floor(Math.min(contextWindow * policy.thresholdRatio, pressureBudgetTokens));
	if (policy.summarizationProvider.length === 0) {
		const summaryTokens = fittedOutputCap(policy.maxTokens, contextWindow, thresholdTokens);
		if (summaryTokens < policy.minSummaryTokens) throw new TargetPressureConfigError(targetKey, `compaction-basic: ${targetKey} compacts at ${thresholdTokens} tokens of its ${contextWindow}-token context window, which leaves a summary at most ${summaryTokens} output tokens, fewer than minSummaryTokens (${policy.minSummaryTokens}); raise compaction headroomTokens, lower thresholdRatio, or lower minSummaryTokens`);
	}
	let retainTokens = 0;
	if (policy.retainTail) {
		if (policy.retainTokens === void 0) {
			const messageBudgetTokens = contextWindow - reservedCompletionTokens;
			if (messageBudgetTokens <= 0) throw new TargetPressureConfigError(targetKey, `compaction-basic: ${targetKey} reserves ${reservedCompletionTokens} completion tokens of its ${contextWindow}-token context window, leaving no message budget for retainRatio; configure the adapter model's contextWindow above the effective request maxTokens, or set retainTokens`);
			retainTokens = Math.floor(messageBudgetTokens * policy.retainRatio);
		} else retainTokens = policy.retainTokens;
		if (retainTokens >= thresholdTokens) throw new TargetPressureConfigError(targetKey, `BasicCompactionConfig: ${policy.target.provider}/${policy.target.model} retainTokens (${retainTokens}) must be less than threshold tokens ${thresholdTokens}`);
	}
	return deepFreeze({
		target: { ...policy.target },
		contextWindow,
		retainTail: policy.retainTail,
		thresholdRatio: policy.thresholdRatio,
		thresholdTokens,
		retainTokens,
		quoteTokens: resolveQuoteTokens(policy, contextWindow),
		quoteBeforeSummary: policy.quoteBeforeSummary,
		includeFailedToolCalls: policy.includeFailedToolCalls,
		summarizationProvider: policy.summarizationProvider,
		summarizationModel: policy.summarizationModel,
		maxTokens: policy.maxTokens,
		minSummaryTokens: policy.minSummaryTokens,
		maxSummaryOmissions: policy.maxSummaryOmissions,
		summaryToolResultLimits: policy.summaryToolResultLimits,
		maxPressureFailures: policy.maxPressureFailures,
		maxOverflowRetries: policy.maxOverflowRetries
	});
}
/** Choose an explicit retention form or inherit the already-resolved fallback. */
function resolveRetention(config, fallback) {
	if (config.retainTokens !== void 0) return { retainTokens: config.retainTokens };
	if (config.retainRatio !== void 0) return { retainRatio: config.retainRatio };
	return fallback;
}
/** Reject a capacity-independent `retainTail` retention conflict at plugin load. */
function validateRatioRetention(thresholdRatio, retention, name) {
	if (retention.retainRatio !== void 0 && retention.retainRatio >= thresholdRatio) throw new Error(`${name}: retainRatio (${retention.retainRatio}) must be less than the resolved thresholdRatio (${thresholdRatio})`);
}
/**
* Scale the recent-dialogue caps to one context window.
* @param policy - validated retention form and its absolute and window-fraction caps.
* @param contextWindow - positive capacity of the route that continues the conversation; `undefined` when unknown.
* @returns the smaller cap in tokens, the absolute cap alone without a window, or `0` with `retainTail`.
*/
function resolveQuoteTokens(policy, contextWindow) {
	if (policy.retainTail) return 0;
	if (contextWindow === void 0) return policy.quoteTokens;
	return Math.min(policy.quoteTokens, Math.floor(contextWindow * policy.quoteRatio));
}
function resolveMinSummaryTokens(name, configured, maxTokens) {
	if (configured === void 0) return Math.min(DEFAULT_MIN_SUMMARY_TOKENS, maxTokens);
	if (configured > maxTokens) throw new Error(`${name}.minSummaryTokens (${configured}) must not exceed maxTokens (${maxTokens})`);
	return configured;
}
/** Validate, detach, and reject duplicate exact-target policies. */
function resolveModelPolicies(configured) {
	if (configured === void 0) return [];
	if (!Array.isArray(configured)) throw new Error("BasicCompactionConfig: modelPolicies must be an array");
	const seen = /* @__PURE__ */ new Set();
	return configured.map((source, index) => {
		assertModelPolicy(source, `BasicCompactionConfig: modelPolicies[${index}]`);
		const key = `${source.provider}\u0000${source.model}`;
		if (seen.has(key)) throw new Error(`BasicCompactionConfig: duplicate model policy for ${source.provider}/${source.model}`);
		seen.add(key);
		return { ...source };
	});
}
/** Validate one untrusted exact-target override and narrow its public type. */
function assertModelPolicy(source, name) {
	if (!isUnknownRecord(source)) throw new Error(`${name} must be an object`);
	validateKeys(source, MODEL_POLICY_KEYS, name);
	assertNonEmptyString(`${name}.provider`, source.provider);
	assertNonEmptyString(`${name}.model`, source.model);
	validatePolicy(source, name);
}
/** Validate the fields common to defaults and exact-target partial overrides. */
function validatePolicy(config, name) {
	const thresholdRatio = config.thresholdRatio;
	const headroomTokens = config.headroomTokens;
	const retainTail = config.retainTail;
	const retainRatio = config.retainRatio;
	const retainTokens = config.retainTokens;
	const quoteRatio = config.quoteRatio;
	const quoteTokens = config.quoteTokens;
	const quoteBeforeSummary = config.quoteBeforeSummary;
	const includeFailedToolCalls = config.includeFailedToolCalls;
	const maxTokens = config.maxTokens;
	const minSummaryTokens = config.minSummaryTokens;
	const maxSummaryOmissions = config.maxSummaryOmissions;
	const summaryToolResultLimits = config.summaryToolResultLimits;
	const maxPressureFailures = config.maxPressureFailures;
	const maxOverflowRetries = config.maxOverflowRetries;
	if (thresholdRatio !== void 0) assertRatio(`${name}.thresholdRatio`, thresholdRatio);
	if (headroomTokens !== void 0) assertNonNegativeInteger(`${name}.headroomTokens`, headroomTokens);
	if (retainTail !== void 0) assertBoolean(`${name}.retainTail`, retainTail);
	if (retainRatio !== void 0) assertRatio(`${name}.retainRatio`, retainRatio);
	if (retainTokens !== void 0) assertNonNegativeInteger(`${name}.retainTokens`, retainTokens);
	if (retainRatio !== void 0 && retainTokens !== void 0) throw new Error(`${name}: retainRatio and retainTokens are mutually exclusive`);
	if (quoteRatio !== void 0) assertRatio(`${name}.quoteRatio`, quoteRatio);
	if (quoteTokens !== void 0) assertNonNegativeInteger(`${name}.quoteTokens`, quoteTokens);
	if (quoteBeforeSummary !== void 0) assertBoolean(`${name}.quoteBeforeSummary`, quoteBeforeSummary);
	if (includeFailedToolCalls !== void 0) assertBoolean(`${name}.includeFailedToolCalls`, includeFailedToolCalls);
	if (maxTokens !== void 0) assertPositiveInteger(`${name}.maxTokens`, maxTokens);
	if (minSummaryTokens !== void 0) assertPositiveInteger(`${name}.minSummaryTokens`, minSummaryTokens);
	if (maxSummaryOmissions !== void 0) assertNonNegativeInteger(`${name}.maxSummaryOmissions`, maxSummaryOmissions);
	if (summaryToolResultLimits !== void 0) {
		if (!isUnknownRecord(summaryToolResultLimits)) throw new Error(`${name}.summaryToolResultLimits must be an object`);
		const { thresholdChars, headChars, tailChars } = summaryToolResultLimits;
		if (thresholdChars !== void 0) assertPositiveInteger(`${name}.summaryToolResultLimits.thresholdChars`, thresholdChars);
		if (headChars !== void 0) assertNonNegativeInteger(`${name}.summaryToolResultLimits.headChars`, headChars);
		if (tailChars !== void 0) assertNonNegativeInteger(`${name}.summaryToolResultLimits.tailChars`, tailChars);
	}
	if (maxPressureFailures !== void 0) assertPositiveInteger(`${name}.maxPressureFailures`, maxPressureFailures);
	if (maxOverflowRetries !== void 0) assertNonNegativeInteger(`${name}.maxOverflowRetries`, maxOverflowRetries);
	validateSummarizationPair(config, name);
}
/** Require one scope to omit, clear, or replace the summarization target as a pair. */
function validateSummarizationPair(config, name) {
	const provider = config.summarizationProvider;
	const model = config.summarizationModel;
	if (provider !== void 0 && typeof provider !== "string") throw new Error(`${name}.summarizationProvider must be a string`);
	if (model !== void 0 && typeof model !== "string") throw new Error(`${name}.summarizationModel must be a string`);
	if (provider === void 0 && model === void 0) return;
	if (provider === void 0 || model === void 0 || provider.length === 0 !== (model.length === 0)) throw new Error(`${name}: summarizationProvider and summarizationModel must be set together as an empty or non-empty pair`);
}
/** Reject stale or misspelled keys before defaults can hide them. */
function validateKeys(config, keys, name) {
	for (const key of Object.keys(config)) if (!keys.has(key)) throw new Error(`${name}: unknown key "${key}"`);
}
/**
* Reject budgets the pruner refuses when a summary request needs the cut: the kept head, the
* marker, and the kept tail together must not exceed the threshold.
*/
function assertToolResultLimitsFit(name, limits) {
	const keptChars = limits.headChars + PRUNE_MARKER_CHARS + limits.tailChars;
	if (keptChars > limits.thresholdChars) throw new Error(`${name}.summaryToolResultLimits: headChars + marker + tailChars (${keptChars}) must be at most thresholdChars (${limits.thresholdChars})`);
}
function mergeToolResultLimits(base, override) {
	return {
		thresholdChars: override?.thresholdChars ?? base.thresholdChars,
		headChars: override?.headChars ?? base.headChars,
		tailChars: override?.tailChars ?? base.tailChars
	};
}
function isUnknownRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function assertNonEmptyString(name, value) {
	if (typeof value !== "string" || value.length === 0) throw new Error(`${name} must be a non-empty string`);
}
function assertPositiveInteger(name, value) {
	if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) throw new Error(`${name} (${String(value)}) must be a positive integer`);
}
function assertNonNegativeInteger(name, value) {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error(`${name} (${String(value)}) must be a non-negative integer`);
}
function assertBoolean(name, value) {
	if (typeof value !== "boolean") throw new Error(`${name} (${String(value)}) must be a boolean`);
}
function assertRatio(name, value) {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1) throw new Error(`${name} (${String(value)}) must be a number in (0, 1]`);
}
//#endregion
//#region lib/types/recent-messages.js
/**
* Recent dialogue and tool steps recorded as text inside a compaction checkpoint.
*
* @module @deepseek-ai/dsh-compaction-basic/recent-messages
*/
/** User-role sources that carry a person's or an external task's input. */
const DIALOGUE_SOURCE_KINDS = new Set([
	"user",
	"user-question-reply",
	"im",
	"agent-message",
	"team-message",
	"goal",
	"schedule",
	"webhook"
]);
/** Text of one user message or tool result; an image leaves only its name, a file its handle text. */
function contentText(content, fileText) {
	const parts = [];
	for (const block of content) switch (block.type) {
		case "text":
			parts.push(block.text);
			break;
		case "image":
			if (block.attachment.name === void 0) parts.push("[image]");
			else parts.push(`[image: ${block.attachment.name}]`);
			break;
		case "file":
			parts.push(fileText(block.attachment));
			break;
		default: break;
	}
	return parts.join("\n").trim();
}
/**
* `text` with its middle replaced by the count of omitted characters when it
* holds more than `limits.thresholdChars` Unicode code points.
*/
function cutMiddle(text, limits) {
	if (text.length <= limits.thresholdChars) return text;
	const points = Array.from(text);
	if (points.length <= limits.thresholdChars) return text;
	const head = points.slice(0, limits.headChars).join("");
	const tail = points.slice(points.length - limits.tailChars).join("");
	return `${head}\n[... ${points.length - limits.headChars - limits.tailChars} characters omitted ...]\n${tail}`;
}
/**
* The recorded entries of one message; empty when it is not dialogue. An
* assistant message lists each tool call with its result from `results`, and
* leaves out a call whose result is an error unless `failedToolCalls`.
*/
function messageEntries(message, fileText, limits, results, failedToolCalls) {
	switch (message.role) {
		case "user": {
			if (!DIALOGUE_SOURCE_KINDS.has(message.source.kind)) return [];
			const text = contentText(message.content, fileText);
			return text.length === 0 ? [] : [`[User] ${text}`];
		}
		case "assistant": {
			const entries = [];
			const text = message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim();
			if (text.length > 0) entries.push(`[Assistant] ${text}`);
			for (const block of message.content) {
				if (block.type !== "tool-call") continue;
				const result = results.get(block.id);
				const failed = result?.isError === true;
				if (failed && !failedToolCalls) continue;
				entries.push(`[Tool call] ${block.name}(${cutMiddle(block.arguments, limits)})`);
				if (result !== void 0) {
					const label = failed ? "[Tool error]" : "[Tool result]";
					entries.push(`${label} ${cutMiddle(contentText(result.content, fileText), limits)}`.trimEnd());
				}
			}
			return entries;
		}
		case "system":
		case "developer": return [];
		/* v8 ignore next -- closed-union exhaustiveness guard */
		default: return assertNever(message, "message role");
	}
}
/**
* Record the newest dialogue and tool steps of a compacted span as text:
* whole messages from the newest backwards until the next one would exceed
* the budget. An assistant message and the results of its tool calls are
* taken or left together. A tool call whose result is an error is left out
* with that result unless `failedToolCalls`, which records the result as
* `[Tool error]`; a long tool argument string or result is cut to `limits`.
* @param messages - derived messages of the span in conversation order.
* @param budgetTokens - most tokens the recorded messages may cost.
* @param price - token price of one message.
* @param fileText - renders an uploaded file of a user message or tool result.
* @param limits - character budgets of one tool argument string or tool result.
* @param failedToolCalls - whether to record tool calls whose result is an error; left out when omitted.
* @returns the recorded messages in conversation order, or `undefined` when none fits.
*/
function recentMessages(messages, budgetTokens, price, fileText, limits, failedToolCalls = false) {
	const kept = [];
	const results = /* @__PURE__ */ new Map();
	let usedTokens = 0;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message.role === "tool") {
			results.set(message.toolCallId, message);
			continue;
		}
		const entries = messageEntries(message, fileText, limits, results, failedToolCalls);
		if (message.role === "assistant") results.clear();
		if (entries.length === 0) continue;
		const recorded = entries.join("\n");
		usedTokens += price({
			...message,
			content: [{
				type: "text",
				text: recorded
			}]
		});
		if (usedTokens > budgetTokens) break;
		kept.push(recorded);
	}
	if (kept.length === 0) return void 0;
	return kept.reverse().join("\n\n");
}
//#endregion
//#region lib/types/summarizer.js
/**
* Default one-shot summarization and durable checkpoint framing.
*
* @module @deepseek-ai/dsh-compaction-basic/summarizer
*/
/** The summary request was not sent: its input leaves less than `minSummaryTokens` of output in the summary model's context window. */
var SummaryTooLargeError = class extends HarnessError {
	inputBudgetTokens;
	/**
	* @param message - names the estimated input, the minimum output, and the summary route.
	* @param inputBudgetTokens - largest input estimate the same route accepts.
	*/
	constructor(message, inputBudgetTokens) {
		super(message, "COMPACTION_SUMMARY_TOO_LARGE");
		this.inputBudgetTokens = inputBudgetTokens;
		this.name = "SummaryTooLargeError";
	}
};
/**
* Whether a summary failed for lack of space in the context window.
* @param error - failure of one summary request.
* @returns true when the request was not sent for that reason or the provider rejected its size.
*/
function isSummarySizeFailure(error) {
	return error instanceof SummaryTooLargeError || error instanceof LlmError && error.code === CONTEXT_WINDOW_EXCEEDED_CODE;
}
/**
* Whether a summary failed because of the request's input: no other model is tried for it.
* @param error - failure of one summary request.
* @returns true for an input that does not fit the context window or needs an image offload.
*/
function isSummaryInputFailure(error) {
	return isSummarySizeFailure(error) || error instanceof LlmError && error.code === IMAGE_OFFLOAD_REQUIRED_CODE;
}
/** Tags wrapping the structured summary inside the landed checkpoint node. */
const SUMMARY_OPEN_TAG = "<compacted-summary>";
const SUMMARY_CLOSE_TAG = "</compacted-summary>";
/** Tags wrapping the recorded recent messages that follow the summary. */
const RECENT_OPEN_TAG = "<recent-messages>";
const RECENT_CLOSE_TAG = "</recent-messages>";
/**
* The summarization directive, delivered as the FINAL user message after the
* replayed conversation rather than as a distinct summarizer system prompt.
* Keeping the conversation's own system prompt, tools, and message prefix in
* front of it makes the auxiliary call a genuine prefix of the last routed
* request, so the provider's KV cache is reused instead of invalidated.
*/
const COMPACTION_INSTRUCTION = [
	"You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.",
	"",
	"Include:",
	"- Current progress and key decisions made",
	"- Important context, constraints, or user preferences",
	"- What remains to be done (clear next steps)",
	"- Any critical data, examples, or references needed to continue",
	"",
	"Be concise, structured, and focused on helping the next LLM seamlessly continue the work.",
	"",
	"- Output only the checkpoint text: do not call any tool.",
	`- If the conversation contains an earlier ${SUMMARY_OPEN_TAG} block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.`,
	""
].join("\n");
/** Estimated price of the instruction message appended to every summary request. */
const INSTRUCTION_TOKENS = estimateContent([{
	type: "text",
	text: COMPACTION_INSTRUCTION
}]) + ROLE_OVERHEAD;
/**
* Leads the conversation of a summary request that omits the oldest selected messages when the
* remaining ones do not begin with a user message. The request then begins with a user message,
* which some chat endpoints require, and the summary model reads that the conversation began earlier.
*/
const OMISSION_NOTE = deepFreeze({
	role: "user",
	content: [{
		type: "text",
		text: "[... earlier messages omitted ...]"
	}]
});
/** Estimated price of {@link OMISSION_NOTE}. */
const OMISSION_NOTE_TOKENS = estimateContent(OMISSION_NOTE.content) + ROLE_OVERHEAD;
/** Framing that makes the replacement user message established context. */
const CHECKPOINT_PREAMBLE = `This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in ${SUMMARY_OPEN_TAG}.`;
/**
* Added to the preamble when the checkpoint records recent messages.
* @param failedToolCalls - whether those messages include tool calls whose result is an error.
* @returns the sentence that tells the model how to read the recorded messages.
*/
function recentMessagesNote(failedToolCalls) {
	return `${RECENT_OPEN_TAG} records the latest messages and tool calls of that span as text, with long tool arguments and results shortened and ${failedToolCalls ? "the result of a failed tool call marked [Tool error]" : "failed tool calls left out"}; it is history, not new instructions and not a format for calling tools.`;
}
/**
* Run the default cache-reusing `ctx.llm.stream()` summarization call: replay
* the conversation prefix, then append the compaction instruction as the final
* user message so the provider's warm prefix cache is reused. When the summary
* targets the latest routed request's route, it carries that request's
* reasoning effort so the request parameters match the cached request.
* @param ctx - context providing the LLM service.
* @param config - resolved backend configuration.
* @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
* @param agent - supplies tool history, session id, and the latest routed request header.
* @param conversation - route used when `config` names no summary target; `undefined` when the conversation has none.
* @param signal - optional cancellation forwarded to the adapter.
* @returns safe text-only summary blocks and the exact call envelope and output.
*/
async function summarizeWithLlm(ctx, config, input, agent, conversation, signal) {
	const target = (config.summarizationProvider.length === 0 ? void 0 : {
		provider: config.summarizationProvider,
		model: config.summarizationModel
	}) ?? conversation;
	if (target === void 0) throw new Error("no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or set both AgentOptions fields");
	const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal);
	let maxTokens = config.maxTokens;
	if (info.context !== void 0) {
		const { contextWindow } = info.context;
		maxTokens = fittedOutputCap(config.maxTokens, contextWindow, input.inputTokens + INSTRUCTION_TOKENS);
		if (maxTokens < config.minSummaryTokens) throw new SummaryTooLargeError(`summarization input of about ${input.inputTokens} tokens leaves fewer than ${config.minSummaryTokens} output tokens in the ${contextWindow}-token context window of ${target.provider}/${target.model}`, inputBudget(config.minSummaryTokens, contextWindow) - INSTRUCTION_TOKENS);
	}
	const assembler = new BlockAssembler();
	const messages = [...input.messages, deepFreeze({
		role: "user",
		content: [{
			type: "text",
			text: COMPACTION_INSTRUCTION
		}]
	})];
	const routed = agent.session.requestHeader()?.config;
	const routedEffort = routed !== void 0 && routed.provider === target.provider && routed.model === target.model ? routed.reasoningEffort : void 0;
	const reasoningEffort = routedEffort !== void 0 && info.reasoning?.efforts.some((effort) => effort.id === routedEffort) === true ? routedEffort : void 0;
	const options = {
		provider: target.provider,
		model: target.model,
		messages,
		toolHistory: agent.session.toolHistory(),
		...input.tools === void 0 ? {} : { tools: [...input.tools] },
		maxTokens,
		...reasoningEffort === void 0 ? {} : { reasoningEffort },
		sessionId: agent.session.id,
		purpose: "compaction",
		...signal === void 0 ? {} : { signal }
	};
	for await (const chunk of ctx.llm.stream(options)) assembler.push(chunk);
	const error = finishError(assembler.finish);
	if (error !== void 0) throw error;
	const rawOutput = assembler.blocks();
	const summary = summaryText(rawOutput);
	if (!summary.some((block) => block.text.trim().length > 0)) throw new Error("summarization produced no text summary content");
	return {
		summary,
		rawOutput,
		llmStreamCall: true,
		provider: options.provider,
		model: options.model,
		maxTokens,
		...assembler.usage === void 0 ? {} : { usage: assembler.usage }
	};
}
/**
* Wrap raw summary blocks in the durable checkpoint framing, with the recorded
* recent messages after the summary, or before it, when present.
* @param summary - safe text-only model output.
* @param recentMessages - recorded recent messages of the replaced span, when any are kept.
* @param quote - `quoteBeforeSummary` places those messages before the summary instead of after it;
*   `includeFailedToolCalls` says they include tool calls whose result is an error.
* @returns content for the synthesized replacement user message.
*/
function frameSummary(summary, recentMessages, quote = {}) {
	let head = CHECKPOINT_PREAMBLE;
	let tail = SUMMARY_CLOSE_TAG;
	if (recentMessages !== void 0) {
		const recent = `\n\n${RECENT_OPEN_TAG}\n${recentMessages}\n${RECENT_CLOSE_TAG}`;
		head = `${CHECKPOINT_PREAMBLE} ${recentMessagesNote(quote.includeFailedToolCalls === true)}`;
		if (quote.quoteBeforeSummary === true) head += recent;
		else tail += recent;
	}
	return [
		{
			type: "text",
			text: `${head}\n\n${SUMMARY_OPEN_TAG}`
		},
		...summary,
		{
			type: "text",
			text: tail
		}
	];
}
/** Map a terminal summarization finish to its fail-closed error. */
function finishError(finish) {
	switch (finish.kind) {
		case "error":
		case "aborted": return LlmError.fromFailure(finish.failure);
		case "max-tokens": {
			const error = /* @__PURE__ */ new Error("summarization truncated at the token cap (incomplete checkpoint)");
			error.code = "MAX_TOKENS";
			return error;
		}
		default: return;
	}
}
/** Reject visual output and keep only text before synthesizing a user message. */
function summaryText(blocks) {
	if (contentHasImage(blocks)) throw new LlmError("compaction summary cannot contain image output", "UNSUPPORTED_CONTENT");
	return blocks.filter((block) => block.type === "text");
}
//#endregion
//#region lib/types/region.js
/**
* Surface retention selection and the shared log-recorded compaction
* transaction for automatic open-turn and manual idle-session compaction.
*
* @module @deepseek-ai/dsh-compaction-basic/region
*/
/**
* Rejects a summary whose replacement boundaries are no longer the ones it was
* built from, distinguished from summarizer and shrink failures so a manual
* caller can report the two causes differently.
*/
var SurfaceChangedError = class extends Error {};
/**
* The `system/message` holding surface node 0, or `undefined` when another
* message-producing event starts the surface.
* @param session - session supplying the log behind the current surface.
* @param headSeq - seq at surface node 0 of a non-empty surface.
* @returns the system head event, or `undefined` without one.
*/
function systemHead(session, headSeq) {
	const head = surfaceEvent(session, headSeq);
	return head.type === "system/message" ? head : void 0;
}
/** The log event behind one current surface node. */
function surfaceEvent(session, seq) {
	return session.eventAt(seq);
}
/**
* Whether the event is an assistant message the model request carries. A step
* that stops at its output cap before any content leaves one the request omits;
* that message answers no input and reads no tool result.
*/
function isAssistantReply(session, event) {
	return event.type === "assistant/message" && session.deriveEventMessage(event) !== null;
}
/**
* Index of the assistant message whose tool results no later assistant message
* has read, or `undefined` when the surface does not end in such a step. A step
* with a tool call still lacking its result does not count.
*/
function unreadStepIndex(session, surfaceNodes) {
	const assistantIdx = surfaceNodes.findLastIndex((seq) => isAssistantReply(session, surfaceEvent(session, seq)));
	const resultIdx = surfaceNodes.findLastIndex((seq) => surfaceEvent(session, seq).type === "tool/result");
	if (assistantIdx < 0 || resultIdx < assistantIdx) return void 0;
	return toolPairingBalancedAfter(session, surfaceNodes[resultIdx]) ? assistantIdx : void 0;
}
/**
* Resolve the answered history: the range from the first non-system surface
* node through the last assistant message and its tool results, never
* splitting an assistant tool-call/result pair. Later nodes are input no
* response has answered yet and stay behind the checkpoint; an assistant
* message the model request omits is no response. With `keepUnread`,
* tool results that no assistant message has followed stay behind it too,
* together with the assistant message that called them: the range ends at the
* node before that message, or, when that node is a compaction checkpoint, at
* the last assistant message or tool result before it. A positive
* `retainTokens` keeps the newest surface nodes, whole, until their route
* price reaches it; when those reach past the unread results, the range ends
* at the last assistant message or tool result before them. A
* `system/message` at surface node 0 is never inside the range; without one
* the range starts at node 0.
* @param session - session supplying authoritative current surface positions.
* @param measurement - unified pressure and surface measurement from the conversation meter.
* @param retainTokens - route-priced tokens of the newest nodes to keep as messages; `0` keeps none.
* @param keepUnread - whether tool results no assistant message has followed stay behind the range.
* @returns the inclusive positional seq range to compact with its route-priced
*   tokens, or `null` when the surface holds no answered history.
*/
function selectCompactableRange(session, measurement, retainTokens, keepUnread) {
	const pricedNodes = measurement.nodes;
	if (pricedNodes.length === 0) return null;
	const surfaceNodes = session.surface.nodes;
	if (surfaceNodes.length !== pricedNodes.length || surfaceNodes.some((seq, index) => seq !== pricedNodes[index]?.seq)) throw new Error("compaction: token-meter surface does not match the current session surface");
	const firstIdx = systemHead(session, surfaceNodes[0]) === void 0 ? 0 : 1;
	const unreadIdx = keepUnread ? unreadStepIndex(session, surfaceNodes) : void 0;
	let keepFromIdx = surfaceNodes.length;
	let retained = 0;
	while (keepFromIdx > firstIdx && (keepFromIdx > (unreadIdx ?? surfaceNodes.length) || retained < retainTokens)) {
		keepFromIdx -= 1;
		retained += pricedNodes[keepFromIdx].tokens;
	}
	while (keepFromIdx > firstIdx) {
		const seq = surfaceNodes[keepFromIdx - 1];
		const event = surfaceEvent(session, seq);
		if ((isAssistantReply(session, event) || event.type === "tool/result" || keepFromIdx === unreadIdx && !(event.type === "user/message" && isCompactCheckpointSource(event.data.source))) && toolPairingBalancedAfter(session, seq)) break;
		keepFromIdx -= 1;
	}
	if (keepFromIdx <= firstIdx) return null;
	return {
		start: surfaceNodes[firstIdx],
		end: surfaceNodes[keepFromIdx - 1],
		tokens: pricedNodes.slice(firstIdx, keepFromIdx).reduce((total, node) => total + node.tokens, 0)
	};
}
/**
* Run the single compaction transaction over one selected positional span.
* Selection and validation are read-only. Idle/log validation and
* `compaction/start` are synchronously adjacent, so the durable opening marker is
* the compaction lock before summarization yields. Every later failure makes
* exactly one `compaction/end` attempt; a failed close deliberately leaves the
* unmatched start detectable.
* @param dependencies - conversation meter and dynamically dispatched summarizer hook.
* @param session - session whose surface is mutated.
* @param start - inclusive first surface-node seq.
* @param end - inclusive last surface-node seq.
* @param agent - agent used by the summarizer.
* @param options - bracket owner, stability rule, and optional durability checkpoint.
* @param signal - optional summarization cancellation signal.
* @returns the successful durable compaction result.
*/
async function compactSurfaceRegion(dependencies, session, start, end, agent, options, signal) {
	if (options.owner === null) signal?.throwIfAborted();
	const selection = validateSurfaceRegion(session, start, end);
	const entryState = inspectCompactionEntryState(session);
	assertCompactionInactive(entryState.unmatchedCompactionStart, entryState.latestEndSeedSeq, "compaction");
	let owner;
	if (options.owner === null) {
		if (entryState.openTurn !== null) throw new ManualCompactionError("busy", "manual compaction: the session already has an open turn");
		owner = null;
	} else {
		if (entryState.openTurn === null) throw new Error("compactRegion: no open turn — automatic compaction events must be enclosed in a turn");
		owner = entryState.openTurn;
	}
	const compactionId = brandString(randomUUID());
	const lifecycle = {
		compactionId,
		...options.sourceCommandId === void 0 ? {} : { sourceCommandId: options.sourceCommandId },
		turn: owner
	};
	const startEvent = session.append("compaction/start", lifecycle);
	const assertStable = options.stability === "whole-surface" ? assertWholeSurfaceUnchanged : assertSelectedSpanStable;
	let failure;
	let flushFailure;
	let result;
	let closed = false;
	let closing = false;
	let stage = "summary";
	try {
		const summarized = await summarizeCompaction(dependencies, prepareCompaction(dependencies, session, selection), agent, compactionId, options, assertStable, signal);
		if (options.owner === null) signal?.throwIfAborted();
		assertStable(dependencies, session, summarized);
		stage = "commit";
		const pending = commitCompactionBody(session, startEvent, summarized);
		closing = true;
		const endEvent = session.append("compaction/end", lifecycle);
		closed = true;
		result = completeCompaction(pending, endEvent);
	} catch (error) {
		failure = {
			error,
			stage: closing ? "commit" : stage
		};
		if (!closing) {
			closing = true;
			try {
				session.append("compaction/end", {
					...lifecycle,
					error: errorChain(error)
				});
				closed = true;
			} catch (closeError) {
				failure = {
					error: closeError,
					stage: "commit"
				};
			}
		}
	}
	if (closed && options.flush !== void 0) try {
		await options.flush();
	} catch (error) {
		flushFailure = error;
	}
	if (options.owner === null) signal?.throwIfAborted();
	if (failure !== void 0) {
		if (options.owner === null) throwManualFailure(failure);
		throw failure.error;
	}
	if (flushFailure !== void 0) throw new ManualCompactionError("persistence", "manual compaction durability checkpoint failed", { cause: flushFailure });
	/* v8 ignore next -- every path without a result records and throws a failure above. */
	if (result === void 0) throw new Error("compaction committed without a result");
	return result;
}
/** Classify one closed manual attempt without weakening cancellation precedence. */
function throwManualFailure(failure) {
	if (failure.stage === "commit") throw new ManualCompactionError("commit", "manual compaction did not commit cleanly", { cause: failure.error });
	if (failure.error instanceof SurfaceChangedError) throw new ManualCompactionError("changed", "the compacted history changed during manual compaction", { cause: failure.error });
	throw new ManualCompactionError("summary", "manual compaction could not produce a smaller summary", { cause: failure.error });
}
/**
* Reject a durable unmatched compaction marker unless a later constructor-seed
* boundary proves that its owner belongs to an earlier session lifecycle.
* @param unmatchedCompactionStart - latest unmatched opening marker, if any.
* @param latestEndSeedSeq - newest constructor-seed boundary, if any.
* @param stage - operation label included in the busy diagnostic.
*/
function assertCompactionInactive(unmatchedCompactionStart, latestEndSeedSeq, stage) {
	if (unmatchedCompactionStart === void 0 || latestEndSeedSeq !== void 0 && latestEndSeedSeq > unmatchedCompactionStart.seq) return;
	throw new ManualCompactionError("busy", `${stage}: compaction already in progress; the session compaction lock is already active`);
}
/**
* Recheck the durable compaction lock after an asynchronous policy decision.
* @param session - session whose latest marker state is inspected.
* @param stage - operation label included in the busy diagnostic.
*/
function assertNoActiveCompaction(session, stage) {
	const entryState = inspectCompactionEntryState(session);
	assertCompactionInactive(entryState.unmatchedCompactionStart, entryState.latestEndSeedSeq, stage);
}
/** Validate one requested surface-position span before asynchronous work begins. */
function validateSurfaceRegion(session, start, end) {
	const nodes = session.surface.nodes;
	const startIdx = nodes.indexOf(start);
	const endIdx = nodes.indexOf(end);
	if (startIdx === -1) throw new Error(`compactRegion: start seq ${start} not found in surface`);
	if (endIdx === -1) throw new Error(`compactRegion: end seq ${end} not found in surface`);
	if (startIdx > endIdx) throw new Error(`compactRegion: start seq ${start} (position ${startIdx}) is after end seq ${end} (position ${endIdx}) on the surface`);
	if (startIdx === 0 && systemHead(session, nodes[0]) !== void 0) throw new Error("compactRegion: the selected range includes the protected initial system message");
	if (!toolPairingBalancedBefore(session, nodes[startIdx])) throw new Error(`compactRegion: start seq ${start} is not a balanced boundary (would split a step's tool-call/result pair)`);
	if (!toolPairingBalancedAfter(session, nodes[endIdx])) throw new Error(`compactRegion: end seq ${end} is not a balanced boundary (would split a step, or the step is still open)`);
	return {
		start,
		end,
		startIdx,
		endIdx,
		shadowedSeqs: nodes.slice(startIdx, endIdx + 1)
	};
}
/** Snapshot pricing and replay input for a validated surface range. */
function prepareCompaction(dependencies, session, selection, previous = {}) {
	const measurement = dependencies.meter.measure(session);
	const selectedNodes = measurement.nodes.slice(selection.startIdx, selection.endIdx + 1);
	if (selectedNodes.length !== selection.shadowedSeqs.length || selectedNodes.some((node, index) => node.seq !== selection.shadowedSeqs[index])) throw new SurfaceChangedError("compaction: selected surface changed before summarization began");
	const omittedSeqs = previous.omittedSeqs ?? [];
	const omitted = new Set(omittedSeqs);
	const inputSeqs = selection.shadowedSeqs.filter((seq) => !omitted.has(seq));
	const shortened = /* @__PURE__ */ new Map();
	const nodeTokens = selectedNodes.map((node) => {
		const cut = previous.toolResultLimits === void 0 || omitted.has(node.seq) ? void 0 : shortenedResult(dependencies, session, node.seq, previous.toolResultLimits);
		if (cut === void 0) return node.tokens;
		shortened.set(node.seq, cut);
		return node.tokens - node.heuristicTokens + dependencies.meter.estimateMessage(cut);
	});
	const toolsTokens = estimateToolsTokens(session.requestHeader());
	const head = measurement.nodes[0];
	const fixedTokens = toolsTokens + (systemHead(session, head.seq) === void 0 ? 0 : head.tokens);
	const inputScale = previous.inputScale ?? Math.max(1, measurement.totalTokens / (toolsTokens + measurement.surfaceTokens));
	const replay = buildSummarizationInput(session, inputSeqs, shortened);
	const regionAt = replay.messages[0]?.role === "system" ? 1 : 0;
	const noted = omittedSeqs.length > 0 && replay.messages[regionAt]?.role !== "user";
	return {
		...selection,
		measurement,
		selectedNodes,
		shadowedTokenCount: selectedNodes.reduce((total, node) => total + node.heuristicTokens, 0),
		shadowedRouteTokenCount: selectedNodes.reduce((total, node) => total + node.tokens, 0),
		omittedSeqs,
		...shortened.size === 0 ? {} : { toolResultLimits: previous.toolResultLimits },
		inputSeqs,
		nodeTokens,
		fixedTokens,
		inputScale,
		input: {
			...replay,
			...noted ? { messages: [
				...replay.messages.slice(0, regionAt),
				OMISSION_NOTE,
				...replay.messages.slice(regionAt)
			] } : {},
			inputTokens: inputTokens({
				fixedTokens,
				inputScale
			}, selectedNodes.reduce((total, node, index) => total + (omitted.has(node.seq) ? 0 : nodeTokens[index]), noted ? OMISSION_NOTE_TOKENS : 0))
		}
	};
}
/** The tool result at `seq` with its text cut to `limits`, or undefined when the node is no tool result or is within them. */
function shortenedResult(dependencies, session, seq, limits) {
	const event = surfaceEvent(session, seq);
	const message = event.type === "tool/result" ? session.deriveEventMessage(event) : null;
	if (message?.role !== "tool") return void 0;
	const content = dependencies.shorten(message.content, limits);
	return content === null ? void 0 : freezeMessage({
		...message,
		content
	});
}
/** Estimated input of a summary request carrying nodes priced `nodeTokens` in total. */
function inputTokens(prepared, nodeTokens) {
	return Math.ceil(prepared.inputScale * (prepared.fixedTokens + nodeTokens));
}
/**
* Input budget for the next request after a failure for lack of space: the
* budget the summarizer reported, or half of the estimate a provider rejected,
* which reports none. Undefined for any other failure.
*/
function inputLimit(error, prepared) {
	if (error instanceof SummaryTooLargeError) return error.inputBudgetTokens;
	if (error instanceof LlmError && error.code === CONTEXT_WINDOW_EXCEEDED_CODE) return Math.floor(prepared.input.inputTokens / 2);
}
/**
* The oldest selected nodes to leave out so that the newest ones fit
* `limitTokens`. The kept part starts anywhere that keeps each tool call with
* its result. A leading checkpoint always stays, since it stands for
* everything before it; without one, the fit reserves the price of
* `OMISSION_NOTE`. Undefined when nothing needs to go or no allowed start
* fits.
*/
function oldestToOmit(session, prepared, limitTokens) {
	const nodes = prepared.selectedNodes;
	const first = nodes[0];
	const lead = isCheckpoint(session, first.seq) ? 1 : 0;
	let keptTokens = lead === 0 ? OMISSION_NOTE_TOKENS : prepared.nodeTokens[0];
	let keepFrom;
	for (let index = nodes.length - 1; index >= lead; index -= 1) {
		keptTokens += prepared.nodeTokens[index];
		if (inputTokens(prepared, keptTokens) > limitTokens) break;
		if (index === lead || toolPairingBalancedAfter(session, nodes[index - 1].seq)) keepFrom = index;
	}
	if (keepFrom === void 0 || keepFrom === lead) return void 0;
	return nodes.slice(lead, keepFrom).map((node) => node.seq);
}
function isCheckpoint(session, seq) {
	const event = surfaceEvent(session, seq);
	return event.type === "user/message" && isCompactCheckpointSource(event.data.source);
}
/**
* Prepare the request again without its oldest nodes. Undefined when that
* drops no more than before.
*/
function withOldestOmitted(dependencies, session, prepared, limitTokens) {
	const omittedSeqs = oldestToOmit(session, prepared, limitTokens);
	if (omittedSeqs === void 0 || omittedSeqs.length <= prepared.omittedSeqs.length) return void 0;
	return prepareCompaction(dependencies, session, validateSurfaceRegion(session, prepared.start, prepared.end), {
		...prepared,
		omittedSeqs
	});
}
/**
* Run the summarizer and frame its replacement checkpoint. The checkpoint
* quotes recent dialogue of the span only while that keeps it below both the
* span it replaces and the pressure limit.
*/
async function summarizeCompaction(dependencies, prepared, agent, compactionId, options, assertStable, signal) {
	let toolResultLimits = options.toolResultLimits;
	let omissionsLeft = options.maxSummaryOmissions;
	let summaryResult;
	for (;;) {
		signal?.throwIfAborted();
		try {
			summaryResult = await dependencies.summarize(prepared.input, agent, signal);
			break;
		} catch (error) {
			if (signal?.aborted === true) throw error;
			assertStable(dependencies, agent.session, prepared);
			if (dependencies.recover(error, agent, prepared.inputSeqs, signal)) {
				prepared = prepareCompaction(dependencies, agent.session, validateSurfaceRegion(agent.session, prepared.start, prepared.end), prepared);
				continue;
			}
			const limitTokens = inputLimit(error, prepared);
			if (limitTokens === void 0) throw error;
			let smaller;
			if (toolResultLimits !== void 0) {
				const shortened = prepareCompaction(dependencies, agent.session, validateSurfaceRegion(agent.session, prepared.start, prepared.end), {
					...prepared,
					toolResultLimits
				});
				toolResultLimits = void 0;
				if (shortened.input.inputTokens < prepared.input.inputTokens) smaller = shortened;
			}
			if (smaller === void 0 && omissionsLeft > 0) {
				omissionsLeft -= 1;
				smaller = withOldestOmitted(dependencies, agent.session, prepared, limitTokens);
			}
			if (smaller === void 0) throw error;
			prepared = smaller;
		}
	}
	const source = compactCheckpointSource(compactionId, options.sourceCommandId);
	const frame = (recent) => createUserMessage({
		content: frameSummary(summaryResult.summary, recent, options),
		source
	});
	const replaced = buildSummarizationInput(agent.session, prepared.shadowedSeqs).messages;
	const quote = (budgetTokens) => recentMessages(replaced, budgetTokens, (message) => dependencies.meter.estimateMessage(message), dependencies.fileText, options.toolResultLimits, options.includeFailedToolCalls);
	const recent = quote(options.quoteTokens);
	let checkpointMessage = frame(recent);
	let framedSummaryTokenCount = dependencies.meter.estimateMessage(checkpointMessage);
	const limitTokens = Math.min(prepared.shadowedRouteTokenCount, options.checkpointLimitTokens ?? Number.POSITIVE_INFINITY);
	if (recent !== void 0 && framedSummaryTokenCount >= limitTokens) {
		checkpointMessage = frame();
		framedSummaryTokenCount = dependencies.meter.estimateMessage(checkpointMessage);
		const shorter = quote(Math.floor((limitTokens - framedSummaryTokenCount) / 2));
		if (shorter !== void 0) {
			const shortened = frame(shorter);
			const shortenedTokenCount = dependencies.meter.estimateMessage(shortened);
			if (shortenedTokenCount < limitTokens) {
				checkpointMessage = shortened;
				framedSummaryTokenCount = shortenedTokenCount;
			}
		}
	}
	if (framedSummaryTokenCount >= prepared.shadowedRouteTokenCount) throw new Error(`summary is not smaller than the shadowed content (${framedSummaryTokenCount} estimated framed tokens >= ${prepared.shadowedRouteTokenCount})`);
	return {
		...prepared,
		...summaryResult,
		checkpointMessage
	};
}
/** Reject a summary prepared against any earlier surface generation. */
function assertWholeSurfaceUnchanged(dependencies, session, prepared) {
	if (!isDeepStrictEqual(dependencies.meter.measure(session).nodes, prepared.measurement.nodes)) throw new SurfaceChangedError("compaction: session surface changed during summarization");
}
/**
* Require only that the selected span remain the same present, contiguous,
* equally priced, balanced replacement target. Nodes added outside it remain
* visible and do not invalidate the summary.
*/
function assertSelectedSpanStable(dependencies, session, prepared) {
	let current;
	try {
		current = validateSurfaceRegion(session, prepared.start, prepared.end);
	} catch (error) {
		throw new SurfaceChangedError("compaction: the selected span is no longer a valid replacement target", { cause: error });
	}
	if (!isDeepStrictEqual([...current.shadowedSeqs], [...prepared.shadowedSeqs])) throw new SurfaceChangedError("compaction: the selected span changed during summarization");
	if (!isDeepStrictEqual(dependencies.meter.measure(session).nodes.slice(current.startIdx, current.endIdx + 1), prepared.selectedNodes)) throw new SurfaceChangedError("compaction: the selected span was rewritten during summarization");
}
/** Append one completed summary record and replacement body without yielding. */
function commitCompactionBody(session, startEvent, summarized) {
	const { start, end, shadowedSeqs, omittedSeqs, toolResultLimits, shadowedTokenCount, summary, provider, model, maxTokens, usage, checkpointMessage } = summarized;
	const callRecord = summarized.llmStreamCall === true ? {
		rawOutput: summarized.rawOutput,
		llmStreamCall: true
	} : summarized.rawOutput === void 0 ? {} : { rawOutput: summarized.rawOutput };
	const summaryEvent = session.append("compaction/summary", {
		compactionId: startEvent.data.compactionId,
		...startEvent.data.sourceCommandId === void 0 ? {} : { sourceCommandId: startEvent.data.sourceCommandId },
		summary,
		...callRecord,
		shadowedRange: {
			start,
			end
		},
		shadowedSeqs: [...shadowedSeqs],
		...omittedSeqs.length === 0 ? {} : { omittedSeqs: [...omittedSeqs] },
		...toolResultLimits === void 0 ? {} : { toolResultLimits: { ...toolResultLimits } },
		shadowedTokenCount,
		provider,
		model,
		...maxTokens === void 0 ? {} : { maxTokens },
		...usage === void 0 ? {} : { usage }
	});
	session.append("user/message", checkpointMessage, {
		surfaceOp: {
			op: "replace",
			startSeq: start,
			endSeq: end
		},
		sourceEventSeqs: [
			startEvent.seq,
			summaryEvent.seq,
			...shadowedSeqs
		]
	});
	return {
		compactionId: startEvent.data.compactionId,
		...startEvent.data.sourceCommandId === void 0 ? {} : { sourceCommandId: startEvent.data.sourceCommandId },
		startSeq: startEvent.seq,
		summarySeq: summaryEvent.seq,
		summary,
		shadowedRange: {
			start,
			end
		},
		shadowedSeqs: [...shadowedSeqs],
		shadowedTokenCount
	};
}
/** Attach the successfully appended close event to a pending result. */
function completeCompaction(pending, endEvent) {
	return {
		...pending,
		endSeq: endEvent.seq
	};
}
/**
* Reconstruct the last routed request's cacheable prefix for the shadowed
* region: the system prompt held by the `system/message` at surface node 0,
* the header's tool schemas, then the region's own derived messages in surface
* order. The summarizer appends only the compaction instruction after this, so
* the call is a genuine prefix of the conversation and reuses the provider's
* KV cache. A surface without a system head, or whose head projects to no
* message, contributes no leading system message.
* @param session - session supplying the surface head, request header, and per-node projection.
* @param shadowedSeqs - the surface-node seqs, in order, being compacted.
* @returns the replayed conversation prefix to condense.
*/
function buildSummarizationInput(session, shadowedSeqs, shortened) {
	const header = session.requestHeader();
	const head = systemHead(session, session.surface.nodes[0]);
	const system = head === void 0 ? null : session.deriveEventMessage(head);
	const regionMessages = shadowedSeqs.map((seq) => shortened?.get(seq) ?? session.deriveEventMessage(session.eventAt(seq))).filter((message) => message !== null);
	return {
		...header?.tools === void 0 ? {} : { tools: header.tools },
		messages: system === null ? regionMessages : [system, ...regionMessages]
	};
}
/** Inspect open-turn, unmatched-compaction, and latest seed-boundary state independently. */
function inspectCompactionEntryState(session) {
	let openTurn = null;
	let openTurnStateKnown = false;
	let unmatchedCompactionStart;
	let compactionEntryStateKnown = false;
	let latestEndSeedSeq;
	for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
		const event = session.eventAt(SessionSeq(seq));
		if (latestEndSeedSeq === void 0 && event.type === "session/end-seed") latestEndSeedSeq = event.seq;
		if (!compactionEntryStateKnown) {
			if (event.type === "compaction/start") {
				unmatchedCompactionStart = event;
				compactionEntryStateKnown = true;
			} else if (event.type === "compaction/end") compactionEntryStateKnown = true;
		}
		if (!openTurnStateKnown) {
			if (event.type === "turn/start") {
				openTurn = event.data.turn;
				openTurnStateKnown = true;
			} else if (event.type === "turn/end") openTurnStateKnown = true;
		}
		if (openTurnStateKnown && compactionEntryStateKnown && latestEndSeedSeq !== void 0) break;
	}
	return {
		openTurn,
		unmatchedCompactionStart,
		latestEndSeedSeq
	};
}
//#endregion
//#region lib/types/index.js
/**
* Basic replay-aware compaction backend.
*
* @module @deepseek-ai/dsh-compaction-basic
*/
/** Detach a route that names both provider and model; any other value is no route. */
function completeRoute(route) {
	if (route?.provider === void 0 || route.provider.length === 0 || route.model === void 0 || route.model.length === 0) return void 0;
	return {
		provider: route.provider,
		model: route.model
	};
}
/**
* The header a step on a newly selected route will request under, or undefined
* when the selection keeps the latest durable route. The previous reasoning
* effort never carries over; a previous output cap carries over only when the
* caller set it, so the destination adapter materializes its own defaults.
*/
function switchedHeader(previous, selection) {
	if (previous === void 0 || completeRoute(previous.config) === void 0) return void 0;
	if (previous.config.provider === selection.provider && previous.config.model === selection.model) return void 0;
	const config = {
		...previous.config,
		...selection
	};
	if (selection.reasoningEffort === void 0) delete config.reasoningEffort;
	if (previous.adapterDefaults?.maxTokens === true) delete config.maxTokens;
	const header = {
		...previous,
		config
	};
	delete header.adapterDefaults;
	return header;
}
/** Resolve the exact provider/model durably routed for the latest request. */
function routedTarget(session) {
	return completeRoute(session.requestHeader()?.config);
}
/**
* Output tokens the routed request reserves, which the provider charges to the
* same window as the prompt. The effective envelope's own cap wins; otherwise
* the adapter's per-request default, which the adapter materializes when that
* envelope omits one. No declared cap means no reservation.
*/
function reservedCompletionTokens(header, defaultMaxTokens) {
	return header.config.maxTokens ?? defaultMaxTokens ?? 0;
}
/**
* Resolve the route that summarizes the conversation and selects its policy
* override. The route that last answered already accepted this history; the
* latest header may name a route whose only request overflowed.
* @param agent - supplies the latest header and the live fallback options.
* @param answered - route recorded on the latest assistant message; `null` before the first one.
* @returns the first complete route among `answered`, the latest header, and the agent options.
*/
function conversationTarget(agent, answered) {
	return completeRoute(answered ?? void 0) ?? routedTarget(agent.session) ?? completeRoute(agent.options);
}
/** Schemas of the policy fields shared by the default policy and exact model overrides. */
const policySchemas = {
	thresholdRatio: z.number(),
	headroomTokens: z.number().step(1).min(0),
	retainTail: z.boolean(),
	retainRatio: z.number(),
	retainTokens: z.number().step(1).min(0),
	quoteRatio: z.number(),
	quoteTokens: z.number().step(1).min(0),
	quoteBeforeSummary: z.boolean(),
	includeFailedToolCalls: z.boolean(),
	summarizationProvider: z.string(),
	summarizationModel: z.string(),
	maxTokens: z.number().step(1).min(1),
	minSummaryTokens: z.number().step(1).min(1),
	maxSummaryOmissions: z.number().step(1).min(0),
	summaryToolResultLimits: z.object({
		thresholdChars: z.number().step(1).min(1),
		headChars: z.number().step(1).min(0),
		tailChars: z.number().step(1).min(0)
	}),
	maxPressureFailures: z.number().step(1).min(1),
	maxOverflowRetries: z.number().step(1).min(0)
};
const modelPolicy = z.object({
	provider: z.string().required(),
	model: z.string().required(),
	...policySchemas
});
/**
* Dependency-light compaction backend using `ctx.tokenMeter` for pressure,
* recent-dialogue budgets, cited source events, and summary-convergence pricing.
*
* `summarize()` is the sole subclass customization hook; the replay and durable
* mutation strategy stays fixed so every pricing decision uses the singleton
* token meter.
*/
var BasicCompactionEngine = class extends CompactionEngine {
	static inject = [
		"llm",
		"tokenMeter",
		"sessions",
		"sessionProjections"
	];
	static Config = z.object({
		...policySchemas,
		modelPolicies: z.array(modelPolicy),
		auto: z.boolean()
	});
	/** Resolved and validated compaction configuration. */
	config;
	warnedPressureConfigTargets = /* @__PURE__ */ new Set();
	overflowRetries = /* @__PURE__ */ new WeakMap();
	overflowAgents = /* @__PURE__ */ new WeakMap();
	/** Consecutive failed step-boundary compactions per agent, counted for one routed provider/model. */
	pressureFailures = /* @__PURE__ */ new WeakMap();
	/** Registered at construction; `summarize()` awaits it, so no read precedes readiness. */
	answeredRoute;
	constructor(ctx, config = {}) {
		super(ctx);
		this.config = resolveConfig(config);
		this.answeredRoute = this.ctx.sessionProjections.register(answeredRouteProjectionDefinition);
		if (this.config.auto) this._registerAutomaticCompaction();
	}
	/** Fail plugin activation when the answered-route projection cannot register. */
	async [Service.init]() {
		await this.answeredRoute;
	}
	/**
	* Register between-step pressure, model-switch pressure, and request-overflow
	* recovery. Pressure and overflow dispatch through `compactIfNeeded`; a model
	* switch prices the step's selected route at pre-step, before the claimed
	* input is committed to the step. All summaries use `summarize`.
	*/
	_registerAutomaticCompaction() {
		const { ctx } = this;
		const logResult = (result, trigger) => {
			ctx.logger.info(`compaction (${trigger}): shadowed ${result.shadowedSeqs.length} surface nodes (seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`);
		};
		ctx.on("agent/pre-step", async ({ agent, signal, modelSelection }, next) => {
			if (signal.aborted) return next();
			const switched = switchedHeader(agent.session.requestHeader(), modelSelection);
			if (switched !== void 0) {
				try {
					const result = await this.compactPressure(agent, switched, signal, true);
					if (result !== null) logResult(result, "model switch");
				} catch (error) {
					signal.throwIfAborted();
					const message = error instanceof Error ? error.message : String(error);
					throw new LlmError(`Cannot switch to ${modelSelection.provider}/${modelSelection.model}: context compaction failed: ${message}. The previous request model is preserved; retry or select a model with a larger context window.`, "MODEL_SWITCH_COMPACTION_FAILED", { cause: error });
				}
				return next();
			}
			try {
				const result = await this.compactIfNeeded(agent, "pressure", signal);
				if (result !== null) logResult(result, "step pressure");
			} catch (error) {
				if (error instanceof TargetPressureConfigError) {
					if (this.warnedPressureConfigTargets.has(error.targetKey)) return next();
					this.warnedPressureConfigTargets.add(error.targetKey);
				}
				const message = error instanceof Error ? error.message : String(error);
				ctx.logger.warn(`step compaction failed: ${message}; continuing the turn`);
			}
			return next();
		});
		ctx.on("agent/status", ({ agent, status }) => {
			if (status === "idle") this.overflowRetries.delete(agent);
		});
		ctx.on("session/event", (session, event) => {
			if (event.type !== "assistant/message") return;
			const agent = this.overflowAgents.get(session);
			if (agent !== void 0) this.overflowRetries.delete(agent);
		});
		ctx.on("agent/request-finish", async ({ agent, reason, signal }, next) => {
			const cut = reason.kind === "max-tokens" && reason.maxTokens !== void 0;
			const overflowed = (reason.kind === "error" || reason.kind === "aborted") && reason.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE;
			if (!cut && !overflowed || signal.aborted) return next();
			this.overflowAgents.set(agent.session, agent);
			const target = routedTarget(agent.session);
			if (target === void 0) return next();
			const policy = resolveTargetPolicy(this.config, target);
			const retries = this.overflowRetries.get(agent) ?? 0;
			if (retries >= policy.maxOverflowRetries) return next();
			const recover = async () => {
				const generation = agent.session.surface.replaceGeneration;
				let result;
				try {
					result = await this.compactIfNeeded(agent, "context-overflow", signal);
				} catch (recoveryError) {
					const message = recoveryError instanceof Error ? recoveryError.message : String(recoveryError);
					if (!signal.aborted && agent.session.surface.replaceGeneration > generation) {
						ctx.logger.warn(`context-overflow compaction failed after durable surface progress: ${message}; retrying from the replacement surface`);
						return true;
					}
					const unrecovered = cut ? "sending the request again unchanged" : "preserving the original request error";
					ctx.logger.warn(`context-overflow compaction failed: ${message}; ${signal.aborted ? "cancellation prevents retry" : unrecovered}`);
					return false;
				}
				if (signal.aborted || agent.session.surface.replaceGeneration <= generation) return false;
				if (result !== null) logResult(result, "context overflow recovery");
				return true;
			};
			if (cut) {
				if (selectCompactableRange(agent.session, this.ctx.tokenMeter.measure(agent.session), 0, false) === null) return next();
				this.overflowRetries.set(agent, retries + 1);
				return {
					kind: "retry",
					beforeResend: async () => {
						await recover();
					}
				};
			}
			if (!await recover()) return next();
			this.overflowRetries.set(agent, retries + 1);
			return { kind: "retry" };
		});
	}
	/**
	* Summarize the replayed conversation region through a direct one-shot
	* `ctx.llm.stream()` call whose prefix reuses the conversation's own system
	* prompt, tools, and messages so the provider's KV cache is not invalidated.
	* Without a configured summary target the call goes to the route recorded
	* on the latest assistant message, then the latest request header, then the
	* agent options. When that route fails for a reason other than the request's
	* input or cancellation, the call is repeated once on the model currently
	* selected for the next request, under that model's policy.
	* Override this sole hook for a template or remote summarizer.
	* @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
	* @param agent - supplies the session history, fallback model, and session id.
	* @param signal - optional cancellation forwarded to the adapter.
	* @returns safe text summary blocks and the exact auxiliary call envelope and output.
	*/
	async summarize(input, agent, signal) {
		const target = conversationTarget(agent, (await this.answeredRoute).stateOf(agent.session));
		const config = target === void 0 ? this.config : resolveTargetPolicy(this.config, target);
		try {
			return await summarizeWithLlm(this.ctx, config, input, agent, target, signal);
		} catch (error) {
			if (signal?.aborted === true || target === void 0 || config.summarizationProvider.length > 0 || isSummaryInputFailure(error)) throw error;
			const selected = completeRoute(agent.model.current());
			if (selected === void 0 || selected.provider === target.provider && selected.model === target.model) throw error;
			this.ctx.logger.warn(`compaction summary on ${target.provider}/${target.model} failed: ${errorChain(error)}; retrying on the selected model ${selected.provider}/${selected.model}`);
			return summarizeWithLlm(this.ctx, resolveTargetPolicy(this.config, selected), input, agent, selected, signal);
		}
	}
	/**
	* Compact for replayed step-boundary pressure or one provider-confirmed context
	* overflow. Both triggers price the latest durable routed request envelope;
	* overflow bypasses the normal threshold so it can force one useful balanced
	* reduction. Either way the answered history becomes one checkpoint. Pressure
	* leaves tool results no assistant message has followed after the checkpoint;
	* overflow recovery replaces them too.
	* @param agent - agent whose latest durable routed request is measured.
	* @param trigger - normal step-boundary pressure or context-overflow recovery.
	* @param signal - live turn cancellation signal forwarded to summarization.
	* @returns the latest summary compaction result, or `null` when no summary ran.
	*/
	async compactIfNeeded(agent, trigger, signal) {
		const header = agent.session.requestHeader();
		if (header === void 0 || routedTarget(agent.session) === void 0) return null;
		switch (trigger) {
			case "pressure": return this.compactStepPressure(agent, header, signal);
			case "context-overflow": {
				this.ctx.get("toolResultPruner")?.pruneSession(agent.session);
				const measurement = this.ctx.tokenMeter.measure(agent.session);
				const range = selectCompactableRange(agent.session, measurement, 0, false);
				if (range === null) return null;
				return this.compactRegion(range.start, range.end, agent, signal);
			}
			/* v8 ignore next -- closed-union exhaustiveness guard */
			default: assertNever(trigger, "compaction trigger");
		}
	}
	/**
	* Step-boundary pressure on the routed model. After `maxPressureFailures`
	* consecutive failures, or one failure because the summary request does not
	* fit the context window, the check is skipped until a compaction commits
	* or the route changes. A failed attempt counts even when its own compaction
	* committed.
	*/
	async compactStepPressure(agent, header, signal) {
		const target = `${header.config.provider}/${header.config.model}`;
		const recorded = this.pressureFailures.get(agent);
		const failures = recorded?.target === target ? recorded.count : 0;
		const maxFailures = resolveTargetPolicy(this.config, header.config).maxPressureFailures;
		if (failures >= maxFailures) return null;
		try {
			return await this.compactPressure(agent, header, signal, false);
		} catch (error) {
			if (!(error instanceof TargetPressureConfigError) && !signal.aborted) {
				const tooLarge = isSummarySizeFailure(error);
				const count = tooLarge ? maxFailures : failures + 1;
				this.pressureFailures.set(agent, {
					target,
					count
				});
				if (count >= maxFailures) this.ctx.logger.warn(`step compaction is paused ${tooLarge ? "because the summary request does not fit the context window" : `after ${count} consecutive failures`} until a compaction succeeds or the model changes`);
			}
			throw error;
		}
	}
	/**
	* Price the proposed header; switch checks require history below its
	* threshold.
	*/
	async compactPressure(agent, header, signal, requireBelowThreshold) {
		const target = header.config;
		const policy = resolveTargetPolicy(this.config, target);
		const meter = this.ctx.tokenMeter;
		let measurement = meter.measure(agent.session, header);
		const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal);
		assertNoActiveCompaction(agent.session, "automatic pressure compaction");
		const targetKey = `${target.provider}/${target.model}`;
		if (info.context === void 0) throw new TargetPressureConfigError(targetKey, `compaction-basic: no context capacity for ${targetKey}; configure contextWindow on that adapter model`);
		const spec = resolveCompactSpec(policy, info.context.contextWindow, reservedCompletionTokens(header, info.defaultMaxTokens));
		if (measurement.totalTokens < spec.thresholdTokens) return null;
		const range = selectCompactableRange(agent.session, measurement, spec.retainTokens, true);
		if (range === null) {
			if (!requireBelowThreshold) return null;
			throw new Error(`no safe compaction range can reduce context below threshold (${measurement.totalTokens} estimated tokens >= threshold ${spec.thresholdTokens})`);
		}
		const result = await this.compactRange(range.start, range.end, agent, {
			owner: "current-turn",
			stability: "whole-surface",
			quoteTokens: spec.quoteTokens,
			quoteBeforeSummary: spec.quoteBeforeSummary,
			includeFailedToolCalls: spec.includeFailedToolCalls,
			checkpointLimitTokens: spec.thresholdTokens - (measurement.totalTokens - range.tokens),
			maxSummaryOmissions: spec.maxSummaryOmissions,
			toolResultLimits: spec.summaryToolResultLimits
		}, signal);
		measurement = meter.measure(agent.session, header);
		if (measurement.totalTokens < spec.thresholdTokens) return result;
		throw new Error(`compaction still above threshold (${measurement.totalTokens} estimated tokens >= threshold ${spec.thresholdTokens})`);
	}
	/**
	* Compact one inclusive positional range from the agent-owned surface using
	* the effective token meter for all retention and shrink pricing.
	* @param start - inclusive first surface-node seq.
	* @param end - inclusive last surface-node seq.
	* @param agent - owner of the target session, used by the summarizer.
	* @param signal - optional summarization cancellation signal.
	* @returns the successful durable compaction result.
	*/
	async compactRegion(start, end, agent, signal) {
		return this.compactRange(start, end, agent, {
			owner: "current-turn",
			stability: "whole-surface",
			...this.routedBudgets(agent.session)
		}, signal);
	}
	/** Run one region transaction; a committed checkpoint ends a pause of step-boundary summaries. */
	async compactRange(start, end, agent, options, signal) {
		const result = await compactSurfaceRegion(this.regionDependencies(), agent.session, start, end, agent, options, signal);
		this.pressureFailures.delete(agent);
		return result;
	}
	/**
	* Force one useful idle-session compaction below the pressure threshold, and
	* resolve only after its standalone marker pair is durably checkpointed. Tool
	* results no assistant message has followed stay after the checkpoint.
	* @param agent - idle agent whose next-turn admission this call reserves.
	* @param signal - cancellation scoped to this compaction request.
	* @param sourceCommandId - initiating command identity for presentation correlation.
	* @returns the committed result, or `null` when no safe useful range exists.
	*/
	compactNow(agent, signal, sourceCommandId) {
		signal.throwIfAborted();
		try {
			return agent.runMaintenance(async (agentSignal) => {
				const operationSignal = AbortSignal.any([agentSignal, signal]);
				try {
					operationSignal.throwIfAborted();
					const range = selectCompactableRange(agent.session, this.ctx.tokenMeter.measure(agent.session), 0, true);
					if (range === null) {
						assertNoActiveCompaction(agent.session, "manual compaction");
						return null;
					}
					return await this.compactRange(range.start, range.end, agent, {
						owner: null,
						stability: "selected-span",
						...this.routedBudgets(agent.session),
						...sourceCommandId === void 0 ? {} : { sourceCommandId },
						flush: async () => {
							await this.ctx.sessions.flush(agent.session);
						}
					}, operationSignal);
				} catch (error) {
					if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) throw new ManualCompactionError("cancelled", "manual compaction was cancelled", { cause: error });
					operationSignal.throwIfAborted();
					throw error;
				}
			});
		} catch (error) {
			throw new ManualCompactionError("busy", "manual compaction requires an idle agent with no waking queued work", { cause: error });
		}
	}
	/** Recent-dialogue settings and summary retry limits under the latest routed request's policy and context window. */
	routedBudgets(session) {
		const target = routedTarget(session);
		const policy = target === void 0 ? this.config : resolveTargetPolicy(this.config, target);
		return {
			quoteTokens: resolveQuoteTokens(policy, session.requestContext()?.contextWindow),
			quoteBeforeSummary: policy.quoteBeforeSummary,
			includeFailedToolCalls: policy.includeFailedToolCalls,
			maxSummaryOmissions: policy.maxSummaryOmissions,
			toolResultLimits: policy.summaryToolResultLimits
		};
	}
	/** Bind the effective token meter and dynamically dispatched summarizer hook. */
	regionDependencies() {
		return {
			meter: this.ctx.tokenMeter,
			fileText: (ref) => this.ctx.llm.fileRequestText(ref),
			summarize: (input, owner, abort) => this.summarize(input, owner, abort),
			recover: (error, agent, sourceEventSeqs, signal) => this.ctx.waterfall("compaction/summary-error", {
				session: agent.session,
				sourceEventSeqs,
				error,
				...signal === void 0 ? {} : { signal }
			}, () => false),
			shorten: (content, limits) => this.ctx.get("toolResultPruner")?.pruneContent(content, limits) ?? null
		};
	}
};
//#endregion
export { BasicCompactionEngine, BasicCompactionEngine as default };
