// lib/tauri.ts — Tauri IPC bridge (typed wrappers over the Rust commands)
//
// 实现按领域拆到 ./ipc/*，本文件只保留统一的导出面：
// 外部 `import { … } from "@/lib/tauri"` 的路径与导出名不变，
// `vi.mock("@/lib/tauri")` 的整模块替换依然作用于同一模块入口。

export * from "./ipc/app";
export * from "./ipc/backup";
export * from "./ipc/chat-stream";
export * from "./ipc/classify";
export * from "./ipc/db";
export * from "./ipc/diag";
export * from "./ipc/draw";
export * from "./ipc/fs";
export * from "./ipc/llama";
export * from "./ipc/mcp";
export * from "./ipc/memory";
export * from "./ipc/ops";
export * from "./ipc/plugin-mode";
export * from "./ipc/rag";
export * from "./ipc/runtime";
export * from "./ipc/search";
export * from "./ipc/team";
export * from "./ipc/translate";

// ErrorKind 放在 types 层，避免 Message 反向依赖 IPC 层；这里保留同名再导出。
export type { ErrorKind } from "@/types";
