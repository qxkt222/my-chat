// plugins/index.ts — 插件运行时公共出口（v3 沙箱 / v2 兼容 / .mychat-game 兼容 / 开发者工具）。
// 面板（src/panels/plugins/**）只从本 barrel 或子模块导入；legacy v1 解释器在 @/legacy-plugins。

export * from "./semver";

export * from "./v3/manifest";
export * from "./v3/permissions";
export * from "./v3/audit";
export * from "./v3/protocol";
export * from "./v3/bootstrap";
export * from "./v3/iframe";
export * from "./v3/sandbox";

export * from "./v2/types";
export * from "./v2/manifest";
export * from "./v2/permissions";
export * from "./v2/kv";
export * from "./v2/adapter";
export * from "./v2/runtime";
export * from "./v2/archive";

export * from "./game/compat";
export * from "./developer/template";
export * from "./developer/diagnostics";
