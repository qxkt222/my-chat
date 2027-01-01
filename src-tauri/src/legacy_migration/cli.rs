//! cli — 编排 `@mychat/kernel-migrate` 子进程（`--phase convert|verify`，FREEZE C6）。
//!
//! 调用形态（冻结）：`<node> <kernel>/app/node_modules/@mychat/kernel-migrate/lib/cli.js
//! --phase convert|verify --old-root <旧根> --new-root <v6>`；cwd=`<v6>`；stdin 为打开的管道
//! （不写入）；stdout 逐行读（NDJSON 进度 → 调用方转 Tauri 事件；其它行转日志）；stderr 收集尾部。

use std::io::{BufRead as _, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde_json::{json, Value};

use super::state::MigPaths;

/// 迁移 CLI 的启动规格（`program` + 固定前置参数；测试可注入假脚本）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrateCli {
    pub program: PathBuf,
    pub base_args: Vec<String>,
}

/// 一次 CLI 运行结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliOutcome {
    pub success: bool,
    pub exit_code: Option<i32>,
    /// stderr 末尾（≤ 8KiB / 40 行），用于失败诊断（不含 stdout 的进度 JSON）。
    pub stderr_tail: String,
}

fn node_file_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

impl MigrateCli {
    /// 生产解析顺序：
    /// 1. `MYCHAT_KERNEL_DIR`（测试/诊断显式覆盖）；
    /// 2. `<resource_dir>/resources/kernel`（生产装配产物）；
    /// 3. `<CARGO_MANIFEST_DIR>/resources/kernel`（dev：`src-tauri/resources/kernel`）；
    /// 4. `node` 回退 PATH。
    ///
    /// CLI 入口优先取所选 kernel 目录下的 `@mychat/kernel-migrate/lib/cli.js`，否则回退仓库
    /// `sidecar/plugins/kernel-migrate/lib/cli.js`（W4-B 源码产物，未重新 assemble 时仍可跑）。
    ///
    /// # Errors
    /// 找不到 `kernel-migrate/lib/cli.js`。
    pub fn production(resource_dir: Option<&Path>) -> Result<Self, String> {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let repo_root = manifest_dir.parent().unwrap_or(manifest_dir);
        let mut kernel_dirs: Vec<PathBuf> = Vec::new();
        if let Ok(dir) = std::env::var("MYCHAT_KERNEL_DIR") {
            if !dir.trim().is_empty() {
                kernel_dirs.push(PathBuf::from(dir));
            }
        }
        if let Some(res) = resource_dir {
            kernel_dirs.push(crate::paths::kernel_dir(res));
        }
        kernel_dirs.push(manifest_dir.join("resources").join("kernel"));

        let mut node: Option<PathBuf> = None;
        let mut chosen_kernel: Option<PathBuf> = None;
        for k in &kernel_dirs {
            let candidate = k.join("node").join(node_file_name());
            if candidate.is_file() {
                node = Some(candidate);
                chosen_kernel = Some(k.clone());
                break;
            }
        }
        let mut cli_candidates: Vec<PathBuf> = Vec::new();
        if let Some(k) = &chosen_kernel {
            cli_candidates.push(k.join("app/node_modules/@mychat/kernel-migrate/lib/cli.js"));
        }
        for k in &kernel_dirs {
            cli_candidates.push(k.join("app/node_modules/@mychat/kernel-migrate/lib/cli.js"));
        }
        cli_candidates.push(repo_root.join("sidecar/plugins/kernel-migrate/lib/cli.js"));
        let cli = cli_candidates
            .into_iter()
            .find(|p| p.is_file())
            .ok_or_else(|| {
                format!(
                    "找不到 kernel-migrate CLI（已查找: {}）",
                    kernel_dirs
                        .iter()
                        .map(|k| k
                            .join("app/node_modules/@mychat/kernel-migrate/lib/cli.js")
                            .display()
                            .to_string())
                        .collect::<Vec<_>>()
                        .join(" ; ")
                )
            })?;
        let program = node.unwrap_or_else(|| PathBuf::from(node_file_name()));
        Ok(Self {
            program,
            base_args: vec![cli.to_string_lossy().into_owned()],
        })
    }

    /// 组装完整 argv（`base_args` + `--phase <phase> --old-root <old> --new-root <v6>` [+ `--force`]）。
    #[must_use]
    pub fn argv(&self, phase: &str, m: &MigPaths, force: bool) -> Vec<String> {
        let mut args = self.base_args.clone();
        args.extend([
            "--phase".to_string(),
            phase.to_string(),
            "--old-root".to_string(),
            m.old_root.to_string_lossy().into_owned(),
            "--new-root".to_string(),
            m.v6_root.to_string_lossy().into_owned(),
        ]);
        if force {
            args.push("--force".to_string());
        }
        args
    }
}

