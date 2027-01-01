# evidence/W10/installer — W10-B 0.6.0 安装包实装实跑（2027-01-01，HEAD `99e1ced`）

报告：`reports/W10-B-installer-smoke.md`（任务书目录）。全部操作在临时沙箱（`D:\AgentSandbox\w10b-install\…`，已清理）与临时 APPDATA 中完成；未触碰真实 `%APPDATA%\com.my-chat`、`%LOCALAPPDATA%\com.my-chat.app`、`~/.dsh`；未改产品代码；无 git 写操作。

| 路径 | 内容 |
|---|---|
| `scripts/snapshot-real.mjs` | 真实用户数据位置只读快照（前后对比：UNCHANGED ×7） |
| `scripts/install.mjs` | NSIS 静默安装 `/S /D=<带空格路径>`（无引号、最后参数；校验真实默认目录未被创建） |
| `scripts/msi-extract.mjs` | MSI `msiexec /a` 管理安装解包核验（不装系统） |
| `scripts/smoke-fresh.mjs` | 装好的 exe 全新 profile 首启：冷启动 ready 耗时/内存/无迁移遮罩 + 27 面板 hash 切换 + 设置→关于→查看第三方许可模态 + 退出残留 |
| `scripts/smoke-legacy.mjs` | 合成旧根（`minimal` 夹具 + W4 harness `seed_sled`）→ 首启迁移向导 → 最小迁移 → 旧根哈希前后一致 |
| `scripts/uninstall.mjs`、`scripts/residual-check.ps1` | NSIS 静默卸载与残留进程复核 |
| `reports/*.json`、`reports/*.txt` | 机器可读读数（安装/首启/旧根/卸载/真实环境前后对比/注册表快捷方式前后） |
| `logs/*` | 驱动控制台输出、v6 `kernel.log`/`chat_errors.log` 副本、清理日志、msiexec 日志摘要 |
| `screens/*.png` | 首启就绪、7 个抽查面板、关于页与第三方许可模态、迁移向导（预检/完成后） |

速览：NSIS 静默安装 exit 0 / 17.05 s（带空格路径成功）；MSI `/a` exit 0 / 55.6 s；冷启动 ready 4,225 ms（无遮罩）；27/27 面板、0 error boundary；许可模态 407,440 字符含 `THIRD-PARTY NOTICES`；合成旧根旧哈希 `5c82b689…` 迁移前后一致、D1–D6 全 ok；卸载后残留 0 进程/0 目录，仅 `HKCU\Software\my-chat\My Chat` 残留（P2，已手工清）；真实环境前后快照 7 项全部 UNCHANGED。
