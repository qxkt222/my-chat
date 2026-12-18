# my-chat 性能基线（计划书 §4 阶段 0）

> 日期：2026-12-18
> 对照计划：`docs/PLAN-big-update-2026-12-18.md` §4
> 状态：阶段 0 完成；启动埋点与采样脚本已就位，阶段 2/3 可直接 A/B 对比

---

## 1. 一句话

release 路径「进程起 → 首屏可点」**中位 672 ms**（644 / 672 / 771），其中约 0.4 s 在 WebView 进 JS 之前、前端 bootstrap 152 ms（`character` 149.5 ms + `settings` 96 ms 是主要占用）；dev 热态 t0 → 首屏 1133 ms（含 StrictMode 双份工作）；**release 改一行 Rust 重编 4 分 19 秒**；安装包 335 MB，其中 WebView2 离线包占约 282 MB。

---

## 2. 口径与环境

- 机器：Windows 11（本机），Git Bash / PowerShell；release 产物 `src-tauri/target/release/my-chat.exe`（37,604,352 B，2026-12-18 18:50:17；vite build 1.67 s + cargo build --release 4m17s）
- 采样脚本（仓库外，阶段 2 复用）：`D:/AgentSandbox/my-chat-big-update/sample-startup.ps1`（`-Exe / -Runs / -Label / -WatchLog / -TimeoutSec / -OutFile`）
- 原始数据：`D:/AgentSandbox/my-chat-big-update/baseline-BASE-1.txt`（包体/构建）、`baseline-BASE-2.txt`（启动链路分析）、`baseline-BASE-3.txt`（启动采样）
- 时间口径：
  - **t0**：`run()` 第一行 `Instant::now()` + epoch ms，写日志 `[perf] t0 epoch_ms=...`（`src-tauri/src/main.rs`）
  - **window_visible_ms**：`Start-Process` → `MainWindowHandle != 0`（PowerShell 轮询）
  - **shell_ready_total_ms** = 日志 `FRONTEND: [perf] at_ms=<epoch ms> shell_ready{...}` 的 `at_ms` − `t0 epoch_ms`（同一个 Rust 时钟，含前端 bootstrap + log_diag IPC 往返 + rAF）
  - 前端 marks 均为 `performance.now()` 绝对值（原点 = 导航开始）；`bootstrap_ms` 与各 `<store>_ms` 是差值
  - `first_frame` 是 `loading=false` 后第一次 rAF 回调时刻（绘制前），**不是**真实 paint 完成
- 采样时已杀净旧进程；机器未重启（OS 文件缓存为热态），未测冷启动

---

## 3. 实测：release 启动（3 次，同机）

| 指标 | run 1 | run 2 | run 3 | 中位 |
|---|---:|---:|---:|---:|
| **进程起 → 首屏可点**（shell_ready_total_ms） | 771 | 672 | 644 | **672** |
| 进程起 → 窗口可见（MainWindowHandle） | 75.5 | 23.5 | 23.4 | 23.5 |
| Rust t0 → `.build()` 返回（rust_post_build_ms） | 12 | 11 | 10 | 11 |
| Rust setup 全程（setup_total_ms；其中 init_db） | 19（17） | 14（13） | 14（12） | 14（13） |
| 前端 page_eval（导航起 → perf.ts 求值） | 76.1 | 70.2 | 66.2 | 70.2 |
| 前端 react_mount（App 首个 useEffect） | 92.4 | 85.5 | 82.2 | 85.5 |
| 前端 bootstrap（Promise.all 全部 settle） | 186.7 | 152.1 | 142.5 | 152.1 |
| 前端 first_frame（loading=false 后 rAF） | 351.7 | 295.7 | 242.9 | 295.7 |
| 派生：total − nav_ms ≈ 进 JS 前耗时 | 419.1 | 376.3 | 401.1 | 401.1 |
| 派生：bootstrap_end → first_frame | 72.4 | 57.9 | 18.1 | 57.9 |

**各 store.load 耗时（并发执行，不可相加；中位 [min~max]）**

| store | ms | 备注（BASE-2 静态盘点） |
|---|---:|---|
| character | 149.5 [140.0~184.0] | 46 轮串行 await / 47 次 IPC |
| settings | 96.1 [91.0~115.3] | 24 次 IPC / 19 轮串行 |
| adapter | 47.5 [43.5~47.9] | |
| knowledge | 46.5 [43.7~48.1] | |
| llama | 44.9 [41.9~45.8] | |
| translate | 37.2 [33.9~40.1] | |
| memory | 32.6 [31.0~34.7] | |
| skill | 31.1 [29.5~33.4] | |
| conversation | 28.8 [25.2~31.4] | |
| plugin | 0.7 [0.7~0.7] | 同步 localStorage + 后台刷新 |

实测观察（不是推断）：

