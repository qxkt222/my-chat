# my-chat 性能优化阶段 1–3 实测（2026-12-18 晚）

> 对照：`docs/perf-baseline-2026-12-18.md`（阶段 0 基线）、`docs/ops-update-contract.md`（阶段 5 + §4 契约）
> 口径与基线一致：release 路径 `my-chat.exe`，`sample-startup.ps1 -Runs 3`；同机热态（OS 文件缓存热）

---

## 1. 变更摘要

| 项 | 改动 |
|---|---|
| WebView2 安装模式 | `offlineInstaller` → `downloadBootstrapper`（`silent: true`） |
| resources 裁剪 | llama 移走 29 个 CLI/bench/rpc 文件 + 12 个 `ggml-cpu-*` 变体（保留 x64 + haswell + 服务端所需 dll）；sdcpp 移走 5 个文件 + 7 个变体（保留 x64 + haswell）；全部移到仓库外 `D:/AgentSandbox/my-chat-big-update/pruned-resources/` 备份 |
| OCR 数据 | `src/public/tessdata/chi_sim.traineddata.gz`（20MB）移出仓库/包体；运行时 `ensure_ocr_data` 按需下载到 `<app_data>/components/tessdata/`（sha256 校验） |
| 首屏 store 分批 | 第一批 await：settings / conversation / character / plugin / plugins / app_mode / report_config / protection / category_shell（+ 复核后把 translate 放回第一批 = 10 项）；第二批 `requestIdleCallback`（带 loaded 门控 `ensureLoaded`）：skill / knowledge / adapter / memory / llama |
| settings.load 合批 | 23 键 + 模型列表 = 2 个并发 IPC（原 24 IPC / 19 轮串行） |
| 窗口骨架 | `src/index.html` 内联 loading 骨架（JS 包求值前可见） |
| 启动.bat | 优先启动 release exe，不存在回退 `npm run tauri dev` |
| Cargo profile | `[profile.dev] debug = 0`；`[profile.release]` `lto = "thin"` + `codegen-units = 16`（`strip = "symbols"` 保留） |
| 包体预算门禁 | `scripts/bundle-budget.mjs` + `gate.mjs` `assert-bundle-budget`（纳入 `all`） |

---

## 2. 包体实测

| 项 | 基线（阶段 0） | 现在 | 预算 | 备注 |
|---|---:|---:|---:|---|
| `dist/` | 24.5 MB | **5.6 MB** | ≤ 12 MB ✓ | tessdata 移出（-19.2MB）；34 款游戏走 lazy 分片（StandaloneGameView 188KB / index 425KB / MessageRenderer 324KB…） |
| `src-tauri/resources/` | 109.9 MB | **68.2 MB**（71,461,342 B） | ≤ 75 MB ✓ | 两轮共移走 54 个文件（约 60MB） |
| release exe | 35.9 MB | **20.0 MB**（20,932,096 B） | ≤ 45 MB ✓ | `lto="thin"` + `codegen-units=16` 下实测 |
| NSIS 安装包 | 335.3 MB | **25.1 MB**（`My Chat_0.3.0_x64-setup.exe`） | ≤ 80 MB ✓ | `downloadBootstrapper` 重打包后（-310MB；远低于 60MB 目标线） |
| MSI | 351.2 MB | **35.6 MB**（`My Chat_0.3.0_x64_en-US.msi`） | ≤ 90 MB ✓ | 同上 |

- `node scripts/bundle-budget.mjs`：全部通过（dist / resources / release exe / nsis / msi 均 ok，退出码 0）。
- 重新打包命令（`npm` shim 损坏，绕开 beforeBuildCommand；先 `gate build` 出新 dist）：`node node_modules/@tauri-apps/cli/tauri.js build --bundles nsis|msi --config '{"build":{"beforeBuildCommand":""}}'`（含 release 增量编译 ~1m42s + makensis/light 打包）。

---

## 3. 构建实测（`unset` 代理后，串行）

| 项 | 基线 | 现在 |
|---|---:|---:|
| `vite build` | 1.67~3.76 s | ~3.4 s（`gate build`：tsc + vite 3.37s） |
| 改 profile 后首次 `cargo build --release`（全量重编依赖） | — | **3m34s**（一次性） |
| 改一行 `main.rs` 后 `cargo build --release` 增量（新 profile） | **4m19s** | **1m25s**（目标 ≤90s ✓） |

---

## 4. 启动实测（release exe，3 次，`baseline-AFTER.txt`）

