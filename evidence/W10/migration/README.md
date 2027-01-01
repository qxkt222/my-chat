# evidence/W10/migration — W10-C 合成旧根迁移演练（2027-01-01，HEAD a73ba79）

全流程读数与结论见仓库 `docs/migration-rehearsal.md`；文字报告见 `reports/W10-C-migration-rehearsal.md`（任务书目录）。
全部数据为合成（`tests/fixtures/legacy-v050/kitchen-sink` + 程序生成的 10k 消息夹具），只写 `os.tmpdir()` 临时目录；不读真机 `%APPDATA%\com.my-chat`、不碰 `~/.dsh`；未改产品代码、无 git 写操作。

| 路径 | 内容 |
|---|---|
| `scripts/rehearse.mjs` | kitchen-sink 演练驱动：WS-A（preflight→dump→collect→register_ls→run→verify→抽检→幂等重跑→complete 回滚拒绝）+ WS-B（→converted→rollback→再迁移→verify→D1–D6→幂等→与 WS-A 对比不重复） |
| `scripts/perf10k.mjs`、`scripts/run-measure.ps1` | 10k 消息（200 会话 × 50 消息）整链墙钟 + 进程树内存采样 |
| `reports/rehearsal-summary.json` | 机器可读总读数（步骤耗时/阶段/旧根摘要链/D1–D6/抽检/verdict 12 项） |
| `reports/A-*.json` | WS-A 各阶段产物（preflight inventory、dump/collect/register_ls、files-manifest、secrets-index、progress、report、verify-node、state、幂等重跑后 report、spotcheck） |
| `reports/B-*.json` | WS-B 回滚与再迁移（rollback、report、verify-node、state） |
| `reports/perf10k*.json` | 10k 性能读数与报告 |
| `logs/*` | 驱动原样输出、harness stdout/stderr、PowerShell 计时壳输出 |

复现：

```bash
cd <repo> && unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy grpc_proxy
node evidence/W10/migration/scripts/rehearse.mjs
node evidence/W10/migration/scripts/perf10k.mjs
```

速览（kitchen-sink，WS-A = WS-B 再迁移）：`report.status=complete`；D1 32 实体 src 873 = dst 845 + raw 28 + dropped 0、unaccounted 0；D2 845/0；D3 copied 25 / rewritten 2 / okCount 27 / mismatches 0；D4 sessions 9 / failed 0；D5 checked 18 / entries 16 / locked 2 / leaks 0 / mismatches 0；D6 ok；vault 16（model-key 2、setting 7、mcp-env 4、template-key 3）+ locked 2；17 个明文探针在 `<v6>` 命中 0；旧根 65 文件 / 261,270 字节 / sha256 逐步不变；回滚 `v6.rolledback-<ms>` + state `rolled_back`；`complete` 上回滚被拒；幂等短路 `alreadyComplete skippedTotal 873/873`、目标数据哈希不变。10k：墙钟 38.4 s、harness 峰值 43.6 MB、进程树峰值 204.2 MB、`complete`。