/// 解析 CLI stdout 的一行进度 JSON：`{"type":"progress",phase,entity,done,total}` 或
/// `{"progress":{...}}` → 归一化 `{phase, entity, done, total, percent?}`；非进度行 → `None`。
#[must_use]
pub fn parse_progress_line(line: &str) -> Option<Value> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let v: Value = serde_json::from_str(trimmed).ok()?;
    let p = if v.get("type").and_then(Value::as_str) == Some("progress") {
        &v
    } else if let Some(inner) = v.get("progress") {
        inner
    } else {
        return None;
    };
    let done = p.get("done").and_then(Value::as_u64).unwrap_or(0);
    let total = p.get("total").and_then(Value::as_u64).unwrap_or(0);
    let mut out = json!({
        "phase": p.get("phase").and_then(Value::as_str).unwrap_or("convert"),
        "entity": p.get("entity").and_then(Value::as_str).unwrap_or(""),
        "done": done,
        "total": total,
    });
    if let Some(percent) = done.saturating_mul(100).checked_div(total) {
        out["percent"] = json!(percent.min(100));
    }
    Some(out)
}

/// 跑一次 migrate CLI。`on_line` 收到每条非空 stdout 行（已去 `\r`/空白）。
///
/// # Errors
/// 启动子进程失败、等待失败。
pub fn run_cli(
    cli: &MigrateCli,
    m: &MigPaths,
    phase: &str,
    run_id: &str,
    force: bool,
    on_line: &mut dyn FnMut(&str),
) -> Result<CliOutcome, String> {
    use std::process::Command;
    let mut cmd = Command::new(&cli.program);
    cmd.args(cli.argv(phase, m, force));
    cmd.current_dir(&m.v6_root);
    for key in crate::gateway::supervisor::STRIPPED_ENV {
        cmd.env_remove(key);
    }
    cmd.env("MYCHAT_MIGRATION_DIR", &m.migration)
        .env("MYCHAT_RUN_ID", run_id)
        .env("DSH_HOME", &m.dsh_home)
        .env("DSH_AGENTS_HOME", m.dsh_home.join("agents"))
        .env("MYCHAT_DATA_ROOT", &m.v6_root)
        .env("NODE_ENV", "production")
        .env("DSH_TELEMETRY_DISABLED", "1")
        .env("NO_PROXY", crate::gateway::supervisor::NO_PROXY_LIST)
        .env("no_proxy", crate::gateway::supervisor::NO_PROXY_LIST);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::platform::hide_console_std(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "启动 kernel-migrate 子进程失败（{}）: {e}",
            cli.program.display()
        )
    })?;
    // stdin 保持打开（不写任何控制行；协议预留 NDJSON 控制）
    let stdin_keepalive = child.stdin.take();
    let stdout = child.stdout.take().ok_or("kernel-migrate stdout 不可用")?;
    let stderr = child.stderr.take().ok_or("kernel-migrate stderr 不可用")?;
    let stderr_handle = std::thread::Builder::new()
        .name("mychat-migrate-stderr".to_string())
        .spawn(move || {
            let mut tail: Vec<String> = Vec::new();
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let line = line.trim_end_matches('\r').to_string();
                tail.push(line);
                if tail.len() > 40 {
                    tail.remove(0);
                }
            }
            tail.join("\n")
        })
        .map_err(|e| format!("启动 stderr 读取线程失败: {e}"))?;
    {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let line = line.trim_end_matches('\r').to_string();
            if line.trim().is_empty() {
                continue;
            }
            on_line(&line);
        }
    }
    let status = child
        .wait()
        .map_err(|e| format!("等待 kernel-migrate 退出失败: {e}"))?;
    drop(stdin_keepalive);
    let stderr_tail = stderr_handle.join().unwrap_or_default();
    let mut tail = stderr_tail;
    if tail.len() > 8192 {
        let mut cut = tail.len() - 8192;
        while !tail.is_char_boundary(cut) {
            cut += 1;
        }
        tail = tail[cut..].to_string();
    }
    Ok(CliOutcome {
        success: status.success(),
        exit_code: status.code(),
        stderr_tail: tail,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_m(tag: &str) -> (PathBuf, MigPaths) {
        let base = std::env::temp_dir().join(format!(
            "my-chat-cli-test-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let old = base.join("com.my-chat");
        let m = MigPaths::from_roots(&old, &old.join("v6"));
        (base, m)
    }

    #[test]
    fn parse_progress_accepts_both_shapes_and_rejects_others() {
        let a = parse_progress_line(
            r#"{"type":"progress","phase":"convert","entity":"messages","done":3,"total":12}"#,
        )
        .unwrap();
        assert_eq!(
            a,
            json!({"phase":"convert","entity":"messages","done":3,"total":12,"percent":25})
        );
        let b = parse_progress_line(
            r#"{"progress":{"phase":"convert","entity":"sessions","done":1,"total":3}}"#,
        )
        .unwrap();
        assert_eq!(
            b,
            json!({"phase":"convert","entity":"sessions","done":1,"total":3,"percent":33})
        );
        // total=0/缺省 → 不含 percent
        let c =
            parse_progress_line(r#"{"type":"progress","entity":"x","done":0,"total":0}"#).unwrap();
        assert!(c.get("percent").is_none(), "{c}");
        assert_eq!(c["done"], 0);
        // 非进度
        assert!(parse_progress_line(r#"{"type":"result","phase":"convert","ok":true}"#).is_none());
        assert!(parse_progress_line("plain log line").is_none());
        assert!(parse_progress_line("{broken").is_none());
        assert!(parse_progress_line("").is_none());
    }

    #[test]
    fn argv_follows_frozen_cli_shape() {
        let (_base, m) = temp_m("argv");
        let cli = MigrateCli {
            program: PathBuf::from(r"C:\k\node\node.exe"),
            base_args: vec![r"C:\k\app\node_modules\@mychat\kernel-migrate\lib\cli.js".to_string()],
        };
        let argv = cli.argv("convert", &m, false);
        assert_eq!(
            argv[0],
            r"C:\k\app\node_modules\@mychat\kernel-migrate\lib\cli.js"
        );
        assert_eq!(argv[1], "--phase");
        assert_eq!(argv[2], "convert");
        assert_eq!(argv[3], "--old-root");
        assert_eq!(argv[4], m.old_root.to_string_lossy());
        assert_eq!(argv[5], "--new-root");
        assert_eq!(argv[6], m.v6_root.to_string_lossy());
        let argv_v = cli.argv("verify", &m, false);
        assert_eq!(argv_v[2], "verify");
        assert_eq!(argv_v.len(), 7, "无 force 时不追加 --force");
        let argv_f = cli.argv("convert", &m, true);
        assert_eq!(argv_f.len(), 8);
        assert_eq!(argv_f[7], "--force");
    }

    #[test]
    fn production_resolves_assembled_cli_and_node_from_repo() {
        // 仓库 dev 树：src-tauri/resources/kernel 下应有 node.exe 与 kernel-migrate 入口（assemble 产物）
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let kernel = manifest.join("resources").join("kernel");
        let assembled = kernel.join("app/node_modules/@mychat/kernel-migrate/lib/cli.js");
        let repo_cli = manifest
            .parent()
            .unwrap()
            .join("sidecar/plugins/kernel-migrate/lib/cli.js");
        if !assembled.is_file() && !repo_cli.is_file() {
            eprintln!(
                "跳过：kernel-migrate lib/cli.js 尚未由 W4-B 产出（{assembled:?} / {repo_cli:?}）"
            );
            return;
        }
        let cli = MigrateCli::production(None).expect("应解析到 kernel-migrate CLI");
        assert!(
            cli.base_args[0].ends_with("lib/cli.js"),
            "{:?}",
            cli.base_args
        );
        if kernel.join("node").join(node_file_name()).is_file() {
            assert!(cli.program.ends_with(node_file_name()), "{:?}", cli.program);
            assert!(cli.program.is_file());
        }
    }

    #[cfg(windows)]
    #[test]
    fn run_cli_streams_stdout_lines_and_captures_exit_and_stderr() {
        let (base, m) = temp_m("run");
        std::fs::create_dir_all(&m.v6_root).unwrap();
        let script = base.join("fake-migrate.cmd");
        std::fs::write(
            &script,
            "@echo off\r\necho {\"type\":\"progress\",\"phase\":\"convert\",\"entity\":\"messages\",\"done\":1,\"total\":2}\r\necho not-json-log\r\necho warn-line 1>&2\r\nexit /b 0\r\n",
        )
        .unwrap();
        let cli = MigrateCli {
            program: PathBuf::from("cmd.exe"),
            base_args: vec!["/C".to_string(), script.to_string_lossy().into_owned()],
        };
        let mut lines: Vec<String> = Vec::new();
        let out = run_cli(&cli, &m, "convert", "run-123", false, &mut |l| {
            lines.push(l.to_string());
        })
        .unwrap();
        assert!(out.success);
        assert_eq!(out.exit_code, Some(0));
        assert!(out.stderr_tail.contains("warn-line"), "{}", out.stderr_tail);
        assert_eq!(lines.len(), 2, "{lines:?}");
        let progress = parse_progress_line(&lines[0]).unwrap();
        assert_eq!(progress["entity"], "messages");
        assert_eq!(lines[1], "not-json-log");
        // 非 0 退出
        let bad = base.join("fake-fail.cmd");
        std::fs::write(&bad, "@echo off\r\necho boom 1>&2\r\nexit /b 5\r\n").unwrap();
        let cli_bad = MigrateCli {
            program: PathBuf::from("cmd.exe"),
            base_args: vec!["/C".to_string(), bad.to_string_lossy().into_owned()],
        };
        let out = run_cli(&cli_bad, &m, "verify", "run-123", false, &mut |_| {}).unwrap();
        assert!(!out.success);
        assert_eq!(out.exit_code, Some(5));
        assert!(out.stderr_tail.contains("boom"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn run_cli_reports_spawn_failure() {
        let (base, m) = temp_m("spawn-fail");
        std::fs::create_dir_all(&m.v6_root).unwrap();
        let cli = MigrateCli {
            program: base.join("no-such-program.exe"),
            base_args: vec![],
        };
        let err = run_cli(&cli, &m, "convert", "r", false, &mut |_| {}).unwrap_err();
        assert!(err.contains("启动 kernel-migrate 子进程失败"), "{err}");
        let _ = std::fs::remove_dir_all(&base);
    }
}
