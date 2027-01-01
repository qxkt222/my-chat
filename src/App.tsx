// src/App.tsx — 兼容入口（§11 矩阵 W3-C 所有）：重导出 app/App，main.tsx 走 app 层。
export { App as default, App } from "@/app/App";
export type { AppProps } from "@/app/App";