- 日志落盘顺序 `t0 → rust_post_build → rust_setup → FRONTEND shell_ready`；`rust_post_build`（10~12 ms）小于 `setup_total_ms`（14~19 ms）——**Tauri 2 的 setup 闭包在 `.build()` 返回之后执行**，`rust_post_build` 只代表 builder 构造 + 插件初始化。
- `bootstrap_ms`（142~187 ms）≈ `character`（140~184 ms）+ 2~3 ms → `character` 是 `Promise.all` 关键路径；`settings` 第二。
- 窗口句柄出现在 23~75 ms，远早于首屏可点。
- 总耗时中约 376~419 ms 落在 t0 → 前端 JS 可执行之间（webview 创建/导航/加载内嵌资源，未细分）。

---

## 4. 实测：dev 路（`启动.bat` 等价；绕开损坏 npm shim）

方法：`vite`（仅绑 `[::1]:1420`）后台起 + `node node_modules/@tauri-apps/cli/tauri.js dev --no-dev-server --no-watch --config '{"build":{"beforeDevCommand":""}}'`；从 spawn tauri CLI 起计时。

| 场景 | spawn→窗口 | spawn→首屏 | t0→shell_ready | bootstrap | character | settings |
|---|---:|---:|---:|---:|---:|---:|
| 冷（含 debug 增量编译） | 41,979 | 43,118 | 1,186 | 296.5 | 293.6 | 179.2 |
| 热（无编译） | 1,666 | 2,760 | 1,133 | 273.2 | 270.1 | 175.7 |

- dev 下 `main.tsx` 的 `StrictMode` 使 bootstrap effect 双跑 → 10 个 store.load / IPC 实际做两份工作；埋点同名保留第一次读数，`bootstrap_ms` 墙钟含双份。**dev 数字只与 dev 比，不能与 release 混比。**
- dev 的 `page_eval` 274~334 ms（release 66~76 ms），`react_mount` ~408 ms（release ~85 ms）。
- 可比的内部指标：Rust t0 → shell_ready，dev 热态 1133 ms vs release 672 ms。

---

## 5. 实测：构建耗时（unset 代理，串行）

| 命令 | 耗时 | 备注 |
|---|---:|---|
| `node node_modules/vite/bin/vite.js build` | 1.67~3.76 s | 两次测量 |
| `node node_modules/typescript/bin/tsc --noEmit` | 8.06 s | `package.json` 的 build = `tsc && vite build` |
| `cargo build`（dev）no-op | 0.98 s | 真 Fresh |
| `cargo build`（dev）改 main.rs 后增量 | 9.5 s | touch main.rs 后 |
| `cargo build --release` 改 main.rs 后增量 | **259.9 s（4m19s）** | touch main.rs 后；LTO=true、codegen-units=1 |
| 副作用提示 | — | 重写 `dist` 后第一次 `cargo build` 会触发重编（38.1 s / 10.4 s），不是 no-op |

---

## 6. 实测：包体构成（2026-12-18；MB = 1,048,576 B）

| 项 | 字节 | MB |
|---|---:|---:|
| NSIS 安装包 0.3.0 | 351,554,090 | 335.3 |
| MSI 安装包 0.3.0 | 368,246,784 | 351.2 |
| release exe（埋点后） | 37,604,352 | 35.9 |
| debug exe（重编后） | 51,659,264 | 49.3 |
| `src-tauri/resources` 合计 | 115,236,911 | 109.9 |
| — llama | 65,682,717 | 62.6 |
| — sdcpp | 49,531,473 | 47.2 |
| — whisper | 22,721 | 0.02 |
| `dist` 合计 | 25,638,422 | 24.5 |
| — tessdata | 20,159,757 | 19.2 |
| — tesseract | 4,010,779 | 3.8 |
| — assets | 1,465,947 | 1.4 |
| `src-tauri/target` 合计 | 15,390,533,583 | 14,677.6 |
| — debug | 11,918,260,623 | 11,366.1 |
| — release | 3,472,271,398 | 3,311.4 |
| `node_modules` | 296,165,013 | 282.4 |
| WebView2 离线包缓存（`%LOCALAPPDATA%/tauri/x64/43207df9-.../MicrosoftEdgeWebView2RuntimeInstallerX64.exe`） | 295,406,344 | 281.7 |

- resources 里单项最大：`sdcpp/stable-diffusion.dll` 36.6 MB、`llama/llama-connect.exe` 11.5 MB；dist 里 `tessdata/chi_sim.traineddata.gz` 20.2 MB。
- `%LOCALAPPDATA%/tauri/x64/` 下同一 GUID 目录还有 2 份旧 WebView2 缓存（294.7 MB / 294.1 MB），三份共约 884 MB（打包缓存，不在仓库里）。

---

## 7. 瓶颈判断（基于以上数据的推断，待阶段 2/3 验证）

