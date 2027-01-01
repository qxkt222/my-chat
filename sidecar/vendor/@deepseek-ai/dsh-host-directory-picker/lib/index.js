import { Service } from "@deepseek-ai/cordis";
//#region lib/types/index.js
/**
* Exposes native selection or in-app directory browsing through capability().kind. Consumers must hide the
* picker for unknown kinds.
* @see [The capability contract](../README.md#the-capability-contract)
* @module @deepseek-ai/dsh-host-directory-picker
*/
/** Typed failure thrown by browse primitives so consumers can map business codes without string matching. */
var DirectoryPickerError = class extends Error {
	code;
	path;
	/**
	* @param code - closed business code of the failure.
	* @param path - the absolute path the failure is about.
	* @param message - operator-facing description.
	*/
	constructor(code, path, message) {
		super(message);
		this.code = code;
		this.path = path;
		this.name = "DirectoryPickerError";
	}
};
/**
* Abstract directory-picking service. Subclass, implement `capability()`, and
* load the subclass as a plugin — it registers as `ctx.directoryPicker` (one
* implementation per context; loading a second throws, cordis' standard
* duplicate-service behavior). The capability object must be stable for the
* service lifetime: consumers may capture it across calls.
*/
var DirectoryPicker = class extends Service {
	constructor(ctx) {
		super(ctx, "directoryPicker");
	}
};
//#endregion
export { DirectoryPicker, DirectoryPicker as default, DirectoryPickerError };
