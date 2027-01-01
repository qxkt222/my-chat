import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import z from "@deepseek-ai/schemastery";
import { errorMessage } from "@deepseek-ai/dsh-error";
import SessionSearchService, { SESSION_SEARCH_FIELDS, SessionSearchError } from "@deepseek-ai/dsh-session-search";
import { mkdir, open } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dshCachePath } from "@deepseek-ai/dsh-home-paths";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { VERSION, caseFold } from "unicode-case-folding";
import { SessionId, SessionSeq } from "@deepseek-ai/dsh-session";
import { assertNever } from "@deepseek-ai/dsh-util-values";
import { setImmediate } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
//#region lib/types/rows.js
/**
* Checked reads of SQLite result rows. The index is a file another process
* may have written, so every column is checked before use.
* @module @deepseek-ai/dsh-session-search-sqlite/rows
*/
function column(row, key, kind) {
	const value = row[key];
	switch (kind) {
		case "int":
			if (typeof value === "number" && Number.isSafeInteger(value)) return value;
			break;
		case "int?":
			if (value === null || typeof value === "number" && Number.isSafeInteger(value)) return value;
			break;
		case "real":
			if (typeof value === "number" && Number.isFinite(value)) return value;
			break;
		case "text":
			if (typeof value === "string") return value;
			break;
		case "text?":
			if (value === null || typeof value === "string") return value;
			break;
		case "payload":
			if (typeof value === "string" || value instanceof Uint8Array) return value;
			break;
	}
	throw new SessionSearchError(`unexpected ${kind} column "${key}" in a session search row`, "SESSION_SEARCH_INDEX_FAILED");
}
/**
* Read one optional row.
* @param row - result of `StatementSync.get`.
* @param shape - expected columns.
* @returns the checked row, or `undefined` when the statement returned none.
* @throws {SessionSearchError} `SESSION_SEARCH_INDEX_FAILED` when a column is missing or mistyped.
*/
function readRow(row, shape) {
	if (row === void 0) return void 0;
	const out = {};
	for (const [key, kind] of Object.entries(shape)) out[key] = column(row, key, kind);
	return out;
}
/**
* Read one row that the statement always returns.
* @param row - result of `StatementSync.get`.
* @param shape - expected columns.
* @returns the checked row.
* @throws {SessionSearchError} `SESSION_SEARCH_INDEX_FAILED` when the row is absent or mistyped.
*/
function readOne(row, shape) {
	const checked = readRow(row, shape);
	if (checked === void 0) throw new SessionSearchError("a session search statement returned no row", "SESSION_SEARCH_INDEX_FAILED");
	return checked;
}
/**
* Read every row of a statement result.
* @param rows - result of `StatementSync.all`.
* @param shape - expected columns.
* @returns the checked rows in order.
* @throws {SessionSearchError} `SESSION_SEARCH_INDEX_FAILED` when a column is missing or mistyped.
*/
function readRows(rows, shape) {
	return rows.map((row) => readOne(row, shape));
}
/** Header facts of one indexed Session that search results report. */
const SESSION_ROW = {
	session_key: "int",
	session_id: "text",
	cwd: "text?",
	created_at: "int",
	parent_session: "text?"
};
//#endregion
//#region lib/types/database.js
/**
* Search index lifecycle: owner-only file creation, an application-id guard
* against clobbering other databases, and schema initialization.
* @module @deepseek-ai/dsh-session-search-sqlite/database
*/
/** Schema version of the disposable FTS5 search database; an index of another version is reset in place. */
const SESSION_SEARCH_SQLITE_SCHEMA_VERSION = 2;
/** SQLite `application_id` (`DSHS`) protecting canonical databases from derived resets. */
const SESSION_SEARCH_SQLITE_APPLICATION_ID = 1146308691;
/** Largest WAL or rollback journal SQLite keeps after a checkpoint or commit: 4 MiB. */
const INDEX_JOURNAL_LIMIT_BYTES = 4 * 1024 * 1024;
/** WAL pages between automatic checkpoints: 256 pages of 16 KiB, so a checkpoint keeps the WAL near the journal limit. */
const INDEX_WAL_AUTOCHECKPOINT_PAGES = 256;
/** Free pages below which the index keeps its free space for reuse: 256 pages, or 4 MiB. */
const RECLAIM_MIN_FREE_PAGES = 256;
/** Share of the file that free pages must reach before the index returns them to the file system: one twentieth. */
const RECLAIM_MIN_FREE_SHARE = 20;
/** Free pages one reclaim pass returns at most: 4 MiB, which takes about 16 ms, so a large deletion spreads over paced passes. */
const RECLAIM_PAGES_PER_PASS = 256;
/** Tables of the schema, including the FTS5 shadow tables. */
const OWNED_TABLES = new Set([
	"search_meta",
	"sessions",
	"paths",
	"docs",
	"titles",
	"docs_fts",
	"docs_fts_data",
	"docs_fts_idx",
	"docs_fts_docsize",
	"docs_fts_config",
	"cjk_fts",
	"cjk_fts_data",
	"cjk_fts_idx",
	"cjk_fts_docsize",
	"cjk_fts_config",
	"stored_sessions",
	"writers"
]);
async function createOwnerOnlyFile(path) {
	await (await open(path, "a", 384)).close();
}
function listUserTables(db, sql) {
	return readRows(sql.prepare(db, "db/tables").all(), { name: "text" }).map((row) => row.name);
}
function quoteIdentifier(name) {
	return `"${name.replaceAll("\"", "\"\"")}"`;
}
/**
* Open and validate the search index.
* @param indexPath - dedicated index file path or `:memory:`.
* @param journalMode - SQLite journal mode for the index.
* @param sql - packaged SQL resource reader.
* @param busyTimeoutMs - milliseconds SQLite waits on a concurrent index lock before failing.
* @returns initialized `DatabaseSync`.
*/
async function openSearchDatabase(indexPath, journalMode, sql, busyTimeoutMs) {
	if (indexPath !== ":memory:") {
		await mkdir(dirname(indexPath), {
			recursive: true,
			mode: 448
		});
		await createOwnerOnlyFile(indexPath);
	}
	const { DatabaseSync } = await import("node:sqlite");
	const db = new DatabaseSync(indexPath);
	try {
		db.exec(`PRAGMA page_size = 16384; PRAGMA auto_vacuum = INCREMENTAL; PRAGMA busy_timeout = ${busyTimeoutMs};`);
		transaction(db, () => {
			const appId = readOne(db.prepare("PRAGMA application_id").get(), { application_id: "int" }).application_id;
			const version = readOne(db.prepare("PRAGMA user_version").get(), { user_version: "int" }).user_version;
			const tables = listUserTables(db, sql);
			if (appId !== 0 && appId !== 1146308691) throw new SessionSearchError(`session-search index at "${indexPath}" belongs to another SQLite application`, "SESSION_SEARCH_INDEX_FAILED");
			if (appId === 0 && tables.length > 0) throw new SessionSearchError(`session-search index at "${indexPath}" contains unrecognized non-empty tables`, "SESSION_SEARCH_INDEX_FAILED");
			if (appId === 1146308691) {
				const unknown = tables.filter((name) => !OWNED_TABLES.has(name));
				if (unknown.length > 0) throw new SessionSearchError(`session-search index at "${indexPath}" contains foreign tables: ${unknown.join(", ")}`, "SESSION_SEARCH_INDEX_FAILED");
				if (version !== SESSION_SEARCH_SQLITE_SCHEMA_VERSION) {
					if (tables.includes("writers")) assertNoWriters(db, sql);
					resetDerivedTables(db, sql);
				}
			}
			if (appId !== 1146308691 || version !== SESSION_SEARCH_SQLITE_SCHEMA_VERSION) {
				db.exec(`PRAGMA application_id = ${SESSION_SEARCH_SQLITE_APPLICATION_ID}`);
				db.exec(sql.text("schema"));
				db.exec(`PRAGMA user_version = ${SESSION_SEARCH_SQLITE_SCHEMA_VERSION}`);
			}
		});
		db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}; PRAGMA synchronous = NORMAL;`);
		db.exec(`PRAGMA journal_size_limit = ${INDEX_JOURNAL_LIMIT_BYTES}; PRAGMA wal_autocheckpoint = ${INDEX_WAL_AUTOCHECKPOINT_PAGES};`);
		return db;
	} catch (error) {
		db.close();
		if (error instanceof SessionSearchError) throw error;
		throw new SessionSearchError(`failed to open SQLite session-search index: ${errorMessage(error)}`, "SESSION_SEARCH_INDEX_FAILED", { cause: error });
	}
}
/**
* Execute a write statement without converting SQLite's `last_insert_rowid()` to `number`: FTS5 tombstone
* writes leave internal segment block ids above `Number.MAX_SAFE_INTEGER` on the connection.
* @param statement - prepared SQLite statement.
* @param params - bound input values.
* @returns big-integer write counts and `lastInsertRowid`.
*/
function runStatement(statement, ...params) {
	statement.setReadBigInts(true);
	return statement.run(...params);
}
/**
* Run one write transaction on the derived index, rolling back when `body` throws.
* @param db - open search database.
* @param body - synchronous work inside the transaction.
* @returns the value `body` returned after the commit.
*/
function transaction(db, body) {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = body();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}
/**
* Return free pages to the file system after deletions, such as forgotten Sessions or a narrower field
* configuration. The index keeps a small free list for reuse; once free pages reach both
* {@link RECLAIM_MIN_FREE_PAGES} and one {@link RECLAIM_MIN_FREE_SHARE}th of the file, one call returns at most
* {@link RECLAIM_PAGES_PER_PASS} of them, so a batch deletion is reclaimed in short paced passes instead of one
* full rewrite. Call it outside a transaction.
* @param db - open search database.
* @returns whether enough free pages remain for another pass.
*/
function reclaimFreePages(db) {
	if (!reclaimable(db)) return false;
	db.exec(`PRAGMA incremental_vacuum(${RECLAIM_PAGES_PER_PASS})`);
	return reclaimable(db);
}
function reclaimable(db) {
	const free = readOne(db.prepare("PRAGMA freelist_count").get(), { freelist_count: "int" }).freelist_count;
	const pages = readOne(db.prepare("PRAGMA page_count").get(), { page_count: "int" }).page_count;
	return free >= RECLAIM_MIN_FREE_PAGES && free * RECLAIM_MIN_FREE_SHARE >= pages;
}
/**
* Drop and recreate every index table in place when the Session store or the
* field-indexing options change.
* @param db - open search database.
* @param sql - packaged SQL resource reader.
*/
function rebuildDerivedTables(db, sql) {
	assertNoWriters(db, sql);
	resetDerivedTables(db, sql);
	db.exec(sql.text("schema"));
	db.exec(`PRAGMA user_version = ${SESSION_SEARCH_SQLITE_SCHEMA_VERSION}`);
}
function assertNoWriters(db, sql) {
	if (readRows(sql.prepare(db, "db/writer-pids").all(), { pid: "int" }).some((row) => processRuns(row.pid))) throw new SessionSearchError("another provider is using this index with a different Session store or extraction configuration; stop it or select another indexPath", "SESSION_SEARCH_INDEX_FAILED");
}
function resetDerivedTables(db, sql) {
	for (const name of ["docs_fts", "cjk_fts"]) db.exec(`DROP TABLE IF EXISTS ${name}`);
	for (const name of listUserTables(db, sql)) db.exec(`DROP TABLE IF EXISTS ${quoteIdentifier(name)}`);
}
/**
* Check whether a recorded index writer still runs on this host.
* @param pid - process id recorded when the writer opened the index.
* @returns whether the process exists.
*/
function processRuns(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}
//#endregion
//#region lib/types/index-path.js
/** Cache locations for derived Session search indexes. @module */
/**
* Select the disposable index of a store and its indexed text format.
* @param persistenceId - stable persistence identifier of the store.
* @param optionsKey - versioned extraction settings of the derived index.
* @returns a shared cache file, or a private in-memory database for an unidentified store.
*/
function defaultIndexPath(persistenceId, optionsKey) {
	if (persistenceId === void 0) return ":memory:";
	return dshCachePath("session-search", `${createHash("sha256").update(JSON.stringify([persistenceId, optionsKey])).digest("hex")}.sqlite`);
}
//#endregion
//#region lib/types/text.js
/**
* Text normalization shared by indexing, queries, verification, and excerpts.
* Stored text is NFC with whitespace runs collapsed; matching compares the
* folded form, which maps each code point independently so a substring of a
* text always folds to a substring of the folded text.
* @module @deepseek-ai/dsh-session-search-sqlite/text
*/
/** Unicode data versions used to normalize and fold indexed text. */
const TEXT_FOLD_VERSION = `nfkc-${process.versions.unicode}-fold-${VERSION}`;
const NON_ASCII_RE = /[^\x00-\x7F]/u;
/**
* Folds text for matching and remembers each code point's fold. Folding is a pure
* function of the code point, so the memo only grows; its owner discards it with the instance.
*/
var TextFolder = class {
	codePoints = /* @__PURE__ */ new Map();
	/** Per-UTF-16-unit fold state of the Basic Multilingual Plane: 0 unknown, 1 unchanged, 2 changed. */
	bmpState = new Uint8Array(65536);
	bmpFolded = [];
	/** Per-UTF-16-unit flag of the Basic Multilingual Plane: 0 unknown, 1 folds like its lowercase, 2 differently. */
	bmpBeyond = new Uint8Array(65536);
	/**
	* Apply NFKC to one code point, then Unicode default full case folding to the result.
	* @param codePoint - one Unicode code point as a string.
	* @returns its folded form, possibly longer than the input.
	*/
	foldCodePoint(codePoint) {
		let folded = this.codePoints.get(codePoint);
		if (folded === void 0) {
			folded = caseFold(codePoint.normalize("NFKC"));
			this.codePoints.set(codePoint, folded);
		}
		return folded;
	}
	/**
	* Fold text for matching, equal to {@link TextFolder.foldCodePoint} applied to each code
	* point. Unchanged stretches of other text are copied whole, so mostly-unchanged text folds quickly.
	* @param text - stored or query text.
	* @returns the folded text.
	*/
	foldText(text) {
		if (!NON_ASCII_RE.test(text)) return text.toLowerCase();
		let out = "";
		let last = 0;
		for (let index = 0; index < text.length; index += 1) {
			const code = text.charCodeAt(index);
			if (code >= 55296 && code <= 56319 && index + 1 < text.length) {
				const next = text.charCodeAt(index + 1);
				if (next >= 56320 && next <= 57343) {
					const pair = text.slice(index, index + 2);
					const folded = this.foldCodePoint(pair);
					if (folded !== pair) {
						out += text.slice(last, index) + folded;
						last = index + 2;
					}
					index += 1;
					continue;
				}
			}
			if (this.bmpFold(code) === 2) {
				out += text.slice(last, index) + this.bmpFolded[code];
				last = index + 1;
			}
		}
		return last === 0 ? text : out + text.slice(last);
	}
	/**
	* Whether some code point of a text folds to something other than its lowercase,
	* such as `ß`, a final sigma, or a compatibility form. Text without one folds to
	* its native lowercase.
	* @param text - stored text.
	* @returns `true` when the full fold may differ from the lowercase.
	*/
	foldsBeyondLowercase(text) {
		if (!NON_ASCII_RE.test(text)) return false;
		for (let index = 0; index < text.length; index += 1) {
			const code = text.charCodeAt(index);
			if (code >= 55296 && code <= 57343) return true;
			let flag = this.bmpBeyond[code];
			if (flag === 0) {
				const char = String.fromCharCode(code);
				flag = code !== 931 && this.foldCodePoint(char) === char.toLowerCase() ? 1 : 2;
				this.bmpBeyond[code] = flag;
			}
			if (flag === 2) return true;
		}
		return false;
	}
	/**
	* Fold text and record where each folded unit came from, so folded match
	* intervals map back to intervals of the stored text.
	* @param text - stored text.
	* @returns folded text with source offsets.
	*/
	foldWithOffsets(text) {
		let folded = "";
		const starts = [];
		const ends = [];
		let offset = 0;
		for (const codePoint of text) {
			const piece = this.foldCodePoint(codePoint);
			const end = offset + codePoint.length;
			for (let unit = 0; unit < piece.length; unit += 1) {
				starts.push(offset);
				ends.push(end);
			}
			folded += piece;
			offset = end;
		}
		starts.push(offset);
		ends.push(offset);
		return {
			folded,
			starts,
			ends
		};
	}
	bmpFold(code) {
		const state = this.bmpState[code];
		if (state !== 0) return state;
		const char = String.fromCharCode(code);
		const folded = this.foldCodePoint(char);
		this.bmpFolded[code] = folded;
		const next = folded === char ? 1 : 2;
		this.bmpState[code] = next;
		return next;
	}
};
/**
* Normalize extracted text for storage: canonical composition, NUL removal,
* and one space for every whitespace run.
* @param text - extracted event or title text.
* @returns stored text, empty when nothing remains.
*/
function cleanText(text) {
	return text.normalize("NFC").replaceAll("\0", " ").replace(/\s+/gu, " ").trim();
}
/**
* Count the Unicode code points of a string.
* @param text - any string.
* @returns its code-point length.
*/
function codePointLength(text) {
	let count = 0;
	for (const _codePoint of text) count += 1;
	return count;
}
/** Scripts written without spaces between words, indexed as character bigrams. */
const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const CJK_ONLY_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;
/**
* Whether a folded term is CJK text only.
* @param folded - folded term.
* @returns `true` when every code point is Han, kana, or Hangul.
*/
function isCjk(folded) {
	return CJK_ONLY_RE.test(folded);
}
/**
* Space-separated CJK grams of folded text: each pair of adjacent characters in a
* CJK run, and the run's last character alone, so every one- and two-character
* CJK substring is a token or a token prefix.
* @param folded - folded text.
* @returns the grams, empty when the text has no CJK.
*/
function cjkGrams(folded) {
	const grams = [];
	for (const run of folded.matchAll(CJK_RUN_RE)) {
		const points = Array.from(run[0]);
		for (let at = 0; at + 1 < points.length; at += 1) grams.push(`${points[at]}${points[at + 1]}`);
		grams.push(points[points.length - 1]);
	}
	return grams.join(" ");
}
/**
* Encode stored text for the index: long text becomes a Zstandard frame.
* @param text - stored text.
* @param compressFromBytes - minimum UTF-8 byte length compressed as a Zstandard frame; `0` stores plain text.
* @returns the text, or its compressed UTF-8 bytes.
*/
function encodeStoredText(text, compressFromBytes) {
	if (compressFromBytes === 0 || text.length * 3 < compressFromBytes) return text;
	const bytes = Buffer.from(text, "utf8");
	if (bytes.length < compressFromBytes) return text;
	return new Uint8Array(zstdCompressSync(bytes));
}
/**
* Decode text written by {@link encodeStoredText}.
* @param value - stored column value.
* @returns the text.
*/
function decodeStoredText(value) {
	return typeof value === "string" ? value : zstdDecompressSync(value).toString("utf8");
}
//#endregion
//#region lib/types/match.js
/**
* Substring matching: query terms, trigram candidate expressions, exact
* verification with occurrence counts, relevance scores, and highlighted excerpts.
* @module @deepseek-ai/dsh-session-search-sqlite/match
*/
/** Folded terms shorter than this many code points have no trigram and are verified by scanning. */
const TRIGRAM_LENGTH = 3;
/** Trigram tokens one candidate expression uses at most; exact verification covers the rest. */
const MAX_TRIGRAMS = 24;
const WORD_CHAR_RE = /[\p{L}\p{N}\p{M}_]/u;
/**
* Split a query into terms. A quoted span is one term and may contain spaces;
* an unclosed quote extends to the end of the query. Other text splits on
* whitespace. Terms that fold to nothing are dropped.
* @param query - caller query.
* @param folder - folds the terms.
* @returns the compiled query, or `undefined` when no term remains.
*/
function compileQuery(query, folder) {
	const normalized = cleanText(query);
	const seen = /* @__PURE__ */ new Set();
	const terms = [];
	for (const match of normalized.matchAll(/"([^"]*)"?|(\S+)/gu)) {
		const folded = folder.foldText((match[1] ?? match[0]).trim());
		if (folded === "" || seen.has(folded)) continue;
		seen.add(folded);
		terms.push({
			folded,
			length: codePointLength(folded)
		});
	}
	if (terms.length === 0) return void 0;
	const trigrams = trigramExpression(terms);
	return {
		terms,
		trigrams,
		cjk: trigrams === void 0 && terms.every((term) => isCjk(term.folded)) ? terms.map((term) => term.length === 1 ? `"${term.folded}"*` : `"${term.folded}"`).join(" AND ") : void 0
	};
}
function trigramExpression(terms) {
	const perTerm = terms.filter((term) => term.length >= TRIGRAM_LENGTH).map((term) => {
		const points = Array.from(term.folded);
		const grams = [];
		for (let at = 0; at + TRIGRAM_LENGTH <= points.length; at += 1) grams.push(points.slice(at, at + TRIGRAM_LENGTH).join(""));
		return [...new Set(grams)];
	});
	if (perTerm.length === 0) return void 0;
	const share = Math.max(1, Math.floor(MAX_TRIGRAMS / perTerm.length));
	const chosen = /* @__PURE__ */ new Set();
	for (const grams of perTerm) {
		const stride = Math.max(1, Math.ceil(grams.length / share));
		for (let at = 0; at < grams.length; at += stride) chosen.add(grams[at]);
		chosen.add(grams[grams.length - 1]);
	}
	return [...chosen].map((gram) => `"${gram.replaceAll("\"", "\"\"")}"`).join(" AND ");
}
/** Occurrences recorded per term for run and proximity analysis; later occurrences are only counted. */
const TRACKED_OCCURRENCES = 64;
/** Non-word code units allowed between two consecutive phrase terms, such as `: ` or ` - `. */
const PHRASE_GAP = 3;
function isWordChar(text, index) {
	if (index < 0 || index >= text.length) return false;
	const code = text.codePointAt(index);
	const start = code >= 56320 && code <= 57343 && index > 0 ? index - 1 : index;
	return WORD_CHAR_RE.test(String.fromCodePoint(text.codePointAt(start)));
}
function boundaryClass(folded, at, term) {
	const opensWord = isWordChar(term, 0) && isWordChar(folded, at - 1) ? 0 : 1;
	if (opensWord === 0) return 0;
	return opensWord + (isWordChar(term, term.length - 1) && isWordChar(folded, at + term.length) ? 0 : 1);
}
/**
* Verify that every term occurs in a stored text and describe the match on its
* folded form. Text whose every code point folds like its lowercase is described
* on the native lowercase, which equals its fold; other text takes the full fold.
* @param text - stored text.
* @param terms - compiled query terms.
* @param folder - folds text that the native lowercase does not.
* @returns match facts, or `undefined` when some term is absent.
*/
function matchText(text, terms, folder) {
	return analyze(folder.foldsBeyondLowercase(text) ? folder.foldText(text) : text.toLowerCase(), terms);
}
/**
* Find every term once, recording up to {@link TRACKED_OCCURRENCES} positions of each; derive per-term word
* boundaries, the longest in-order run of adjacent terms, and the shortest stretch holding every term.
*/
function analyze(folded, terms) {
	let hits = 0;
	const words = [];
	const positions = [];
	for (const { folded: term } of terms) {
		let at = folded.indexOf(term);
		if (at === -1) return void 0;
		let best = 0;
		const found = [];
		while (at !== -1) {
			hits += 1;
			if (best < 2) best = Math.max(best, boundaryClass(folded, at, term));
			if (found.length < TRACKED_OCCURRENCES) found.push(at);
			at = folded.indexOf(term, at + term.length);
		}
		words.push(best);
		positions.push(found);
	}
	const lengths = terms.map((term) => term.folded.length);
	const query = lengths.reduce((sum, length) => sum + length, 0);
	const longest = longestRun(folded, terms, positions);
	let cover;
	if (terms.length === 1) cover = {
		span: query,
		at: positions[0]?.[0]
	};
	else if (longest.terms === terms.length) cover = {
		span: longest.end - longest.at,
		at: longest.at
	};
	else cover = shortestCover(positions, lengths);
	return {
		hits,
		whole: folded === terms.map((term) => term.folded).join(" "),
		words,
		run: Math.max(longest.run, ...lengths),
		span: cover.span,
		query,
		length: folded.length,
		focus: longest.terms >= 2 ? longest.at : cover.at
	};
}
/** Offset where the next term may start after one ending at `end`, skipping at most {@link PHRASE_GAP} non-word units. */
function phraseNext(folded, end, next) {
	for (let gap = 0; gap <= PHRASE_GAP; gap += 1) {
		if (gap > 0 && isWordChar(folded, end + gap - 1)) return void 0;
		if (folded.startsWith(next, end + gap)) return end + gap;
	}
}
/** The longest chain of consecutive query terms, in query order, separated only by short non-word gaps. */
function longestRun(folded, terms, positions) {
	let best = {
		run: 0,
		terms: 0,
		at: 0,
		end: 0
	};
	for (let first = 0; first + 1 < terms.length; first += 1) for (const start of positions[first]) {
		let end = start + terms[first].folded.length;
		let count = 1;
		let units = terms[first].folded.length;
		for (let next = first + 1; next < terms.length; next += 1) {
			const term = terms[next].folded;
			const at = phraseNext(folded, end, term);
			if (at === void 0) break;
			end = at + term.length;
			count += 1;
			units += term.length;
		}
		if (count >= 2 && units > best.run) best = {
			run: units,
			terms: count,
			at: start,
			end
		};
		if (best.terms === terms.length) return best;
	}
	return best;
}
/**
* The shortest stretch holding one tracked occurrence of every term, by one sliding window over all occurrences
* in text order. Its end is measured from the window's first and last occurrences, so each window step costs constant time.
*/
function shortestCover(positions, lengths) {
	const all = [];
	positions.forEach((found, term) => {
		for (const at of found) all.push({
			at,
			term
		});
	});
	all.sort((left, right) => left.at - right.at);
	const inWindow = new Array(positions.length).fill(0);
	let covered = 0;
	let left = 0;
	let best = {
		span: Number.POSITIVE_INFINITY,
		at: 0
	};
	for (const entry of all) {
		if (inWindow[entry.term] === 0) covered += 1;
		inWindow[entry.term] = inWindow[entry.term] + 1;
		while (covered === positions.length) {
			const first = all[left];
			const end = Math.max(entry.at + lengths[entry.term], first.at + lengths[first.term]);
			if (end - first.at < best.span) best = {
				span: end - first.at,
				at: first.at
			};
			inWindow[first.term] = inWindow[first.term] - 1;
			if (inWindow[first.term] === 0) covered -= 1;
			left += 1;
		}
	}
	return best;
}
/**
* Relevance of one verified match before the field weight. Matches whose terms appear together in query
* order rank highest, by the share of the query the longest consecutive run covers; then terms that stand
* as whole words; then terms close together. More occurrences raise a score slowly, and longer texts lower
* it, less so when the match is a complete phrase.
* @param match - verified match facts.
* @returns a positive score.
*/
function matchScore(match) {
	const occurrences = 1 + Math.log(match.hits);
	const words = match.words.reduce((sum, word) => sum + word, 0) / match.words.length;
	const phrase = match.run / match.query;
	const near = Math.min(1, match.query / match.span);
	const cohesion = 1 + 2 * phrase * phrase + .5 * near;
	return occurrences * ((match.whole ? 2 : 1) * (1 + 1.5 * words)) * cohesion / (1 + Math.log1p(match.length / 1e3) * (1 - .5 * phrase));
}
/**
* Build an excerpt of at most `maxChars` code points around the best stretch of a match: its longest run of
* consecutive terms, otherwise the shortest stretch holding every term. Up to a quarter of the excerpt
* precedes that stretch, so an earlier stray occurrence cannot push it out of view. Every term occurrence
* inside the excerpt is highlighted with a UTF-16 interval.
* @param text - stored text.
* @param terms - compiled query terms.
* @param maxChars - excerpt bound in code points, at least 3.
* @param folder - folds the text to locate matches.
* @returns the excerpt and its highlight intervals.
*/
function buildExcerpt(text, terms, maxChars, folder) {
	if (text === "") return {
		snippet: "",
		highlights: []
	};
	const { folded, starts, ends } = folder.foldWithOffsets(text);
	const spans = [];
	for (const { folded: term } of terms) for (let at = folded.indexOf(term); at !== -1; at = folded.indexOf(term, at + term.length)) spans.push({
		start: starts[at],
		end: ends[at + term.length - 1]
	});
	const all = mergeSpans(spans);
	const points = Array.from(text);
	if (points.length <= maxChars) return {
		snippet: text,
		highlights: all
	};
	const offsets = [0];
	for (const point of points) offsets.push(offsets[offsets.length - 1] + point.length);
	const focus = analyze(folded, terms)?.focus;
	const focusUnit = focus === void 0 ? all[0]?.start ?? 0 : starts[focus];
	let matchPoint = 0;
	while (matchPoint + 1 < points.length && offsets[matchPoint + 1] <= focusUnit) matchPoint += 1;
	const total = points.length;
	const fits = (start, end) => end - start + (start > 0 ? 1 : 0) + (end < total ? 1 : 0) <= maxChars;
	let startPoint = Math.max(0, matchPoint - Math.floor(maxChars / 4));
	let endPoint = Math.min(total, startPoint + maxChars);
	while (!fits(startPoint, endPoint)) endPoint -= 1;
	if (endPoint === total) {
		startPoint = Math.max(0, total - maxChars);
		while (!fits(startPoint, total)) startPoint += 1;
	}
	const prefix = startPoint > 0 ? "…" : "";
	const suffix = endPoint < total ? "…" : "";
	const from = offsets[startPoint];
	const to = offsets[endPoint];
	const snippet = `${prefix}${text.slice(from, to)}${suffix}`;
	const shift = prefix.length - from;
	return {
		snippet,
		highlights: mergeSpans(all.filter((span) => span.end > from && span.start < to).map((span) => ({
			start: Math.max(from, span.start) + shift,
			end: Math.min(to, span.end) + shift
		})))
	};
}
/**
* Order non-empty highlight spans and merge the ones that overlap or touch.
* @param spans - spans within one text.
* @returns ascending, non-overlapping spans.
*/
function mergeSpans(spans) {
	const merged = [];
	for (const span of [...spans].sort((left, right) => left.start - right.start || left.end - right.end)) {
		const previous = merged.at(-1);
		if (previous !== void 0 && span.start <= previous.end) merged[merged.length - 1] = {
			start: previous.start,
			end: Math.max(previous.end, span.end)
		};
		else merged.push(span);
	}
	return merged;
}
//#endregion
//#region lib/types/query-plan.js
/**
* Request validation and SQL WHERE compilation for the SQLite FTS5 session search provider.
* @module @deepseek-ai/dsh-session-search-sqlite/query-plan
*/
function resolveLimit(limit, config) {
	const resolved = limit ?? config.defaultLimit;
	if (!Number.isSafeInteger(resolved) || resolved < 1 || resolved > config.maxLimit) throw new SessionSearchError(`session-search limit must be an integer between 1 and ${config.maxLimit}`, "SESSION_SEARCH_INVALID_LIMIT");
	return resolved;
}
function resolveRange(label, range) {
	if (range === void 0) return void 0;
	const { from, to } = range;
	if (from !== void 0 && (!Number.isSafeInteger(from) || from < 0)) throw new SessionSearchError(`${label}.from must be a non-negative safe integer`, "SESSION_SEARCH_INVALID_FILTER");
	if (to !== void 0 && (!Number.isSafeInteger(to) || to < 0)) throw new SessionSearchError(`${label}.to must be a non-negative safe integer`, "SESSION_SEARCH_INVALID_FILTER");
	return {
		...from === void 0 ? {} : { from },
		...to === void 0 ? {} : { to }
	};
}
function resolveFields(requested, config) {
	const source = requested ?? config.defaultFields;
	if (requested !== void 0 && requested.length === 0) throw new SessionSearchError("session-search fields must not be empty", "SESSION_SEARCH_INVALID_FILTER");
	const indexed = new Set(config.indexedFields);
	const active = [...new Set(source)].filter((field) => indexed.has(field));
	return {
		searchTitle: active.includes("title"),
		eventFields: active.filter((field) => field !== "title")
	};
}
function validateQueryText(query) {
	if (typeof query !== "string") throw new SessionSearchError("session-search query must be a string", "SESSION_SEARCH_INVALID_QUERY");
	if (query.includes("\0")) throw new SessionSearchError("session-search query must not contain NUL", "SESSION_SEARCH_INVALID_QUERY");
	const trimmed = query.trim();
	if (trimmed === "") throw new SessionSearchError("session-search query must contain non-whitespace text", "SESSION_SEARCH_INVALID_QUERY");
	return trimmed;
}
/**
* Validate and normalize a cross-session or workspace search query.
* @param request - caller search query.
* @param config - active indexed fields, default fields, and result limits.
* @returns resolved query specification.
*/
function resolveSessionSearchQuery(request, config) {
	const query = validateQueryText(request.query);
	const limit = resolveLimit(request.limit, config);
	const { searchTitle, eventFields } = resolveFields(request.fields, config);
	let workspacePaths;
	if (request.scope?.kind === "workspace") workspacePaths = [...new Set(request.scope.paths)];
	return {
		query,
		workspacePaths,
		requireCwd: request.requireCwd === true,
		searchTitle,
		eventFields,
		includeSessionIds: request.includeSessionIds === void 0 ? void 0 : [...new Set(request.includeSessionIds)],
		excludeSessionIds: request.excludeSessionIds === void 0 ? void 0 : [...new Set(request.excludeSessionIds)],
		origins: request.origins === void 0 ? void 0 : [...new Set(request.origins)],
		parentSessions: request.parentSessions === void 0 ? void 0 : [...new Set(request.parentSessions)],
		createdAt: resolveRange("createdAt", request.createdAt),
		eventTime: resolveRange("eventTime", request.eventTime),
		eventSeq: resolveRange("eventSeq", request.eventSeq),
		limit
	};
}
/**
* Validate and normalize a single-session search query.
* @param request - caller single-session search query.
* @param config - active indexed fields, default fields, and result limits.
* @returns resolved single-session query specification.
*/
function resolveWithinSearchQuery(request, config) {
	if (typeof request.sessionId !== "string" || request.sessionId.trim() === "") throw new SessionSearchError("session-search sessionId must be a non-empty string", "SESSION_SEARCH_INVALID_FILTER");
	const query = validateQueryText(request.query);
	const limit = resolveLimit(request.limit, config);
	const { searchTitle, eventFields } = resolveFields(request.fields, config);
	return {
		sessionId: request.sessionId,
		query,
		searchTitle,
		eventFields,
		seq: resolveRange("seq", request.seq),
		time: resolveRange("time", request.time),
		limit
	};
}
/**
* Compile session-level SQL predicates over the index's `sessions AS s`, using `json_each(?)`
* for arbitrary-size ID/path lists so large archive sets never exceed SQLite's variable limit.
* @param spec - resolved cross-session query.
* @returns SQL predicate fragment and ordered bind values.
*/
function compileSessionPredicate(spec) {
	if (!spec.searchTitle && spec.eventFields.length === 0) return {
		sql: "0",
		params: [],
		impossible: true
	};
	if (spec.workspacePaths !== void 0 && spec.workspacePaths.length === 0) return {
		sql: "0",
		params: [],
		impossible: true
	};
	if (spec.includeSessionIds !== void 0 && spec.includeSessionIds.length === 0) return {
		sql: "0",
		params: [],
		impossible: true
	};
	if (spec.origins !== void 0 && spec.origins.length === 0) return {
		sql: "0",
		params: [],
		impossible: true
	};
	if (spec.parentSessions !== void 0 && spec.parentSessions.length === 0) return {
		sql: "0",
		params: [],
		impossible: true
	};
	if (spec.createdAt?.from !== void 0 && spec.createdAt.to !== void 0 && spec.createdAt.from > spec.createdAt.to) return {
		sql: "0",
		params: [],
		impossible: true
	};
	const clauses = [];
	const params = [];
	if (spec.workspacePaths !== void 0) {
		clauses.push("s.cwd IN (SELECT value FROM json_each(?))");
		params.push(JSON.stringify(spec.workspacePaths));
	}
	if (spec.requireCwd) clauses.push("s.cwd IS NOT NULL");
	if (spec.includeSessionIds !== void 0) {
		clauses.push("s.session_id IN (SELECT value FROM json_each(?))");
		params.push(JSON.stringify(spec.includeSessionIds));
	}
	if (spec.excludeSessionIds !== void 0 && spec.excludeSessionIds.length > 0) {
		clauses.push("s.session_id NOT IN (SELECT value FROM json_each(?))");
		params.push(JSON.stringify(spec.excludeSessionIds));
	}
	if (spec.origins !== void 0) addNullableJsonList(clauses, params, "s.origin", spec.origins);
	if (spec.parentSessions !== void 0) addNullableJsonList(clauses, params, "s.parent_session", spec.parentSessions);
	if (spec.createdAt?.from !== void 0) {
		clauses.push("s.created_at >= ?");
		params.push(spec.createdAt.from);
	}
	if (spec.createdAt?.to !== void 0) {
		clauses.push("s.created_at <= ?");
		params.push(spec.createdAt.to);
	}
	return {
		sql: clauses.length === 0 ? "1" : clauses.join(" AND "),
		params,
		impossible: false
	};
}
function addNullableJsonList(clauses, params, column, values) {
	const nonNull = values.filter((v) => v !== null);
	const parts = [];
	if (nonNull.length > 0) {
		parts.push(`${column} IN (SELECT value FROM json_each(?))`);
		params.push(JSON.stringify(nonNull));
	}
	if (values.includes(null)) parts.push(`${column} IS NULL`);
	clauses.push(`(${parts.join(" OR ")})`);
}
//#endregion
//#region lib/types/writer.js
/**
* Index writes: Session headers, history paths, docs with
* their trigram postings, and each Session's latest title. Every method runs
* synchronously inside the caller's transaction.
* @module @deepseek-ai/dsh-session-search-sqlite/writer
*/
/**
* Stored code of a field in `docs.field`; titles carry no postings.
* @param field - searchable field.
* @returns its stored code.
*/
function fieldCode(field) {
	switch (field) {
		case "title": return 0;
		case "prompt": return 1;
		case "response": return 2;
		case "thinking": return 3;
		case "tool-call": return 4;
		case "tool-result": return 5;
		/* v8 ignore next 2 -- closed SessionSearchField union exhaustiveness guard */
		default: return assertNever(field, "session search field");
	}
}
const FIELDS_BY_CODE = [
	"title",
	"prompt",
	"response",
	"thinking",
	"tool-call",
	"tool-result"
];
/**
* Read a stored field code back.
* @param code - `docs.field` value.
* @returns the field.
* @throws {SessionSearchError} `SESSION_SEARCH_INDEX_FAILED` for a code no field stores.
*/
function fieldOfCode(code) {
	const field = FIELDS_BY_CODE[code];
	if (field === void 0) throw new SessionSearchError(`unknown field code ${code} in the session search index`, "SESSION_SEARCH_INDEX_FAILED");
	return field;
}
/** Index writer bound to one open search database. */
var IndexWriter = class {
	db;
	sql;
	folder;
	compressFromBytes;
	constructor(db, sql, folder, compressFromBytes) {
		this.db = db;
		this.sql = sql;
		this.folder = folder;
		this.compressFromBytes = compressFromBytes;
	}
	/**
	* Record a Session's header once; later calls keep the first header.
	* @param header - immutable header facts.
	* @returns the Session's key.
	*/
	addSession(header) {
		runStatement(this.sql.prepare(this.db, "index/add-session"), header.sessionId, header.cwd, header.createdAt, header.origin, header.parentSession);
		return readRow(this.sql.prepare(this.db, "index/session-key").get(header.sessionId), { session_key: "int" }).session_key;
	}
	/**
	* Record where a Session's history lives and derive its title from it.
	* @param sessionKey - the Session.
	* @param paths - owners and exclusive sequence ends of its history.
	*/
	setPaths(sessionKey, paths) {
		const insert = this.sql.prepare(this.db, "index/write-path");
		for (const path of paths) runStatement(insert, path.owner, sessionKey, path.endSeq);
		this.refreshTitle(sessionKey);
	}
	/**
	* Read a Session's history paths.
	* @param sessionKey - the Session.
	* @returns its paths.
	*/
	paths(sessionKey) {
		return readRows(this.sql.prepare(this.db, "index/session-paths").all(sessionKey), {
			owner: "int",
			end_seq: "int"
		}).map((row) => ({
			owner: row.owner,
			endSeq: row.end_seq
		}));
	}
	/**
	* Index the fields of one event. A title updates every Session whose history
	* includes the event and has no later title.
	* @param owner - history owner the event belongs to.
	* @param seq - event sequence within that history.
	* @param time - event time in epoch milliseconds.
	* @param fields - extracted fields.
	* @returns whether any doc was written.
	*/
	addEvent(owner, seq, time, fields) {
		for (const { field, text } of fields) {
			const stored = field === "title" ? text : encodeStoredText(text, this.compressFromBytes);
			const docId = this.insertDoc(owner, seq, time, fieldCode(field), stored, text);
			if (field === "title") runStatement(this.sql.prepare(this.db, "index/update-titles"), docId, owner, seq, seq);
		}
		return fields.length > 0;
	}
	/**
	* Remove an owner's docs in a sequence range and re-derive the titles that pointed at them.
	* @param owner - history owner.
	* @param fromSeq - first removed sequence.
	* @param endSeq - exclusive end, or the rest of the owner when omitted.
	*/
	removeDocs(owner, fromSeq, endSeq = Number.MAX_SAFE_INTEGER) {
		const removed = readRows(this.sql.prepare(this.db, "index/removed-docs").all(owner, fromSeq, endSeq), {
			doc_id: "int",
			field: "int"
		});
		const deletePosting = this.sql.prepare(this.db, "index/delete-trigrams");
		const deleteGrams = this.sql.prepare(this.db, "index/delete-bigrams");
		for (const row of removed) {
			if (row.field === 0) continue;
			runStatement(deletePosting, row.doc_id);
			runStatement(deleteGrams, row.doc_id);
		}
		runStatement(this.sql.prepare(this.db, "index/delete-docs"), owner, fromSeq, endSeq);
		const affected = readRows(this.sql.prepare(this.db, "index/affected-sessions").all(owner), { session_key: "int" });
		for (const { session_key: sessionKey } of affected) this.refreshTitle(sessionKey);
	}
	/**
	* Forget a Session: its header, paths, title, and the docs it owns. Each other Session whose history
	* includes those docs, such as a fork, first receives its own copy of the part it includes.
	* @param sessionKey - the Session, which is also the owner of its own docs.
	*/
	removeSession(sessionKey) {
		const sharing = readRows(this.sql.prepare(this.db, "index/sharing-sessions").all(sessionKey, sessionKey), {
			session_key: "int",
			end_seq: "int"
		});
		for (const path of sharing) this.copyDocs(sessionKey, path.session_key, path.end_seq);
		runStatement(this.sql.prepare(this.db, "index/delete-paths"), sessionKey);
		this.removeDocs(sessionKey, 0);
		for (const table of [
			"paths",
			"titles",
			"stored_sessions",
			"sessions"
		]) runStatement(this.db.prepare(this.sql.text("index/remove-session-row").replaceAll("{{table}}", table)), sessionKey);
		for (const path of sharing) this.refreshTitle(path.session_key);
	}
	/** Point a Session at its latest title doc along its paths. */
	refreshTitle(sessionKey) {
		const latest = readRow(this.sql.prepare(this.db, "index/latest-title").get(sessionKey), { doc_id: "int" });
		if (latest === void 0) runStatement(this.sql.prepare(this.db, "index/delete-title"), sessionKey);
		else runStatement(this.sql.prepare(this.db, "index/write-title"), sessionKey, latest.doc_id);
	}
	/**
	* Copy an owner's docs below `endSeq` to a Session that shares them, as docs the Session owns.
	* Events its history already holds through its other paths are skipped.
	*/
	copyDocs(owner, sessionKey, endSeq) {
		const rows = readRows(this.sql.prepare(this.db, "index/inherited-docs").all(owner, endSeq, sessionKey, owner), {
			seq: "int",
			time: "int",
			field: "int",
			text: "payload"
		});
		for (const row of rows) this.insertDoc(sessionKey, row.seq, row.time, row.field, row.text, decodeStoredText(row.text));
	}
	/**
	* Store one doc and, unless it is a title, its postings.
	* @returns the doc's id.
	*/
	insertDoc(owner, seq, time, field, stored, text) {
		const docId = Number(runStatement(this.sql.prepare(this.db, "index/add-doc"), owner, seq, time, field, stored).lastInsertRowid);
		if (field !== fieldCode("title")) {
			const folded = this.folder.foldText(text);
			runStatement(this.sql.prepare(this.db, "index/add-trigrams"), docId, folded);
			const grams = cjkGrams(folded);
			if (grams !== "") runStatement(this.sql.prepare(this.db, "index/add-bigrams"), docId, grams);
		}
		return docId;
	}
};
//#endregion
//#region lib/types/searcher.js
/**
* Ranked reads over the index. Trigram postings narrow candidates for terms of
* three or more code points; every candidate is verified against its stored
* text, and queries made only of shorter terms scan stored text newest first.
* Candidates are taken newest first, so a query that runs while the index is
* still being built answers from the recent history the build already holds.
* @module @deepseek-ai/dsh-session-search-sqlite/searcher
*/
const MATCH_ROW = {
	...SESSION_ROW,
	doc_id: "int",
	seq: "int",
	time: "int",
	field: "int",
	score: "real"
};
function rangeClauses(column, range, params) {
	const clauses = [];
	if (range?.from !== void 0) {
		clauses.push(`${column} >= ?`);
		params.push(range.from);
	}
	if (range?.to !== void 0) {
		clauses.push(`${column} <= ?`);
		params.push(range.to);
	}
	return clauses;
}
function where(clauses) {
	return clauses.map((clause) => ` AND ${clause}`).join("");
}
/** Above every stored text, where a newest-first scan starts. */
const BELOW_EVERYTHING = {
	time: Number.MAX_SAFE_INTEGER,
	doc_id: Number.MAX_SAFE_INTEGER
};
function postingsQuery(query) {
	if (query.trigrams !== void 0) return {
		table: "docs_fts",
		match: query.trigrams
	};
	return query.cjk === void 0 ? void 0 : {
		table: "cjk_fts",
		match: query.cjk
	};
}
function better(left, right) {
	return left.score > right.score || left.score === right.score && left.time > right.time;
}
function rank(left, right) {
	return right.best.score - left.best.score || right.best.time - left.best.time || left.session.session_key - right.session.session_key;
}
/** Executes ranked reads; owns no transaction and never writes. */
var SessionSearcher = class {
	db;
	sql;
	config;
	folder;
	query;
	weightByCode;
	constructor(db, sql, config, folder) {
		this.db = db;
		this.sql = sql;
		this.config = config;
		this.folder = folder;
		const { title, prompt, response, thinking, toolCall, toolResult } = config.weights;
		this.weightByCode = [
			title,
			prompt,
			response,
			thinking,
			toolCall,
			toolResult
		];
		db.function("search_score", { deterministic: false }, (text, field) => this.score(text, Number(field)));
	}
	/**
	* Search across Sessions, yielding newly ranked Sessions in batches.
	* @param spec - resolved request.
	* @param query - compiled query.
	* @param predicate - compiled Session predicate.
	* @param preferContent - show a verified body match even when the title ranks higher.
	* @returns a generator of hit batches whose return value says whether more Sessions match.
	*/
	*sessions(spec, query, predicate, preferContent = false) {
		const found = /* @__PURE__ */ new Map();
		if (spec.searchTitle) for (const row of this.bound(query, () => this.titleMatches(spec, predicate))) this.collect(found, row);
		if (spec.eventFields.length === 0) return yield* this.ranked(found, query, spec.limit);
		const postings = postingsQuery(query);
		if (postings !== void 0) {
			const { candidateLimit, candidateDepth } = this.config;
			const sql = this.sql.text("search/postings").replaceAll("{{table}}", postings.table);
			const candidates = this.db.prepare(sql).iterate(postings.match, candidateDepth);
			const batch = [];
			const verify = () => {
				const rows = this.bound(query, () => this.verify(spec, predicate, batch));
				for (const row of rows) this.collect(found, row, preferContent);
				batch.length = 0;
			};
			for (const candidate of candidates) {
				batch.push(readOne(candidate, { doc_id: "int" }).doc_id);
				if (batch.length < candidateLimit) continue;
				verify();
				if (found.size > spec.limit) break;
			}
			if (batch.length > 0) verify();
			return yield* this.ranked(found, query, spec.limit);
		}
		let below = BELOW_EVERYTHING;
		const emitted = /* @__PURE__ */ new Set();
		for (let scanned = 0; scanned < this.config.candidateDepth; scanned += this.config.candidateWindow) {
			const size = Math.min(this.config.candidateWindow, this.config.candidateDepth - scanned);
			const window = this.bound(query, () => this.scannedMatches(spec, predicate, below, size));
			below = window.below;
			for (const row of window.rows) if (!emitted.has(row.session_key)) this.collect(found, row, preferContent);
			const fresh = [...found.values()].sort(rank);
			found.clear();
			const batch = fresh.slice(0, spec.limit - emitted.size);
			for (const entry of batch) emitted.add(entry.session.session_key);
			if (batch.length > 0) yield batch.map((entry) => this.hit(entry, query));
			if (fresh.length > batch.length) return true;
			if (window.exhausted) return false;
		}
		return false;
	}
	/**
	* Read the header facts of one indexed Session.
	* @param sessionId - target Session.
	* @returns the Session row, or `undefined` when it is not indexed.
	*/
	session(sessionId) {
		return readRow(this.sql.prepare(this.db, "search/header").get(sessionId), SESSION_ROW);
	}
	/**
	* Rank matches inside one Session.
	* @param spec - resolved single-Session request.
	* @param query - compiled query.
	* @param sessionKey - the Session's key.
	* @returns up to `limit + 1` ranked hits.
	*/
	withinSession(spec, query, sessionKey) {
		const fields = [...spec.searchTitle ? [fieldCode("title")] : [], ...spec.eventFields.map(fieldCode)];
		const params = [sessionKey, JSON.stringify(fields)];
		const clauses = [...rangeClauses("d.seq", spec.seq, params), ...rangeClauses("d.time", spec.time, params)];
		const postings = postingsQuery(query);
		if (postings !== void 0) {
			clauses.push(this.sql.text("search/within-postings").replaceAll("{{table}}", postings.table).trim());
			params.push(postings.match);
		}
		params.push(spec.limit + 1);
		const sql = this.sql.text("search/within").replace("/*ranges*/", where(clauses));
		return this.bound(query, () => readRows(this.db.prepare(sql).all(...params), {
			doc_id: "int",
			seq: "int",
			time: "int",
			field: "int",
			text: "payload",
			score: "real"
		})).map((row) => ({
			seq: SessionSeq(row.seq),
			time: row.time,
			field: fieldOfCode(row.field),
			...buildExcerpt(decodeStoredText(row.text), query.terms, this.config.snippetChars, this.folder)
		}));
	}
	score(text, field) {
		const match = matchText(decodeStoredText(text), this.query.terms, this.folder);
		return match === void 0 ? -1 : matchScore(match) * this.weightByCode[field];
	}
	/** Run one statement with the query bound for {@link score}. */
	bound(query, run) {
		this.query = query;
		try {
			return run();
		} finally {
			this.query = void 0;
		}
	}
	titleMatches(spec, predicate) {
		const params = [...predicate.params];
		const clauses = [...rangeClauses("d.time", spec.eventTime, params), ...rangeClauses("d.seq", spec.eventSeq, params)];
		const sql = this.sql.text("search/titles").replace("/*ranges*/", where(clauses)).replace("/*sessions*/", predicate.sql);
		return readRows(this.db.prepare(sql).all(...params), MATCH_ROW);
	}
	/** Score the given texts against the bound query and join each match to the Sessions whose history holds it. */
	verify(spec, predicate, docIds) {
		const params = [JSON.stringify(docIds), JSON.stringify(spec.eventFields.map(fieldCode))];
		const clauses = [...rangeClauses("d.time", spec.eventTime, params), ...rangeClauses("d.seq", spec.eventSeq, params)];
		params.push(...predicate.params);
		const sql = this.sql.text("search/verify").replace("/*ranges*/", where(clauses)).replace("/*sessions*/", predicate.sql);
		return readRows(this.db.prepare(sql).all(...params), MATCH_ROW);
	}
	scannedMatches(spec, predicate, below, size) {
		const window = readRows(this.sql.prepare(this.db, "search/recent").all(below.time, below.doc_id, size), {
			doc_id: "int",
			time: "int"
		});
		const last = window.at(-1);
		return {
			rows: last ? this.verify(spec, predicate, window.map((row) => row.doc_id)) : [],
			exhausted: window.length < size,
			below: last ?? below
		};
	}
	collect(found, row, content = false) {
		const entry = found.get(row.session_key);
		if (entry === void 0) found.set(row.session_key, {
			session: row,
			best: row
		});
		else {
			if (better(row, entry.best)) entry.best = row;
			if (content && entry.best.field === 0 && (entry.content === void 0 || better(row, entry.content))) entry.content = row;
		}
	}
	/** Send the best `limit` Sessions; the return value says whether another matching Session was found. */
	*ranked(found, query, limit) {
		const ranked = [...found.values()].sort(rank);
		if (ranked.length > 0) yield ranked.slice(0, limit).map((entry) => this.hit(entry, query));
		return ranked.length > limit;
	}
	hit(entry, query) {
		const { session } = entry;
		const best = entry.best.field === 0 ? entry.content ?? entry.best : entry.best;
		const texts = readRows(this.sql.prepare(this.db, "search/excerpt").all(best.doc_id, session.session_key), {
			doc_id: "int",
			text: "payload"
		}).map((row) => decodeStoredText(row.text));
		const bestText = texts[0];
		const title = texts[1];
		return {
			sessionId: SessionId(session.session_id),
			...title === void 0 ? {} : { title },
			...session.cwd === null ? {} : { cwd: session.cwd },
			createdAt: session.created_at,
			...session.parent_session === null ? {} : { parentSession: SessionId(session.parent_session) },
			match: {
				field: fieldOfCode(best.field),
				seq: SessionSeq(best.seq),
				time: best.time,
				...buildExcerpt(bestText, query.terms, this.config.snippetChars, this.folder)
			}
		};
	}
};
//#endregion
//#region lib/types/extract.js
/**
* Semantic field extraction from Session event payloads.
* @module @deepseek-ai/dsh-session-search-sqlite/extract
*/
/** Event types that carry searchable text. */
const INDEXED_EVENT_TYPES = [
	"session/title",
	"user/message",
	"assistant/message",
	"tool/call",
	"tool/result"
];
/**
* Event types whose fields the configuration indexes: `tool/result` only when tool results are indexed.
* @param config - field switches.
* @returns the event types whose live events the source buffers.
*/
function indexedEventTypes(config) {
	return INDEXED_EVENT_TYPES.filter((type) => type !== "tool/result" || config.indexToolResults);
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/**
* Truncate a string to at most `maxBytes` UTF-8 bytes on a valid Unicode scalar boundary.
* @param text - input string.
* @param maxBytes - byte ceiling (`0` keeps the complete string).
* @returns bounded string.
*/
function truncateUtf8(text, maxBytes) {
	if (maxBytes <= 0 || Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	let used = 0;
	let end = 0;
	for (const ch of text) {
		const bytes = Buffer.byteLength(ch, "utf8");
		if (used + bytes > maxBytes) break;
		used += bytes;
		end += ch.length;
	}
	return text.slice(0, end);
}
/**
* Extract the searchable fields of one decoded event payload as stored text.
*
* Only `session/title`, `user/message` from the user (`source.kind` `user`, not
* harness-injected context), `assistant/message` (`text` and, when configured,
* `reasoning` blocks), `tool/call`, and, when configured, `tool/result` contribute text.
* @param type - Session event type.
* @param data - decoded JSON event payload.
* @param config - field switches and byte caps.
* @returns non-empty fields in field order.
*/
function extractEventFields(type, data, config) {
	if (!isRecord(data)) return [];
	switch (type) {
		case "session/title": return stored("title", typeof data.title === "string" ? data.title : "", 0);
		case "user/message":
			if (!isRecord(data.source) || data.source.kind !== "user") return [];
			return stored("prompt", textBlocks(data.content, "text").join("\n"), config.maxMessageBytes);
		case "assistant/message": {
			const content = isRecord(data.message) ? data.message.content : void 0;
			return [...stored("response", textBlocks(content, "text").join("\n"), config.maxMessageBytes), ...config.indexThinking ? stored("thinking", textBlocks(content, "reasoning").join("\n"), config.maxMessageBytes) : []];
		}
		case "tool/call": return stored("tool-call", [typeof data.name === "string" ? data.name.trim() : "", typeof data.arguments === "string" ? truncateUtf8(data.arguments.trim(), config.maxToolCallBytes) : ""].filter(Boolean).join("\n"), 0);
		case "tool/result": {
			if (!config.indexToolResults) return [];
			const parts = textBlocks(isRecord(data.message) ? data.message.content : void 0, "text");
			if (isRecord(data.error)) {
				for (const value of [data.error.code, data.error.reason]) if (typeof value === "string" && value.trim() !== "") parts.push(value.trim());
			}
			return stored("tool-result", parts.join("\n"), config.maxToolResultBytes);
		}
		default: return [];
	}
}
function textBlocks(content, kind) {
	if (!Array.isArray(content)) return [];
	return content.flatMap((block) => isRecord(block) && block.type === kind && typeof block.text === "string" && block.text.trim() !== "" ? [block.text.trim()] : []);
}
function stored(field, raw, maxBytes) {
	const text = cleanText(truncateUtf8(raw, maxBytes));
	return text === "" ? [] : [{
		field,
		text
	}];
}
//#endregion
//#region lib/types/source-persistence.js
/**
* Index source over `ctx.sessionPersistence`, which works with any persistence
* provider, including the default JSONL one. Live Sessions of this process are
* indexed from their events as they are appended; other Sessions are read
* through read handles when their persistence revision changes. Processes on one
* host may share the index: live progress names the instance that wrote it, and
* another process keeps that progress while the instance runs.
* @module @deepseek-ai/dsh-session-search-sqlite/source-persistence
*/
/** Exclusive end of a Session's own history. */
const OPEN_END = Number.MAX_SAFE_INTEGER;
const STATE_ROW = {
	session_key: "int",
	revision: "text?",
	stored_count: "int",
	prefix_hash: "text",
	header_hash: "text",
	indexed_count: "int",
	inherited: "int",
	live_writer: "text?"
};
/**
* Indexes Sessions read through `ctx.sessionPersistence` and live Session events. The provider runs one
* `update` at a time; `ensure` may run while an update waits between its writes, so each write commits whole.
*/
var PersistenceSource = class {
	extraction;
	options;
	sql;
	live = /* @__PURE__ */ new Map();
	/** Only buffers with unflushed events participate in update work. */
	dirty = /* @__PURE__ */ new Map();
	/** Seeded creations, direct persistence writes, and disposed live Sessions reconciled by point `stat` on the next update. */
	dropped = /* @__PURE__ */ new Set();
	/** Sessions the persistence service does not store; their live events are ignored. */
	unstored = /* @__PURE__ */ new Set();
	/** Unreadable revisions wait for a revision change or a targeted read. */
	failed = /* @__PURE__ */ new Map();
	/** Membership and outstanding revisions from discovery, maintained by point reads between listings. */
	known = /* @__PURE__ */ new Set();
	outstanding = /* @__PURE__ */ new Set();
	/** Point reads made while a listing runs, and whether each found the Session stored; they are newer than its snapshot. */
	readDuringListing = /* @__PURE__ */ new Map();
	/** Event types whose fields the index keeps; live events of other types are not buffered. */
	indexedTypes;
	/** Identity recorded on the live progress this instance writes and in the `writers` table while it runs. */
	instance = randomUUID();
	index;
	listingFailed = false;
	listedAt;
	listing;
	activeSearchRefreshMs;
	maxLiveBufferEvents;
	/** Sessions a listing found, newest first, that the build has not read yet. */
	pending = [];
	/**
	* The stored log of a Session indexed in part and the hash of its indexed prefix, kept so the next slice continues
	* it without reading or hashing that prefix again.
	*/
	partial;
	/** Settles after the last queued Session read or flush; they run one at a time. */
	queue = Promise.resolve();
	constructor(extraction, options) {
		this.extraction = extraction;
		this.options = options;
		this.indexedTypes = new Set(indexedEventTypes(extraction));
		this.sql = options.sql;
		this.activeSearchRefreshMs = options.activeSearchRefreshMs;
		this.maxLiveBufferEvents = options.maxLiveBufferEvents;
	}
	/**
	* Bind the open index; until then live events only buffer.
	* @param db - open index.
	* @param writer - its writer.
	*/
	attach(db, writer) {
		this.cancelListing();
		this.index = {
			db,
			writer
		};
		this.listedAt = void 0;
		this.listingFailed = false;
		this.pending = [];
		this.partial = void 0;
		this.known.clear();
		this.outstanding.clear();
		this.failed.clear();
		this.unstored.clear();
	}
	/**
	* Record a newly announced Session that already carries seed or fork history (such as a fork or chat import)
	* so the next update indexes it by point `stat` without listing the whole store. Blank Sessions wait for their
	* first `session/event`.
	* @param session - the announced Session.
	*/
	created(session) {
		if (this.unstored.has(session.id) || session.seq === 0) return;
		this.dropped.add(session.id);
	}
	/**
	* Record one or more durable persistence writes, restorations, or removals so non-live Sessions
	* (such as background migrations, direct handle writes, or deletions) reconcile by point `stat`.
	* @param sessionIds - coalesced stored Session identities.
	*/
	flushed(sessionIds) {
		for (const sessionId of sessionIds) {
			this.unstored.delete(sessionId);
			if (!this.live.has(sessionId)) this.dropped.add(sessionId);
		}
	}
	/**
	* Buffer one appended live event.
	* @param session - the live Session.
	* @param event - the appended event.
	*/
	observe(session, event) {
		if (this.unstored.has(session.id)) return;
		this.dropped.delete(session.id);
		const buffer = this.buffer(session.id);
		if (buffer.first === void 0 || event.seq !== buffer.through + 1) {
			buffer.first = event.seq;
			buffer.events = [];
		}
		this.dirty.set(session.id, buffer);
		buffer.waiting = false;
		buffer.through = event.seq;
		if (this.indexedTypes.has(event.type)) buffer.events.push(event);
		if (buffer.events.length > this.maxLiveBufferEvents) {
			buffer.events = [];
			buffer.first = event.seq + 1;
		}
	}
	/**
	* Drop a disposed live Session's buffer and queue a point `stat` reconciliation on the next update,
	* so unpersisted tails and final revisions settle without a full listing.
	* @param session - the disposed Session.
	*/
	disposed(session) {
		this.dirty.delete(session.id);
		if (this.live.delete(session.id)) this.dropped.add(session.id);
	}
	/**
	* Index one bounded slice of the outstanding work, newest Sessions first, so a
	* query that runs before the build finishes still finds recent text.
	* @param stopped - reports that the provider closed or replaced the index, so work ends before its next write.
	* @param activeSearch - whether a caller is actively searching right now, allowing opportunistic out-of-band discovery.
	* @returns what remains outstanding; a stopped update reports neither idle nor complete.
	*/
	async update(stopped, activeSearch = false) {
		this.options.persistence.drainFlushed();
		const budget = {
			ms: this.options.buildSliceMs,
			spent: false
		};
		await this.flush(stopped);
		await this.readDropped(stopped, budget);
		const interval = activeSearch && this.activeSearchRefreshMs > 0 && !this.hasPendingWork() ? Math.min(this.options.refreshIntervalMs, this.activeSearchRefreshMs) : this.options.refreshIntervalMs;
		if (this.listedAt === void 0) await this.list(stopped);
		else if (this.options.now() - this.listedAt >= interval) this.list(stopped).catch((error) => {
			this.listingFailed = true;
			this.options.logger.warn(`session search could not list stored Sessions: ${errorMessage(error)}`);
		});
		await this.buildSlice(stopped, budget);
		const buffers = [...this.dirty.values()];
		const idle = !stopped() && !this.hasPendingWork() && this.dropped.size === 0 && buffers.every((buffer) => buffer.waiting);
		const complete = idle && this.listing === void 0 && !this.listingFailed && this.failed.size === 0 && buffers.length === 0;
		if (complete) return {
			idle,
			complete
		};
		if (this.listingFailed) return {
			idle,
			complete,
			progress: { state: "failed" }
		};
		if (this.listing || this.dropped.size || buffers.length) return {
			idle,
			complete,
			progress: { state: "indexing" }
		};
		const total = this.known.size;
		const counts = {
			indexed: total - this.outstanding.size,
			total
		};
		return {
			idle,
			complete,
			progress: {
				state: idle ? "failed" : "indexing",
				counts
			}
		};
	}
	/**
	* Index the events of one Session that a single-Session query names and the index lacks, such as
	* events the background build has not reached yet, so the query can read its whole history.
	* @param sessionId - the Session to index.
	* @returns whether the index now holds the Session's whole stored history; `false`
	*   while some of its events cannot be read yet.
	*/
	ensure(sessionId) {
		const id = sessionId;
		return this.exclusive(async () => {
			this.options.persistence.drainFlushed();
			this.dropped.delete(id);
			const buffer = this.live.get(id);
			if (buffer?.first !== void 0) return this.flushBuffer(id, buffer);
			const state = this.state(id);
			if (buffer !== void 0 && state?.live_writer === this.instance) return true;
			const snapshot = await this.fromStore((persistence) => persistence.stat(id));
			if (snapshot === void 0) this.forget(id, state);
			else if (this.storedChanged(snapshot, state)) await this.readWhole(snapshot.header, snapshot.revision);
			return true;
		});
	}
	/** Interrupt discovery without releasing the connection used by an in-flight write. */
	cancelListing() {
		this.listing?.abort.abort();
	}
	/** Release the bound index and stop a running listing. */
	close() {
		this.cancelListing();
		this.index = void 0;
	}
	/**
	* Wait for a running listing to finish.
	* @returns resolves when no listing runs.
	*/
	async settled() {
		try {
			await this.listing?.promise;
		} catch (_listingFailed) {}
	}
	buffer(id) {
		let buffer = this.live.get(id);
		if (buffer === void 0) {
			buffer = {
				first: void 0,
				waiting: false,
				through: -1,
				events: []
			};
			this.live.set(id, buffer);
		}
		return buffer;
	}
	/** The open index; the provider closes it only after every update and listing settled. */
	bound() {
		return this.index;
	}
	/**
	* Run one read of the Session store, reporting its failure as `SESSION_SEARCH_SOURCE_UNAVAILABLE`.
	* @param read - reads through the bound persistence service.
	* @returns what the read returned.
	*/
	async fromStore(read) {
		try {
			return await read(this.options.persistence);
		} catch (error) {
			throw new SessionSearchError(`the Session store could not be read: ${errorMessage(error)}`, "SESSION_SEARCH_SOURCE_UNAVAILABLE", { cause: error });
		}
	}
	/** Run one Session read or flush after those queued before it, so none applies progress another already replaced. */
	exclusive(work) {
		const run = this.queue.then(work);
		this.queue = Promise.allSettled([run]);
		return run;
	}
	state(sessionId) {
		return readRow(this.sql.prepare(this.bound().db, "persistence/session-state").get(sessionId), STATE_ROW);
	}
	forget(id, state = this.state(id)) {
		if (state !== void 0) {
			const { db, writer } = this.bound();
			transaction(db, () => {
				writer.removeSession(state.session_key);
			});
		}
		this.pointRead(id, false);
		if (this.partial?.id === id) this.partial = void 0;
		this.known.delete(id);
		this.outstanding.delete(id);
		this.failed.delete(id);
	}
	/** Record a point read that a running listing's older snapshot must not override. */
	pointRead(id, stored) {
		if (this.listing !== void 0) this.readDuringListing.set(id, stored);
	}
	/**
	* Report whether live progress belongs to another instance that still runs, so its events may be ahead of
	* the stored log only because that process has not persisted them yet. Its process is checked on this host.
	*/
	writerRuns(instance) {
		if (instance === null || instance === this.instance) return false;
		const writer = readRow(this.sql.prepare(this.bound().db, "db/writer-pid").get(instance), { pid: "int" });
		return writer !== void 0 && processRuns(writer.pid);
	}
	/** Index buffered live events, reading a Session from persistence first when the index lacks its earlier events. */
	async flush(stopped) {
		for (const [id, buffer] of [...this.dirty]) {
			if (stopped()) return;
			await this.exclusive(async () => {
				if (this.dirty.get(id) === buffer) await this.flushBuffer(id, buffer);
			});
		}
	}
	/** Reconcile seeded, directly stored, or disposed Sessions by point `stat`, indexing within the remaining slice time. */
	async readDropped(stopped, budget) {
		const ids = [];
		for (const id of this.dropped) {
			ids.push(id);
			if (ids.length >= this.options.buildSessions) break;
		}
		for (const id of ids) {
			if (stopped() || budget.spent) return;
			await this.exclusive(async () => {
				if (!this.dropped.delete(id)) return;
				try {
					const snapshot = await this.fromStore((persistence) => persistence.stat(id));
					if (snapshot === void 0) this.forget(id);
					else if (!await this.readListed(snapshot, budget)) this.dropped.add(id);
				} catch (error) {
					this.dropped.add(id);
					throw error;
				}
			});
		}
	}
	/**
	* Index one live buffer, first reading the events the index lacks from persistence. Progress another
	* process left is checked against the stored log before applying new live events.
	* @returns whether the buffer applied; it stays until persistence holds the events before it.
	*/
	async flushBuffer(id, buffer) {
		const current = this.state(id);
		const state = current?.live_writer === this.instance && buffer.first <= current.indexed_count ? current : await this.readMissing(id);
		if (state === void 0 || buffer.first > state.indexed_count) {
			buffer.waiting = true;
			return false;
		}
		const { db, writer } = this.bound();
		transaction(db, () => {
			for (const event of buffer.events) {
				if (event.seq < state.indexed_count) continue;
				writer.addEvent(state.session_key, event.seq, event.time, extractEventFields(event.type, event.data, this.extraction));
			}
			runStatement(this.sql.prepare(db, "persistence/record-live"), buffer.through + 1, this.instance, state.session_key);
		});
		if (this.dirty.get(id) === buffer) this.dirty.delete(id);
		buffer.first = void 0;
		buffer.events = [];
		return true;
	}
	/**
	* Read a live Session's stored history. While persistence has not yet written the
	* events between the index and the buffer, the buffer waits for a later flush.
	* @returns the confirmed progress, or `undefined` for a Session the store does not hold or could not read; an
	*   unreadable Session is skipped like one in a listing, so it fails no query.
	*/
	async readMissing(id) {
		const snapshot = await this.fromStore((persistence) => persistence.stat(id));
		if (snapshot === void 0) {
			this.forget(id);
			this.unstored.add(id);
			this.dirty.delete(id);
			this.live.delete(id);
			return;
		}
		const state = this.state(id);
		if (!this.storedChanged(snapshot, state)) return state;
		if (this.failed.get(id) === snapshot.revision) return void 0;
		try {
			await this.readWhole(snapshot.header, snapshot.revision);
		} catch (error) {
			this.skipUnreadable(id, snapshot.revision, error);
			return;
		}
		return this.state(id);
	}
	/** List stored Sessions once at a time and read those whose revision changed. */
	list(stopped) {
		if (this.listing === void 0) {
			const abort = new AbortController();
			const promise = this.runList(stopped, abort.signal).finally(() => {
				this.listing = void 0;
				this.readDuringListing.clear();
			});
			this.listing = {
				promise,
				abort
			};
		}
		return this.listing.promise;
	}
	async runList(stopped, signal) {
		const started = this.options.now();
		let listed;
		try {
			listed = await this.fromStore((persistence) => persistence.list({ signal }));
		} catch (error) {
			if (stopped() || signal.aborted) return;
			throw error;
		}
		if (stopped()) return;
		this.options.persistence.drainFlushed();
		const touched = new Set([...this.dropped, ...this.readDuringListing.keys()]);
		this.known = new Set(listed.map((snapshot) => snapshot.header.id));
		for (const id of this.dropped) this.known.add(id);
		for (const [id, stored] of this.readDuringListing) if (stored) this.known.add(id);
		else this.known.delete(id);
		this.forgetAbsent(this.known, touched);
		this.listingFailed = false;
		this.pending = listed.filter((snapshot) => !touched.has(snapshot.header.id) && this.needsRead(snapshot)).sort((a, b) => a.header.createdAt - b.header.createdAt || a.header.id.localeCompare(b.header.id));
		this.outstanding = new Set(this.failed.keys());
		for (const snapshot of this.pending) this.outstanding.add(snapshot.header.id);
		this.listedAt = started;
		if (this.hasPendingWork()) this.options.onPending();
	}
	hasPendingWork() {
		return this.pending.length > 0;
	}
	/** Report whether a listed Session differs from what the index holds. */
	needsRead(snapshot) {
		const id = snapshot.header.id;
		if (this.live.has(id) || this.failed.get(id) === snapshot.revision) return false;
		return this.storedChanged(snapshot, this.state(id));
	}
	storedChanged(snapshot, state) {
		const changed = state?.revision !== snapshot.revision || state.live_writer !== null && !(state.live_writer === this.instance && this.live.has(snapshot.header.id)) && !this.writerRuns(state.live_writer);
		if (!changed) {
			this.failed.delete(snapshot.header.id);
			this.outstanding.delete(snapshot.header.id);
		}
		return changed;
	}
	/** Read the next slice of the newest-first build within the slice time, leaving the rest for the next update. */
	async buildSlice(stopped, budget) {
		let remaining = this.options.buildSessions;
		while (remaining > 0 && !budget.spent && this.pending.length > 0) {
			if (stopped()) return;
			const snapshot = this.pending.pop();
			if (!this.outstanding.has(snapshot.header.id)) continue;
			remaining -= 1;
			let whole;
			try {
				whole = await this.exclusive(() => this.readListed(snapshot, budget));
			} catch (error) {
				this.pending.push(snapshot);
				throw error;
			}
			if (!whole) this.pending.push(snapshot);
			await setImmediate();
		}
	}
	/**
	* Read one listed Session unless it went live or was read since the listing, indexing within the remaining slice
	* time and charging the time it took.
	* @returns whether nothing of the Session is left to index.
	*/
	async readListed(snapshot, budget) {
		if (!this.needsRead(snapshot)) return true;
		const id = snapshot.header.id;
		try {
			return await this.read(snapshot.header, snapshot.revision, budget);
		} catch (error) {
			this.skipUnreadable(id, snapshot.revision, error);
			return true;
		}
	}
	/**
	* Record a Session whose stored log could not be read as unindexed at that revision, so queries report incomplete
	* coverage instead of failing and the same revision is not read again.
	* @throws The error itself unless it is `SESSION_SEARCH_SOURCE_UNAVAILABLE`.
	*/
	skipUnreadable(id, revision, error) {
		if (!(error instanceof SessionSearchError) || error.code !== "SESSION_SEARCH_SOURCE_UNAVAILABLE") throw error;
		this.options.logger.warn(`session search skipped Session ${id}, which could not be read: ${errorMessage(error)}`);
		this.pointRead(id, true);
		this.known.add(id);
		this.outstanding.add(id);
		this.failed.set(id, revision);
	}
	/** Drop Sessions the store no longer lists, such as after the profile moved its Session root. */
	forgetAbsent(present, touched) {
		const { db, writer } = this.bound();
		const indexed = readRows(this.sql.prepare(db, "persistence/indexed-sessions").all(), {
			session_key: "int",
			session_id: "text"
		});
		for (const id of this.failed.keys()) if (!present.has(id)) this.failed.delete(id);
		const absent = indexed.filter((row) => !present.has(row.session_id) && !this.live.has(row.session_id) && !touched.has(row.session_id));
		if (absent.length > 0) transaction(db, () => {
			for (const row of absent) writer.removeSession(row.session_key);
		});
	}
	/**
	* Index one Session's whole stored history in transactions of about `buildSliceMs` each, yielding to the event
	* loop between them.
	* @param header - its stored header.
	* @param revision - the persistence revision read.
	*/
	async readWhole(header, revision) {
		while (!await this.read(header, revision, {
			ms: this.options.buildSliceMs,
			spent: false
		})) await setImmediate();
	}
	/**
	* Read one Session's stored history and index the events the index lacks, after the prefix an earlier call
	* indexed, in one transaction that stops once it took the time left in `budget`, after at least one event. A
	* Session indexed in part records no revision, so it reads as changed until a later call indexes the rest; that
	* call reuses the log this one read when the revision is the same.
	* @param header - its stored header.
	* @param revision - the persistence revision read.
	* @param budget - indexing time left; charged with the time the transaction took, and spent when it stopped early.
	* @returns whether the index now holds the whole log read.
	*/
	async read(header, revision, budget) {
		const kept = this.partial?.id === header.id && this.partial.revision === revision ? this.partial : void 0;
		const { inherited, events } = kept ?? await this.fromStore(async (persistence) => {
			const handle = await persistence.open(header.id, "read");
			let log;
			try {
				log = {
					inherited: handle.inheritedEventCount,
					events: (await handle.read()).events
				};
			} finally {
				await handle.close();
			}
			await setImmediate();
			return log;
		});
		const { db, writer } = this.bound();
		const result = transaction(db, () => {
			const started = this.options.now();
			let state = this.state(header.id);
			let indexed = state?.stored_count ?? 0;
			let hashed = Math.min(indexed, events.length);
			let hash = kept?.through === hashed ? kept.hash.copy() : this.hashEvents(events, 0, hashed);
			const headerHash = createHash("sha256").update(JSON.stringify([header, inherited])).digest("hex");
			const matches = state !== void 0 && indexed <= events.length && state.header_hash === headerHash && hash.copy().digest("hex") === state.prefix_hash;
			if (state !== void 0 && !matches) {
				writer.removeSession(state.session_key);
				state = void 0;
				indexed = 0;
				hashed = 0;
				hash = createHash("sha256");
			}
			const key = writer.addSession({
				sessionId: header.id,
				cwd: header.cwd ?? null,
				createdAt: header.createdAt,
				origin: header.origin ?? null,
				parentSession: header.parentSession ?? null
			});
			const start = state?.inherited ?? this.registerPaths(key, header, inherited, events);
			const live = state !== void 0 && state.indexed_count > events.length && this.writerRuns(state.live_writer) ? state : void 0;
			if (state !== void 0 && state.indexed_count > indexed) writer.removeDocs(key, indexed, live === void 0 ? void 0 : events.length);
			let end = Math.max(indexed, start);
			while (end < events.length) {
				const event = events[end];
				writer.addEvent(key, end, event.time, extractEventFields(event.type, event.data, this.extraction));
				end += 1;
				if (this.options.now() - started >= budget.ms) {
					budget.spent = true;
					break;
				}
			}
			const prefix = this.hashEvents(events, hashed, end, hash);
			const digest = prefix.copy().digest("hex");
			const whole = end === events.length;
			runStatement(this.sql.prepare(db, "persistence/record-revision"), key, whole ? revision : null, end, digest, headerHash, live?.indexed_count ?? end, start, live?.live_writer ?? null);
			budget.ms -= this.options.now() - started;
			return {
				whole,
				through: end,
				hash: prefix
			};
		});
		this.partial = result.whole ? void 0 : {
			id: header.id,
			revision,
			inherited,
			events,
			through: result.through,
			hash: result.hash
		};
		this.pointRead(header.id, true);
		this.known.add(header.id);
		if (result.whole) this.outstanding.delete(header.id);
		else this.outstanding.add(header.id);
		this.failed.delete(header.id);
		return result.whole;
	}
	/**
	* Share a fork prefix only when its events match the confirmed parent log at the fork point.
	* @returns the first sequence the Session owns.
	*/
	registerPaths(key, header, inherited, events) {
		const { writer } = this.bound();
		const paths = [{
			owner: key,
			endSeq: OPEN_END
		}];
		let start = 0;
		const parentId = header.parentSession;
		const parent = parentId === void 0 || inherited === 0 ? void 0 : this.state(parentId);
		if (parent !== void 0 && parent.stored_count === inherited && this.hashEvents(events, 0, inherited).digest("hex") === parent.prefix_hash) {
			for (const path of writer.paths(parent.session_key)) paths.push({
				owner: path.owner,
				endSeq: Math.min(path.endSeq, inherited)
			});
			start = inherited;
		}
		writer.setPaths(key, paths);
		return start;
	}
	/** Only searchable events affect the postings. The sequence binds their position in the journal. */
	hashEvents(events, from, end, hash = createHash("sha256")) {
		for (let seq = from; seq < end; seq += 1) {
			const event = events[seq];
			if (this.indexedTypes.has(event.type)) hash.update(JSON.stringify(event)).update("\n");
		}
		return hash;
	}
};
//#endregion
//#region lib/types/sql.js
/**
* Reader for packaged SQL resources under `resources/sql/`.
* @module @deepseek-ai/dsh-session-search-sqlite/sql
*/
/** Lazy per-instance SQL file cache. */
var SearchSqlFiles = class {
	cache = /* @__PURE__ */ new Map();
	statements = /* @__PURE__ */ new WeakMap();
	/**
	* Prepare a fixed statement once per connection. Templates with variable filters use text() instead.
	* @param db - owning connection.
	* @param name - packaged SQL file.
	* @returns reusable statement bound to this connection.
	*/
	prepare(db, name) {
		let entries = this.statements.get(db);
		if (!entries) {
			entries = /* @__PURE__ */ new Map();
			this.statements.set(db, entries);
		}
		let statement = entries.get(name);
		if (!statement) {
			statement = db.prepare(this.text(name));
			entries.set(name, statement);
		}
		return statement;
	}
	/**
	* Read one packaged SQL script on first request and cache its text.
	* @param name - packaged SQL resource identifier.
	* @returns SQL text.
	*/
	text(name) {
		const existing = this.cache.get(name);
		if (existing !== void 0) return existing;
		const loaded = readFileSync(fileURLToPath(new URL(`../resources/sql/${name}.sql`, import.meta.url)), "utf8");
		this.cache.set(name, loaded);
		return loaded;
	}
};
//#endregion
//#region lib/types/index.js
/**
* SQLite FTS5 provider of `ctx.sessionSearch`. It keeps a disposable trigram
* index in its own database file and fills it from Sessions read through
* `ctx.sessionPersistence`, so it works with any persistence provider. Queries match
* folded substrings, so CJK text, word fragments, numbers, and punctuation all match.
* @module @deepseek-ai/dsh-session-search-sqlite
*/
const FieldSchema = z.union([
	"title",
	"prompt",
	"response",
	"thinking",
	"tool-call",
	"tool-result"
]);
const weight = (value) => z.number().min(0).default(value);
/** Report partial coverage when a query stops waiting for its slice. */
const UNSETTLED = {
	idle: false,
	complete: false
};
/** SQLite FTS5 trigram provider of `ctx.sessionSearch`. */
var SqliteSessionSearch = class extends SessionSearchService {
	static Config = z.object({
		indexPath: z.string(),
		journalMode: z.union([
			"wal",
			"delete",
			"truncate",
			"persist"
		]).default("wal"),
		indexThinking: z.boolean().default(true),
		indexToolResults: z.boolean().default(false),
		maxToolCallBytes: z.natural().default(1048576),
		maxToolResultBytes: z.natural().default(4096),
		maxMessageBytes: z.natural().default(1048576),
		defaultFields: z.array(FieldSchema).default([
			"title",
			"prompt",
			"response",
			"thinking",
			"tool-call"
		]),
		weights: z.object({
			title: weight(4),
			prompt: weight(3),
			response: weight(2),
			thinking: weight(1),
			toolCall: weight(1.5),
			toolResult: weight(.5)
		}),
		defaultLimit: z.natural().min(1).default(20),
		maxLimit: z.natural().min(1).max(1e3).default(100),
		snippetChars: z.natural().min(16).max(4096).default(160),
		candidateWindow: z.natural().min(1).max(1e6).default(1024),
		candidateLimit: z.natural().min(1).max(1e7).default(4096),
		candidateDepth: z.natural().min(1).max(1e7).default(65536),
		refreshIntervalMs: z.natural().max(6048e5).default(864e5),
		activeSearchRefreshMs: z.natural().max(6048e5).default(5e3),
		buildSessions: z.natural().min(1).max(1e4).default(2),
		buildSliceMs: z.natural().max(6e4).default(50),
		queryWaitMs: z.natural().max(6e4).default(250),
		backgroundPauseMs: z.natural().max(6e4).default(5),
		warmupCooldownMultiplier: z.number().min(0).max(20).default(3),
		maxWarmupPauseMs: z.natural().min(1).max(6e4).default(2e3),
		warmupDelayMs: z.natural().max(3e5).default(5e3),
		warmup: z.boolean().default(true),
		maxLiveBufferEvents: z.natural().min(1).max(1e6).default(1e4),
		compressDocBytes: z.natural().max(1048576).default(2048),
		busyTimeoutMs: z.natural().max(6e4).default(5e3)
	});
	resolved;
	sql = new SearchSqlFiles();
	folder = new TextFolder();
	binding;
	index;
	opening;
	closing;
	updating;
	scheduled;
	/** Indexing and single-Session queries in flight, which closing waits for before it releases the index. */
	work = /* @__PURE__ */ new Set();
	closed = false;
	constructor(ctx, config) {
		super(validated(ctx, config));
		this.resolved = resolveConfig(config);
		const fiber = ctx.inject(["sessionPersistence"], (child) => {
			const persistence = child.sessionPersistence;
			const source = new PersistenceSource(this.resolved.extraction, {
				persistence,
				sql: this.sql,
				refreshIntervalMs: this.resolved.refreshIntervalMs,
				activeSearchRefreshMs: this.resolved.activeSearchRefreshMs,
				buildSessions: this.resolved.buildSessions,
				buildSliceMs: this.resolved.buildSliceMs,
				maxLiveBufferEvents: this.resolved.maxLiveBufferEvents,
				onPending: () => {
					this.background();
				},
				logger: ctx.logger,
				now: () => performance.now()
			});
			this.binding = {
				persistence,
				source
			};
			child.on("session/created", (session) => {
				if (!this.closed) source.created(session);
			});
			child.on("session/event", (session, event) => {
				if (!this.closed) source.observe(session, event);
			});
			child.on("session/disposed", (session) => {
				source.disposed(session);
			});
			child.on("session-persistence/flush", (sessionIds) => {
				if (!this.closed) source.flushed(sessionIds);
			});
			if (this.resolved.warmup && !this.closed) this.scheduleBackground("warmup", this.resolved.warmupDelayMs);
			child.effect(() => () => {
				/* v8 ignore next -- a replaced binding's disposer runs after its successor bound */
				if (this.binding?.source === source) this.binding = void 0;
			}, "sessionSearchSqlite.persistence");
		});
		ctx.effect(() => () => fiber.dispose(), "sessionSearchSqlite.persistenceFiber");
		ctx.effect(() => () => this.close(), "sessionSearchSqlite.close");
	}
	/**
	* Schedule the next paced background slice when none is already pending.
	*/
	scheduleBackground(origin, delayMs) {
		if (this.scheduled !== void 0) return;
		const timer = setTimeout(() => {
			this.scheduled = void 0;
			this.background(origin);
		}, delayMs);
		timer.unref();
		this.scheduled = timer;
	}
	clearScheduled() {
		if (this.scheduled === void 0) return;
		clearTimeout(this.scheduled);
		this.scheduled = void 0;
	}
	/**
	* Keep indexing one paced slice at a time until the store is covered, resting in proportion
	* to slice duration during warmup. Capture the service once: a caller's Cordis shadow
	* must not be wrapped again on every timer callback.
	*/
	background = (origin = "query") => {
		this.clearScheduled();
		const started = Date.now();
		this.update(false).then((progress) => {
			if (progress.idle || this.closed) return;
			const elapsed = Math.max(0, Date.now() - started);
			const scaled = origin === "warmup" ? Math.ceil(elapsed * this.resolved.warmupCooldownMultiplier) : 0;
			const pause = Math.min(this.resolved.maxWarmupPauseMs, Math.max(this.resolved.backgroundPauseMs, scaled));
			this.scheduleBackground(origin, pause);
		}, (error) => {
			if (this.closed) return;
			this.ctx.logger.warn(`session search ${origin} indexing failed: ${errorMessage(error)}`);
		});
	};
	capabilities() {
		return {
			enabled: !this.closed && this.binding !== void 0,
			indexedFields: this.resolved.indexedFields,
			maxLimit: this.resolved.maxLimit
		};
	}
	async *stream(query, options) {
		const spec = resolveSessionSearchQuery(query, this.resolved);
		const compiled = compileQuery(spec.query, this.folder);
		const predicate = compileSessionPredicate(spec);
		if (compiled === void 0 || predicate.impossible) {
			yield {
				type: "done",
				hasMore: false,
				complete: true
			};
			return;
		}
		const signal = options?.signal;
		let progress;
		let index;
		do {
			progress = await this.ready(signal, !options?.continuation);
			index = await this.acquire();
		} while (progress.index !== void 0 && progress.index !== index);
		const batches = index.searcher.sessions(spec, compiled, predicate, options?.preferContentExcerpt);
		for (;;) {
			assertNotAborted(signal);
			this.assertOpen();
			assertCurrent(index);
			const next = batches.next();
			if (next.done === true) {
				const status = progress.progress ?? { state: progress.idle ? "settled" : "indexing" };
				yield {
					type: "done",
					hasMore: next.value,
					complete: progress.complete,
					...progress.complete ? {} : { progress: status }
				};
				return;
			}
			yield {
				type: "matches",
				items: next.value
			};
		}
	}
	searchSession(query, options) {
		return this.track(this.within(query, options));
	}
	async within(query, options) {
		const spec = resolveWithinSearchQuery(query, this.resolved);
		const signal = options?.signal;
		await this.ready(signal);
		return this.using(async (index) => {
			assertCurrent(index);
			const complete = await untilAborted(this.track(this.writing(index, () => index.source.ensure(spec.sessionId)).catch(indexFailure)), signal);
			assertNotAborted(signal);
			this.assertOpen();
			assertCurrent(index);
			const { searcher } = index;
			const session = searcher.session(spec.sessionId);
			if (session === void 0) throw new SessionSearchError(`session "${spec.sessionId}" is not stored`, "SESSION_SEARCH_SESSION_NOT_FOUND");
			const header = {
				sessionId: spec.sessionId,
				...session.cwd === null ? {} : { cwd: session.cwd }
			};
			const compiled = compileQuery(spec.query, this.folder);
			if (compiled === void 0 || !spec.searchTitle && spec.eventFields.length === 0) return {
				...header,
				items: [],
				hasMore: false,
				complete
			};
			const hits = searcher.withinSession(spec, compiled, session.session_key);
			return {
				...header,
				items: hits.slice(0, spec.limit),
				hasMore: hits.length > spec.limit,
				complete
			};
		});
	}
	/**
	* Stop accepting queries and close the index after in-flight indexing and single-Session queries settle;
	* those that were waiting fail with `SESSION_SEARCH_CLOSED`, as does a stream at its next frame.
	* @returns resolves once every database handle is closed.
	*/
	close() {
		this.closed = true;
		this.clearScheduled();
		this.binding?.source.cancelListing();
		this.closing ??= this.shutdown().finally(() => {
			this.closing = void 0;
		});
		return this.closing;
	}
	async shutdown() {
		while (this.work.size > 0) await Promise.allSettled([...this.work]);
		if (this.opening !== void 0) await Promise.allSettled([this.opening]);
		await this.retire();
	}
	/**
	* Index one slice and report what it left outstanding; the background build resumes after it while work remains.
	* Waits at most `queryWaitMs` for the slice so a large first build cannot hold a query.
	* @param signal - optional cancellation.
	* @param discover - allow an opportunistic listing for a new search, not each page or retry.
	* @returns what the update left outstanding, or {@link UNSETTLED} when the wait ended first.
	*/
	async ready(signal, discover = true) {
		this.assertOpen();
		assertNotAborted(signal);
		this.clearScheduled();
		const work = this.update(discover).catch(indexFailure);
		work.then((progress) => {
			if (!progress.idle) this.background();
		}, () => void 0);
		const timer = new Promise((resolve) => {
			setTimeout(() => {
				resolve(UNSETTLED);
			}, this.resolved.queryWaitMs).unref();
		});
		return untilAborted(Promise.race([work, timer]), signal);
	}
	update(activeSearch) {
		const index = this.index;
		if (this.updating !== void 0 && index !== void 0 && !index.current()) index.stopped = true;
		this.updating ??= this.track(this.using(async (index) => ({
			...await this.writing(index, async () => {
				const progress = await index.source.update(() => this.closed || index.stopped, activeSearch);
				if (progress.idle && !this.closed && !index.stopped && reclaimFreePages(index.db)) this.scheduleBackground("query", this.resolved.backgroundPauseMs);
				return progress;
			}),
			index
		})).finally(() => {
			this.updating = void 0;
		}));
		return this.updating;
	}
	/** Record work that closing waits for until it settles. */
	track(operation) {
		return remember(this.work, operation);
	}
	/**
	* Record writes so a reopen settles them before it rebuilds the file.
	* @param index - the index written.
	* @param work - starts the writes.
	* @returns the writes' result.
	*/
	writing(index, work) {
		return remember(index.writes, new Promise((resolve) => {
			resolve(work());
		}));
	}
	async using(work) {
		return work(await this.acquire());
	}
	/** Open the current index once, settling writes against a replaced source before reopening. */
	async acquire() {
		for (;;) {
			this.assertOpen();
			const index = this.index;
			if (index !== void 0 && !index.stopped && index.current()) return index;
			this.opening ??= this.replace().finally(() => {
				this.opening = void 0;
			});
			await this.opening;
		}
	}
	async replace() {
		await this.retire();
		this.index = await this.open();
	}
	/** Retain the stopped connection for retry if another writer prevents releasing its registration. */
	async retire() {
		const index = this.index;
		if (index === void 0) return;
		index.stopped = true;
		index.source.cancelListing();
		while (index.writes.size > 0) await Promise.allSettled([...index.writes]);
		await index.source.settled();
		index.source.close();
		runStatement(this.sql.prepare(index.db, "db/remove-writer"), index.source.instance);
		index.db.close();
		this.index = void 0;
	}
	async open() {
		const { journalMode, extraction, compressDocBytes, busyTimeoutMs } = this.resolved;
		const binding = this.binding;
		if (binding === void 0) throw new SessionSearchError("no Session persistence service is mounted", "SESSION_SEARCH_SOURCE_UNAVAILABLE");
		const { persistence, source } = binding;
		const optionsKey = JSON.stringify([
			TEXT_FOLD_VERSION,
			extraction,
			compressDocBytes
		]);
		const indexPath = this.resolved.indexPath ?? defaultIndexPath(persistence.persistenceId, optionsKey);
		const current = () => this.binding === binding;
		const db = await openSearchDatabase(indexPath, journalMode, this.sql, busyTimeoutMs);
		try {
			if (!current()) throw new SessionSearchError("the Session store changed while opening its index; search again", "SESSION_SEARCH_INDEX_FAILED");
			const writer = new IndexWriter(db, this.sql, this.folder, compressDocBytes);
			const searcher = new SessionSearcher(db, this.sql, this.resolved, this.folder);
			transaction(db, () => {
				const tag = persistence.persistenceId ?? source.instance;
				const meta = readRow(this.sql.prepare(db, "db/read-meta").get(), {
					source_tag: "text",
					options_key: "text"
				});
				if (meta === void 0 || meta.source_tag !== tag || meta.options_key !== optionsKey) {
					rebuildDerivedTables(db, this.sql);
					runStatement(this.sql.prepare(db, "db/write-meta"), tag, optionsKey);
				}
				runStatement(this.sql.prepare(db, "db/add-writer"), source.instance, process.pid);
				source.attach(db, writer);
			});
			return {
				db,
				searcher,
				source,
				current,
				writes: /* @__PURE__ */ new Set(),
				stopped: false
			};
		} catch (error) {
			db.close();
			throw error;
		}
	}
	assertOpen() {
		if (this.closed) throw new SessionSearchError("session search is closed", "SESSION_SEARCH_CLOSED");
	}
};
/**
* Keep an operation in a set until it settles.
* @returns the operation.
*/
function remember(pending, operation) {
	pending.add(operation);
	const settle = () => {
		pending.delete(operation);
	};
	operation.then(settle, settle);
	return operation;
}
/** Fail a reader of an index that a reopen replaced: the file it reads now holds the rebuilt index. */
function assertCurrent(index) {
	if (index.stopped || !index.current()) throw new SessionSearchError("the Session store was replaced during the search; search again", "SESSION_SEARCH_INDEX_FAILED");
}
/**
* Report an indexing failure to a query: typed failures pass through, and any other failure, such as a
* SQLite write error, means the index could not be updated.
* @param error - the failure.
*/
function indexFailure(error) {
	if (error instanceof SessionSearchError) throw error;
	throw new SessionSearchError(`session search could not update its index: ${errorMessage(error)}`, "SESSION_SEARCH_INDEX_FAILED", { cause: error });
}
function abortError(signal) {
	return new SessionSearchError("session search was cancelled", "SESSION_SEARCH_ABORTED", { cause: signal.reason });
}
function assertNotAborted(signal) {
	if (signal?.aborted === true) throw abortError(signal);
}
/**
* Wait for work unless `signal` aborts first; aborting rejects the wait with `SESSION_SEARCH_ABORTED` and leaves the work running.
* @returns the work's result.
*/
async function untilAborted(work, signal) {
	if (signal === void 0) return work;
	assertNotAborted(signal);
	let onAbort;
	const aborted = new Promise((_, reject) => {
		onAbort = () => {
			reject(abortError(signal));
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([work, aborted]);
	} finally {
		signal.removeEventListener("abort", onAbort);
	}
}
/** Validate the configuration and pass the context through to the base constructor. */
function validated(ctx, config) {
	resolveConfig(config);
	return ctx;
}
function resolveConfig(config) {
	const parsed = SqliteSessionSearch.Config(config);
	const extraction = {
		indexThinking: parsed.indexThinking,
		indexToolResults: parsed.indexToolResults,
		maxToolCallBytes: parsed.maxToolCallBytes,
		maxToolResultBytes: parsed.maxToolResultBytes,
		maxMessageBytes: parsed.maxMessageBytes
	};
	const indexedFields = SESSION_SEARCH_FIELDS.filter((field) => (field !== "thinking" || extraction.indexThinking) && (field !== "tool-result" || extraction.indexToolResults));
	const defaultFields = SESSION_SEARCH_FIELDS.filter((field) => parsed.defaultFields.includes(field) && indexedFields.includes(field));
	const fail = (message) => {
		throw new SessionSearchError(`session-search-sqlite ${message}`, "SESSION_SEARCH_INVALID_CONFIG");
	};
	if (defaultFields.length === 0) fail("defaultFields selects no indexed field");
	if (parsed.defaultLimit > parsed.maxLimit) fail("defaultLimit exceeds maxLimit");
	if (parsed.candidateLimit > parsed.candidateDepth) fail("candidateLimit exceeds candidateDepth");
	return {
		indexPath: parsed.indexPath === void 0 || parsed.indexPath === ":memory:" ? parsed.indexPath : resolve(parsed.indexPath),
		journalMode: parsed.journalMode,
		extraction,
		indexedFields,
		defaultFields,
		weights: parsed.weights,
		defaultLimit: parsed.defaultLimit,
		maxLimit: parsed.maxLimit,
		snippetChars: parsed.snippetChars,
		candidateWindow: parsed.candidateWindow,
		candidateLimit: parsed.candidateLimit,
		candidateDepth: parsed.candidateDepth,
		refreshIntervalMs: parsed.refreshIntervalMs,
		activeSearchRefreshMs: parsed.activeSearchRefreshMs,
		buildSessions: parsed.buildSessions,
		buildSliceMs: parsed.buildSliceMs,
		queryWaitMs: parsed.queryWaitMs,
		backgroundPauseMs: parsed.backgroundPauseMs,
		warmupCooldownMultiplier: parsed.warmupCooldownMultiplier,
		maxWarmupPauseMs: parsed.maxWarmupPauseMs,
		warmupDelayMs: parsed.warmupDelayMs,
		warmup: parsed.warmup,
		maxLiveBufferEvents: parsed.maxLiveBufferEvents,
		compressDocBytes: parsed.compressDocBytes,
		busyTimeoutMs: parsed.busyTimeoutMs
	};
}
//#endregion
export { SqliteSessionSearch, SqliteSessionSearch as default };
