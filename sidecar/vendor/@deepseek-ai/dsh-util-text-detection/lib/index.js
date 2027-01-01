//#region lib/types/index.js
/**
* Decides whether file content is text or binary by Git's rule and decodes text as strict UTF-8.
* Uses only `Uint8Array` and `TextDecoder`, so it runs in a browser and in Node.
* @see [Text and binary content](../README.md#text-and-binary-content)
* @module @deepseek-ai/dsh-util-text-detection
*/
/** Leading bytes Git inspects for a NUL byte before treating content as binary. */
const BINARY_PROBE_BYTES = 8e3;
/**
* Whether content is binary by Git's rule: a NUL byte among its first {@link BINARY_PROBE_BYTES} bytes.
* @param bytes - the content, or at least its first `BINARY_PROBE_BYTES` bytes.
* @returns true for binary content; a NUL byte after the probed bytes does not count.
*/
function isBinary(bytes) {
	return bytes.subarray(0, BINARY_PROBE_BYTES).includes(0);
}
/**
* Decode complete content as text: not binary by {@link isBinary}, and valid UTF-8 throughout.
* @param bytes - the complete content.
* @returns the text without a leading byte order mark, or undefined for binary or non-UTF-8 content.
*/
function decodeText(bytes) {
	if (isBinary(bytes)) return void 0;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch (error) {
		return;
	}
}
//#endregion
export { BINARY_PROBE_BYTES, decodeText, isBinary };
