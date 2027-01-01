//! paths.rs — 0.6.0 数据根 / 内核资源路径的唯一来源（FREEZE §2.2 / C1 / F1）。
//!
//! 两套根：
//! - `old_root`：`%APPDATA%\com.my-chat`（v0.5.0 旧根；0.6.0 只读，唯一可写例外是共享的
//!   `components\` 二进制目录）。
//! - `v6_root`：`%APPDATA%\com.my-chat\v6`（0.6.0 唯一写入面）。
//!
//! 手算 `%APPDATA%`（与 Tauri identifier `com.my-chat.app` 无关），沿用旧
//! `db/instance.rs` 的口径：`APPDATA` → 回退 `USERPROFILE\AppData\Roaming`。

use std::path::{Path, PathBuf};

/// 旧数据根目录名（`%APPDATA%\com.my-chat`）。
pub const OLD_ROOT_DIR_NAME: &str = "com.my-chat";
/// 0.6.0 新根目录名（旧根下的 `v6\`）。
pub const V6_DIR_NAME: &str = "v6";

/// 0.6.0 路径集合。只做路径计算，不创建目录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    /// `%APPDATA%\com.my-chat`（旧根，只读；`components\` 例外）。
    pub old_root: PathBuf,
    /// `%APPDATA%\com.my-chat\v6`（0.6.0 唯一写入面）。
    pub v6_root: PathBuf,
}

impl Paths {
    /// 以旧根为锚点构造（测试注入临时目录用）。
    #[must_use]
    pub fn new(old_root: PathBuf) -> Self {
        let v6_root = old_root.join(V6_DIR_NAME);
        Self { old_root, v6_root }
    }

    /// 运行期默认路径（读进程环境 `APPDATA`）。
    #[must_use]
    pub fn from_env() -> Self {
        Self::new(env_old_root())
    }

    // ── v6 根 ────────────────────────────────────────────────
    /// DSH_HOME = `v6\dsh-home`（sidecar 独占）。
    #[must_use]
    pub fn dsh_home(&self) -> PathBuf {
        self.v6_root.join("dsh-home")
    }

    /// DSH_AGENTS_HOME = `v6\dsh-home\agents`（显式传入，绝不落 `~/.agents`）。
    #[must_use]
    pub fn dsh_agents_home(&self) -> PathBuf {
        self.dsh_home().join("agents")
    }

    /// SESSIONS_ROOT = `v6\dsh-home\sessions`。
    #[must_use]
    pub fn sessions_root(&self) -> PathBuf {
        self.dsh_home().join("sessions")
    }

    /// STORAGE_ROOT = `v6\dsh-home\data`（C1；不是 DSH 默认的 `storages`）。
    #[must_use]
    pub fn storage_root(&self) -> PathBuf {
        self.dsh_home().join("data")
    }

    /// ATTACH_ROOT = `v6\dsh-home\attachments`。
    #[must_use]
    pub fn attachments_root(&self) -> PathBuf {
        self.dsh_home().join("attachments")
    }

    /// `v6\dsh-home\profiles\mychat`（Rust supervisor 启动前自愈写入的引导目录）。
    #[must_use]
    pub fn profile_dir(&self) -> PathBuf {
        self.dsh_home().join("profiles").join("mychat")
    }

    /// home 级 overlay：`v6\dsh-home\cordis.patch.yml`（只归 `@mychat/kernel-overlay` 写，R19）。
    #[must_use]
    #[allow(dead_code)] // 契约路径访问器（W4/W5 与单测使用）
    pub fn home_overlay(&self) -> PathBuf {
        self.dsh_home().join("cordis.patch.yml")
    }

    /// VAULT = `v6\secrets\vault.json`（仅 Rust 读写）。
    #[must_use]
    pub fn secrets_dir(&self) -> PathBuf {
        self.v6_root.join("secrets")
    }

    /// `v6\secrets\vault.json`。
    #[must_use]
    #[allow(dead_code)] // 契约路径访问器（W4-A vault 使用）
    pub fn vault_path(&self) -> PathBuf {
        self.secrets_dir().join("vault.json")
    }

    /// FILES_ROOT = `v6\files`。
    #[must_use]
    pub fn files_root(&self) -> PathBuf {
        self.v6_root.join("files")
    }

    /// MIG_ROOT = `v6\migration`。
    #[must_use]
    pub fn migration_dir(&self) -> PathBuf {
        self.v6_root.join("migration")
    }

    /// WORKSPACE = `v6\workspace`（sidecar 进程 cwd + 新会话默认目录）。
    #[must_use]
    pub fn workspace_dir(&self) -> PathBuf {
        self.v6_root.join("workspace")
    }

    /// LOGS = `v6\logs`（`kernel.log`、`chat_errors.log`）。
    #[must_use]
    pub fn logs_dir(&self) -> PathBuf {
        self.v6_root.join("logs")
    }

