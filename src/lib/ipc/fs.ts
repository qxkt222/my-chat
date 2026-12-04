import { invoke } from "@tauri-apps/api/core";

// ── File system ──────────────────────────────────────────
export function getAppDir(): Promise<string> {
  return invoke("get_app_dir");
}
export function readFile(path: string): Promise<string> {
  return invoke("read_file", { path });
}
export function writeFile(path: string, content: string): Promise<void> {
  return invoke("write_file", { path, content });
}
export function deleteItem(path: string): Promise<void> {
  return invoke("delete_item", { path });
}
export function listDir(path: string): Promise<string[]> {
  return invoke("list_dir", { path });
}
export function createDir(path: string): Promise<void> {
  return invoke("create_dir", { path });
}

// ── Docs (文档解析 / OCR / 文件选择) ────────────────────
export function pickFile(filterName?: string, filterExts?: string[]): Promise<string> {
  return invoke("pick_file", { filterName, filterExts });
}
export function extractDocumentText(path: string): Promise<string> {
  return invoke("extract_document_text", { path });
}
export function ocrImage(path: string): Promise<string> {
  return invoke("ocr_image", { path });
}

// ── Character cards (角色扮演) — binary file I/O ─────────
/** Read a file as base64 (PNG character cards, avatar images) */
export function readFileBytes(path: string): Promise<string> {
  return invoke("read_file_bytes", { path });
}
/** Write a base64 payload to a file (avatar PNGs, exported PNG cards) */
export function writeFileBytes(path: string, base64Data: string): Promise<void> {
  return invoke("write_file_bytes", { path, base64Data });
}