| 指标（ms） | run1 | run2 | run3 | 中位 | 基线中位 |
|---|---:|---:|---:|---:|---:|
| **进程起 → 首屏可点**（shell_ready_total） | 832 | 718 | 635 | **718** | 672 |
| 窗口可见（MainWindowHandle） | 59.3 | 27.9 | 28.9 | 28.9 | 23.5 |
| Rust setup 全程 | 25 | 19 | 18 | 19 | 14 |
| page_eval | 95.0 | 89.6 | 78.1 | 89.6 | 70.2 |
| react_mount | 121.4 | 118.7 | 95.2 | 118.7 | 85.5 |
| bootstrap（首批 settle） | 121.9 | 143.2 | 134.8 | 134.8 | 152.1 |
| first_frame | 298.5 | 318.0 | 242.5 | 298.5 | 295.7 |
| settings_ms | 16.5 | 14.2 | 14.7 | 14.7 | 96.1 |
| character_ms | 119.6 | 141.5 | 133.1 | 133.1 | 149.5 |

观察：
- `settings_ms` 从 96ms 降到 ~15ms（合批生效）；`character` 在本次采样时仍是首批关键路径（~133ms）。**`useCharacterStore.load` 的并发化（W5-F1：`Promise.all` 读全部角色/预设/世界书文件与设置）在本次采样之后才落地，尚未重测**，因此上表 `character_ms` 代表并发化之前的读数；理论收益待下一轮采样确认。
- 首批 9 项并行后 bootstrap 中位 135ms（基线 152ms）；第二批 6 个 store 已移出首屏（run1 里首帧时仍为 0；run2/3 idle 抢在首帧前完成，显示 12~21ms）。
- 总耗时中位 718ms 比基线 672ms 略高（首跑 832ms 拉高；3 次样本噪声大 + 新增保护/模式/分类壳等首批项；进 JS 前耗时非本阶段直接优化对象，窗口骨架只改善「白屏观感」）。
- 未做：安装包重打包后的安装/首装实测；§4 阶段 2/3 的其它项（杀软排除/sccache 属机器级操作）。

---

## 4b. 最终包复测（含阶段 6 + 修复波，`baseline-FINAL.txt`）

| 指标（ms） | run1 | run2 | run3 | 中位 |
|---|---:|---:|---:|---:|
| 进程起 → 首屏可点（shell_ready_total） | 810 | 793 | 634 | **793** |
| page_eval | 119.1 | 114.7 | 84.1 | 114.7 |
| react_mount | 148.8 | 148.2 | 106.5 | 148.2 |
| bootstrap（首批 settle） | 110.8 | 93.8 | 73.4 | 93.8 |
| first_frame | 335.8 | 310.6 | 196.5 | 310.6 |
| settings_ms | 22.1 | 28.2 | 20.6 | 22.1 |
| character_ms | 108.9 | 90.5 | 71.6 | 90.5 |
| plugins_ms（含 user 插件目录扫描） | 94.0 | 82.5 | 65.8 | 82.5 |
| translate_ms（已回首批） | 26.2 | 31.2 | 23.7 | 26.2 |

观察：
- `character_ms` 并发化后 ~72–109ms（之前 ~133ms，样本少、可比性有限但方向符合预期）；`bootstrap` 中位 ~94ms。
- `plugins_ms` 从阶段 4 的 ~3ms 升至 ~66–94ms：阶段 6 `loadEnabledAtStartup` 新增 user 插件目录扫描（`getAppDir` + `listDir` + 目录缺失时的 `createDir` 重试 IPC）；属已知成本，可后续把扫描移到首帧后（动态 routes 已支持）或去掉目录缺失时的 createDir 重试。
- 总中位 793ms（基线 672ms）：主要差在进 JS 前环境波动（page_eval 114 vs 70）与上述 plugins 扫描；3 次样本波动大（634–810）。
- 最终包（阶段 6 + 修复波后）NSIS 25.1MB / MSI 35.6MB / exe 20.0MB / dist 5.6MB / resources 68.2MB，`bundle-budget` 全通过；启动采样成功（app 正常进 shell_ready）。

---

## 5. 备注

- `ggml-cpu-*` 只保留 `x64`（通用基线）与 `haswell`（AVX2）后，本机（AMD Ryzen 7 5800H，Zen3）走 haswell；其它 CPU 机器未实测，缺失高端变体时 llama.cpp 预期从剩余变体回退选择（真实设备验证待做）。
- OCR 数据按需下载与 assetProtocol 加载（`convertFileSrc(dir) + "/chi_sim.traineddata.gz"`）未经真机验证。
- 自动更新/增量更新/可选组件安装均为自研最小闭环，未对接真实更新源；`check_update`/`download_update`/`install_component` 的解析与校验逻辑已单测。
