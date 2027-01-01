# my-chat

Tauri 2 + React 19 + Rust 的本地优先桌面 AI 客户端，v0.6.0。架构 = 新壳前端（`src/`）↔ Rust 宿主/反代网关（`src-tauri/`）↔ 随包的 DeepSeek Harness 0.4.0-rc.2 内核 sidecar（`sidecar/`，Node 24.22.3 + 35 个 `@mychat/*` 内核插件包）。27 个内置面板按插件契约注册（`src/panels/builtin.panels.json`）；数据根为 `%APPDATA%\com.my-chat\v6\`，0.5.0 旧根只读保留并由迁移向导迁入。

先读 `README.md`（架构 / 面板 / 脚本 / 目录）与 `docs/` 下的契约文档（`kernel-protocol.md`、`kernel-namespaces.md`、`migration-contract.md`、`models-contract.md`、`plugin-v3-contract.md`、`workflow-contract.md`、`script-contract.md`、`ext-api.md`）。

## 完成定义（Definition of Done）

任务算完成，必须同时满足：

1. 门禁全绿：`node scripts/gate.mjs all` 依次跑
   `contract` / `ui-contract` / `typecheck` / `lint` / `format` / `rust-check` / `test`（vitest + cargo test + plugin-unit）/
   `coverage` / `build` / `size-budget` / `bundle-budget` / `secrets-scan`
   - `contract` = `scripts/audit.mjs`：invoke 命令名与参数键、内核线协议参数名、i18n key、设置键配对、模块测试覆盖。**改功能/加功能后必须先跑这一项。**
   - `ui-contract` = `scripts/ui-contract.mjs`：27 面板 / 8 组 / 快捷键唯一 / nameKey 存在 / loader 全等。改面板注册表后必跑。
   - 改了内核插件（`sidecar/plugins/**`）或 Rust 迁移编排：先 `node scripts/assemble-kernel.mjs`，再 `node kernel-tests/run.mjs --require-assembled`（装配后黑盒冒烟）与 `node --test sidecar/plugins/kernel-*/test/*.test.mjs`。
   - 改了迁移：`node --test tests/migration/`（只用 `tests/fixtures/**` 合成旧根，不碰真实数据）。
   - 大改后另跑 `node scripts/gate.mjs kernel-smoke`、`perf-budget`（不纳入 `all`）。
2. **主代理亲自跑门禁**。子代理说“测试全过”不算证据，不能据此关任务。
3. 任务改动的行为有测试覆盖，不引入未覆盖分支。
4. 没跑门禁 = 未完成，禁止报“已完成”。

## 基线（以 `scripts/gate.mjs` 的 `BASELINE` 与 `scripts/*-budget.json` 为准）

- 前端 vitest：173 文件 / 2222 passed / 0 skipped（`minTests` 2170）；覆盖率地板 lines 86 / statements 82 / functions 85 / branches 73。
- Rust `cargo test`：278 passed（+1 ignored：`gateway::tests::real_kernel_smoke`，需已装配内核）。
- 内核插件单测 `plugin-unit`：548 passed；内核冒烟 `kernel-tests`：20 文件 / 107 用例。
- bundle 预算：`dist` ≤20 MB、`resources` ≤300 MB（`kernel/app` ≤130、`kernel/node` ≤100、`llama+sdcpp+whisper` ≤75）、exe ≤45 MB、NSIS ≤130 MB、MSI ≤150 MB。数字变化要能解释，只按 FREEZE 修订，不按实测放宽。

## 边界与约定

- **不碰真实用户数据**：`%APPDATA%\com.my-chat`（旧根与 `v6`）、`~/.dsh`、DSH 桌面安装目录。测试与演练只用临时目录与 `tests/fixtures/**` 合成数据；内核进程必须显式注入 `DSH_HOME`（不得落到 `~/.dsh`）。
- 凭据只走 `v6\secrets\vault.json`（DPAPI）+ host RPC 管道；不注入环境变量、不写 `.credentials.yaml`、不落日志/报告。
- 命令前 `unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy grpc_proxy`；node 用 `/d/Cherry Studio/data/Toolchain/mise/shims/node`（v22.23.5），Tauri CLI 用 `node node_modules/@tauri-apps/cli/tauri.js …`，不依赖 npm/npx shim 的路径假设。
- 工作区含大量未提交改动与历史重写，提交前先看 `git status`。构建产物不入库：`dist/`、`src-tauri/resources/kernel/`、`src-tauri/resources/{llama,sdcpp}/`、`.runtime-cache/`、`sidecar/node_modules/`；`sidecar/vendor/`、`sidecar/plugins/*/lib/**` 入库。
- 面板只经 `src/kernel` 与 `src/host` 访问能力，不直接 `fetch`/`invoke`/`localStorage`（v2 插件 KV 例外）；`src/panels/**`、`src/shell/**`、`src/ui/**` 禁字面颜色/字号（eslint 规则）。
- 安装包不包含插件测试/诊断入口 `lib/internal.js`（`assemble-kernel.mjs` 排除）；`lib/cli.js`（kernel-migrate / kernel-overlay）必须随包。

## 长任务书

任务描述超过 800 字符时，先落盘到仓库外的临时目录（`<临时目录>/briefs/<任务名>.md`），会话里只引用路径，不要贴内容。
