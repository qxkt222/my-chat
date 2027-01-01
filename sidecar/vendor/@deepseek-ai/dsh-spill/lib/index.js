import { Service } from "@deepseek-ai/cordis";
//#region lib/types/types.js
/**
* Vocabulary for the spill storage Service Definition. Types only — the abstract service
* lives in `./index.ts`, implementations in sibling packages
* (`@deepseek-ai/dsh-spill-local` first).
*
* @module @deepseek-ai/dsh-spill/types
*/
/**
* Brand a string as a {@link SpillLocator}.
*
* @param locator The backend-produced locator string to brand.
* @returns The branded spill locator.
*/
function SpillLocator(locator) {
	return locator;
}
//#endregion
//#region lib/types/index.js
/**
* Defines storage for oversized text. Backends return a locator and retrieval instructions. Callers own
* retention limits and tool-result replacement.
* @see [Ownership and boundaries](../README.md#ownership-and-boundaries)
* @module @deepseek-ai/dsh-spill
*/
/**
* Abstract spill storage service. Subclass, implement {@link saveText}, and load
* the subclass as a plugin — it registers as `ctx.spillStore` (one
* implementation per context; loading a second throws, cordis' standard
* duplicate-service behavior).
*
* Semantics every implementation must honor:
* - {@link saveText} persists the FULL `content` verbatim and returns an opaque
*   locator, exact byte length, and model-facing retrieval guidance.
* - Storage is scoped by the request's {@link SaveTextSpill.owner} session; the
*   backend chooses a private (not world-readable) location and a collision-free
*   name derived from — never equal to — the caller's `suggestedName`.
* - `saveText` REJECTS on a real storage failure (permissions, ENOSPC, backend
*   unavailable); the caller decides how to degrade (the spill policy treats a
*   rejection as best-effort and keeps the inline result).
*/
var SpillStore = class extends Service {
	constructor(ctx) {
		super(ctx, "spillStore");
	}
};
//#endregion
export { SpillLocator, SpillStore, SpillStore as default };