1. **release 最大单段是「进 JS 之前」约 0.4 s**（webview 创建 + 导航 + 加载内嵌资源），比整个前端 bootstrap 还大。
2. **前端 bootstrap 关键路径是 `character`（46 轮串行 IPC）**，其次 `settings`（19 轮串行 / 24 IPC）；其余 8 个 store 都在 50 ms 以内并行完成。
3. **dev 慢的两个来源**：① 改 Rust 后 debug 增量编译（冷 42 s；改一行后 ~9.5 s ×（还有 cargo 检查/链接））；② dev 下 StrictMode 双份 effect + 未打包 ESM（page_eval 274~334 ms）。
4. **体量**：安装包 335 MB 里 ~282 MB 是 WebView2 离线包；resources 110 MB 里有大量非必需二进制（14 个 ggml 变体 + 20+ CLI/bench exe、36.6 MB 的 stable-diffusion.dll）；tessdata 20 MB 常驻安装包。
5. **release 重编 4m19s** 是主因 `lto = true` + `codegen-units = 1`。

---

## 8. 建议的性能目标（待拍板）

| 项 | 现状 | 建议目标 |
|---|---:|---:|
| release 进程起 → 首屏可点 | P50 672 ms | P50 ≤ 400 ms |
| — 其中进 JS 前 | ~401 ms | ≤ 250 ms |
| — 其中前端 bootstrap | 152 ms | ≤ 60 ms |
| dev 热启动 spawn → 首屏（含 tauri CLI 开销） | 2.76 s | ≤ 1.5 s |
| dev 改 Rust 后增量重编 + 启动 | ~12 s（不含冷 43 s） | ≤ 10 s |
| release 改 Rust 后增量重编 | 4m19s | ≤ 90 s（`lto="thin"` + `codegen-units=16` 评估） |
| 安装包 | 335 MB | ≤ 60 MB |
| 装完占用 | 待阶段 1 实测 | ≤ 200 MB |

---

## 9. 埋点与复现

- 代码位置：`src/lib/perf.ts`（新，前端 marks + `flushPerf`）、`src/main.tsx`（首行 import）、`src/App.tsx`（`markPerf`/`measurePerf`/`flushPerf`）、`src-tauri/src/main.rs`（t0、setup 分段、`rust_post_build`）、`src-tauri/src/commands/chat/state.rs`（`tag_perf_at_ms`，给 `[perf]` 消息补 `at_ms`）
- 埋点只写内存，首帧后发一条 `logDiag("[perf] shell_ready {...}")`，落到 `%APPDATA%/com.my-chat/chat_errors.log`（原 `[unix秒]` 格式未变）；Rust 侧 `[perf] t0 / rust_post_build / rust_setup` 行同文件
- 复现采样：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "D:\AgentSandbox\my-chat-big-update\sample-startup.ps1" -Exe "D:\1233344\二\my-chat\src-tauri\target\release\my-chat.exe" -Runs 3 -Label release
  ```
- 复现构建耗时：`unset` 代理后依次 `node node_modules/vite/bin/vite.js build`、`node node_modules/typescript/bin/tsc --noEmit`、`touch src-tauri/src/main.rs && cd src-tauri && cargo build` / `cargo build --release`
- 门禁（改完埋点后全绿）：contract / typecheck / lint / format / rustfmt / test（971 passed · 5 skipped）/ rust-test（479 passed）/ rust-clippy / coverage（65.99/59.16/59.72/68.59 vs 阈值 22/17/13/23）/ `node scripts/ui-contract.mjs` 17 面板通过

---

## 10. 局限 / 未验证

- 未测冷启动（OS 文件缓存热）；3 次里仅第 1 次 window 略慢（75.5 ms）
- `total − nav_ms` 是派生差值，未单测 webview 导航开始时刻与 log_diag IPC 往返
- `first_frame` 仅用一层 rAF 近似，非真实 paint 完成
- dev 只测 2 次同一热态；未走 `启动.bat` 原路（npm shim 损坏），未测 vite 冷启动
- 本机无 restore / migration marker，`restore/rollback/preflight` 均 0 ms，异常路径未测
- 装完占用未实测（阶段 1 补）

---

## 11. 独立复核遗留 P2（不阻断阶段 0）

- `main.rs` t0 写日志时若 `%APPDATA%/com.my-chat` 目录尚未建立会丢 APPDATA 那份（exe 同目录那份仍在）；不影响本机采样
- `PERF_STORES` 与 `App.tsx` 的 10 个 store 是两份硬编码；store 增删时 `flushPerf` 会静默填 0（后续可加对齐测试）
- `App.tsx` loading→rAF→上报路径、`log_diag` 整行格式没有直接单测（现有 7+3 条覆盖 perf 模块与纯函数）
- `unix_ms` 在 main.rs 与 state.rs 各一份；state.rs 工作副本为 LF（仓内无功能影响）