    /// 内核 stderr/stdout 日志：`v6\logs\kernel.log`（5MB×3 轮转）。
    #[must_use]
    pub fn kernel_log(&self) -> PathBuf {
        self.logs_dir().join("kernel.log")
    }

    /// 应用错误日志：`v6\logs\chat_errors.log`（旧名保留，`read_log_tail` 读它）。
    #[must_use]
    pub fn app_log(&self) -> PathBuf {
        self.logs_dir().join("chat_errors.log")
    }

    /// REPORTS = `v6\reports`。
    #[must_use]
    pub fn reports_dir(&self) -> PathBuf {
        self.v6_root.join("reports")
    }

    /// UPDATES = `v6\updates`。
    #[must_use]
    pub fn updates_dir(&self) -> PathBuf {
        self.v6_root.join("updates")
    }

    /// 自动保护的恢复前快照存放处：`v6\backups\pre-restore\`。
    ///
    /// 不写旧根（FREEZE §12.3 旧根只读）；不在 `v6` 的备份快照拷贝范围内
    /// （`backup` 模块把顶层 `backups` 排除，避免快照套娃）。
    #[must_use]
    pub fn backups_dir(&self) -> PathBuf {
        self.v6_root.join("backups")
    }

    /// 过渡期 Rust 侧 UI 小配置（whisper 模型档位 / WebDAV 配置）：
    /// `v6\settings\ui-kv.json`。W4/W5 把对应设置域接好之前的临时落脚点。
    #[must_use]
    pub fn ui_kv_path(&self) -> PathBuf {
        self.v6_root.join("settings").join("ui-kv.json")
    }

    /// 旧根共享二进制目录：`%APPDATA%\com.my-chat\components`（R3，唯一可写的旧根子目录）。
    #[must_use]
    #[allow(dead_code)] // 契约路径访问器（W4/W5 与单测使用）
    pub fn components_dir(&self) -> PathBuf {
        self.old_root.join("components")
    }

    /// 预建 v6 基础目录（sidecar 启动前由 supervisor 调用，幂等）。
    ///
    /// 只建目录，不写任何文件；失败向上返回（磁盘/权限问题）。
    pub fn ensure_v6_dirs(&self) -> std::io::Result<()> {
        for d in [
            self.dsh_home(),
            self.dsh_agents_home(),
            self.sessions_root(),
            self.storage_root(),
            self.attachments_root(),
            self.profile_dir(),
            self.workspace_dir(),
            self.logs_dir(),
            self.files_root(),
            self.reports_dir(),
            self.updates_dir(),
            self.migration_dir(),
        ] {
            std::fs::create_dir_all(d)?;
        }
        Ok(())
    }
}

/// 旧根：`%APPDATA%\com.my-chat`（手算，不依赖 Tauri path API）。
#[must_use]
pub fn env_old_root() -> PathBuf {
    let base = std::env::var("APPDATA").map_or_else(
        |_| {
            let home = std::env::var("USERPROFILE").unwrap_or_default();
            PathBuf::from(home).join("AppData").join("Roaming")
        },
        PathBuf::from,
    );
    base.join(OLD_ROOT_DIR_NAME)
}

/// 运行期默认路径集合。
#[must_use]
pub fn default_paths() -> Paths {
    Paths::from_env()
}

// ── 内核资源（安装目录只读）────────────────────────────────

/// `<resource_dir>\resources\kernel`。
///
/// 注意 Tauri 的 `app.path().resource_dir()` 在 Windows 上返回的是 **exe 所在目录**
/// （安装根 / `target\debug`），而 `tauri.conf.json` 的 `bundle.resources` 条目
/// `resources/kernel/**/*` 按原相对路径落盘（与旧 `runtime.rs` 的
/// `resource_dir.join("resources/llama/...")` 同一口径），所以这里要补 `resources` 一层。
#[must_use]
pub fn kernel_dir(resource_dir: &Path) -> PathBuf {
    resource_dir.join("resources").join("kernel")
}

/// F1：`<resource_dir>\kernel\node\node.exe`（非 Windows 预留 `node`）。
#[must_use]
pub fn kernel_node_exe(resource_dir: &Path) -> PathBuf {
    #[cfg(windows)]
    let name = "node.exe";
    #[cfg(not(windows))]
    let name = "node";
    kernel_dir(resource_dir).join("node").join(name)
}

/// F1：`<resource_dir>\kernel\app\node_modules\@deepseek-ai\dsh\lib\bin.js`。
#[must_use]
pub fn kernel_bin_js(resource_dir: &Path) -> PathBuf {
    kernel_dir(resource_dir)
        .join("app")
        .join("node_modules")
        .join("@deepseek-ai")
        .join("dsh")
        .join("lib")
        .join("bin.js")
}

