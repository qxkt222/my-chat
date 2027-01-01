import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

// 0.6.0 起 Vite root = 仓库根（index.html 在根；旧 0.5.0 是 root: "src"）。
// 静态资源目录沿用 src/public（app-logo.png；tesseract worker 不入库）。
export default defineConfig({
  root: import.meta.dirname,
  publicDir: "src/public",
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    port: 1420,
    strictPort: true,
  },
  test: {
    // lib/ 纯函数测试跑在 node 环境；组件测试在文件头用
    // `// @vitest-environment jsdom` 单独切到 jsdom。
    environment: "node",
    // 只收集新壳 src/ 与 tests/ 下的 vitest 用例；kernel-tests/ 走 `node --test`（test:kernel）。
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
    // tests/fixtures/** 是合成旧数据，不是用例。
    exclude: [...configDefaults.exclude, "tests/fixtures/**"],
    // isolate: false 时同一 worker 复用环境；跨文件串味由 setupFiles 在每文件前 resetModules() 兜住。
    isolate: false,
    setupFiles: ["src/test/setup.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage",
      // W9-close2（主代理裁决 A）：测试基建 src/test/e2e/**（rpcDefaults.ts 默认应答表 / harness）不计入覆盖率统计。
      // 其函数多为按需触发的 mock 应答（rpcDefaults 549 函数仅 35.51% 覆盖），纳入会稀释产品覆盖率
      // （functions 86.36% → 83.91%）；仅排除该目录，src/test 其余（mockKernel/mockHost/helpers）口径不变。
      // vitest 会把 test.include 等默认排除项追加在用户 exclude 之后，测试文件本身仍不计入。
      exclude: ["src/test/e2e/**"],
      // 覆盖率地板（lines/statements/functions/branches）不在本文件写死：
      // 0.5.0 的 23/22/13/17 已作废，按 00-FREEZE §10.2 由 scripts/gate.mjs（W3-D）按实测重设并断言。
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
});