/// R19：预启动 overlay 编译器入口 `kernel\app\node_modules\@mychat\kernel-overlay\lib\cli.js`。
#[must_use]
pub fn kernel_overlay_cli(resource_dir: &Path) -> PathBuf {
    kernel_dir(resource_dir)
        .join("app")
        .join("node_modules")
        .join("@mychat")
        .join("kernel-overlay")
        .join("lib")
        .join("cli.js")
}

/// 内核资源是否已装配（node.exe 与 bin.js 都在）。
#[must_use]
#[allow(dead_code)] // 诊断/后续波使用
pub fn kernel_assets_present(resource_dir: &Path) -> bool {
    kernel_node_exe(resource_dir).is_file() && kernel_bin_js(resource_dir).is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v6_layout_matches_freeze_c1() {
        let p = Paths::new(PathBuf::from(r"C:\Users\u\AppData\Roaming\com.my-chat"));
        let v6 = r"C:\Users\u\AppData\Roaming\com.my-chat\v6";
        assert_eq!(p.v6_root, PathBuf::from(v6));
        assert_eq!(p.dsh_home(), PathBuf::from(v6).join("dsh-home"));
        assert_eq!(
            p.dsh_agents_home(),
            PathBuf::from(v6).join("dsh-home").join("agents")
        );
        assert_eq!(
            p.sessions_root(),
            PathBuf::from(v6).join("dsh-home").join("sessions")
        );
        assert_eq!(
            p.storage_root(),
            PathBuf::from(v6).join("dsh-home").join("data")
        );
        assert_eq!(
            p.attachments_root(),
            PathBuf::from(v6).join("dsh-home").join("attachments")
        );
        assert_eq!(
            p.vault_path(),
            PathBuf::from(v6).join("secrets").join("vault.json")
        );
        assert_eq!(p.files_root(), PathBuf::from(v6).join("files"));
        assert_eq!(p.migration_dir(), PathBuf::from(v6).join("migration"));
        assert_eq!(p.workspace_dir(), PathBuf::from(v6).join("workspace"));
        assert_eq!(p.logs_dir(), PathBuf::from(v6).join("logs"));
        assert_eq!(
            p.kernel_log(),
            PathBuf::from(v6).join("logs").join("kernel.log")
        );
        assert_eq!(p.reports_dir(), PathBuf::from(v6).join("reports"));
        assert_eq!(p.updates_dir(), PathBuf::from(v6).join("updates"));
        assert_eq!(
            p.profile_dir(),
            PathBuf::from(v6)
                .join("dsh-home")
                .join("profiles")
                .join("mychat")
        );
        assert_eq!(
            p.home_overlay(),
            PathBuf::from(v6).join("dsh-home").join("cordis.patch.yml")
        );
    }

    #[test]
    fn components_stay_in_old_root() {
        let p = Paths::new(PathBuf::from(r"C:\data\com.my-chat"));
        assert_eq!(
            p.components_dir(),
            PathBuf::from(r"C:\data\com.my-chat\components")
        );
    }

    #[test]
    fn kernel_resource_paths_follow_f1() {
        // tauri `resource_dir()` = exe 目录（安装根）；resources 保留 `resources/` 前缀落盘。
        let res = Path::new(r"C:\Program Files\My Chat");
        let k = res.join("resources").join("kernel");
        assert_eq!(kernel_dir(res), k);
        assert_eq!(
            kernel_bin_js(res),
            k.join("app/node_modules/@deepseek-ai/dsh/lib/bin.js")
        );
        assert_eq!(
            kernel_overlay_cli(res),
            k.join("app/node_modules/@mychat/kernel-overlay/lib/cli.js")
        );
        #[cfg(windows)]
        assert_eq!(kernel_node_exe(res), k.join("node/node.exe"));
    }

    #[test]
    fn ensure_v6_dirs_creates_layout_and_is_idempotent() {
        let base = std::env::temp_dir().join(format!(
            "my-chat-paths-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        let p = Paths::new(base.clone());
        p.ensure_v6_dirs().expect("应创建 v6 目录");
        for d in [
            p.dsh_home(),
            p.dsh_agents_home(),
            p.sessions_root(),
            p.storage_root(),
            p.attachments_root(),
            p.profile_dir(),
            p.workspace_dir(),
            p.logs_dir(),
            p.files_root(),
            p.reports_dir(),
            p.updates_dir(),
            p.migration_dir(),
        ] {
            assert!(d.is_dir(), "缺目录 {}", d.display());
        }
        // 落点必须在 v6 内，不能写到旧根其它位置
        assert!(p.dsh_home().starts_with(&p.v6_root));
        p.ensure_v6_dirs().expect("重复调用应幂等");
        let _ = std::fs::remove_dir_all(&base);
    }
}
