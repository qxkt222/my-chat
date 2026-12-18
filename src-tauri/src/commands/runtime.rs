// commands/runtime.rs — 内置运行时发现
//
// 应用自带 llama-server.exe 与 sd-server.exe（随安装包分发），用户无需另行安装。
// 这里只做「找得到就返回绝对路径」：不下载、不校验版本，交给上层启动逻辑。
//
// 开发模式（cargo run / tauri dev）下 `resource_dir()` 往往不等于仓库目录，
// 因此资源目录命中不了时回退到 `CARGO_MANIFEST_DIR/resources/...`。

use serde::Serialize;
use std::path::Path;
use tauri::Manager;

/// 相对资源目录的内置 llama.cpp 服务端路径。
const LLAMA_SERVER_REL: &str = "resources/llama/llama-server.exe";

/// 相对资源目录的内置 sd.cpp 服务端路径。
const SD_SERVER_REL: &str = "resources/sdcpp/sd-server.exe";

/// 相对应用数据目录的可选组件 llama.cpp 服务端路径（性能诊断页安装）。
const LLAMA_COMPONENT_REL: &str = "components/llama/llama-server.exe";

/// 相对应用数据目录的可选组件 sd.cpp 服务端路径（性能诊断页安装）。
const SD_COMPONENT_REL: &str = "components/sdcpp/sd-server.exe";

/// 前端可见的内置运行时路径。找不到的项为 `None`（例如裁剪过的安装包）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundledRuntimes {
    pub llama_server: Option<String>,
    pub sd_server: Option<String>,
}

/// 单个运行时的解析：资源目录 → `<app_data>/components/...` → 开发目录；
/// 都不是普通文件则 `None`。
fn resolve_one(
    resource_dir: &Path,
    app_data: Option<&Path>,
    dev_dir: &Path,
    rel: &str,
    component_rel: &str,
) -> Option<String> {
    let bundled = resource_dir.join(rel);
    if bundled.is_file() {
        return Some(bundled.to_string_lossy().into_owned());
    }
    if let Some(data) = app_data {
        let component = data.join(component_rel);
        if component.is_file() {
            return Some(component.to_string_lossy().into_owned());
        }
    }
    let dev = dev_dir.join(rel);
    if dev.is_file() {
        return Some(dev.to_string_lossy().into_owned());
    }
    None
}

/// 纯函数：给定资源目录、应用数据目录（可选）与开发回退根目录，解析两个内置运行时。
///
/// 候选顺序：`resource_dir/resources/...` → `<app_data>/components/...` →
/// `CARGO_MANIFEST_DIR/resources/...`。抽成纯函数是为了单测能注入临时目录。
#[must_use]
pub(crate) fn resolve_bundled_with(
    resource_dir: &Path,
    app_data: Option<&Path>,
    dev_dir: &Path,
) -> BundledRuntimes {
    BundledRuntimes {
        llama_server: resolve_one(
            resource_dir,
            app_data,
            dev_dir,
            LLAMA_SERVER_REL,
            LLAMA_COMPONENT_REL,
        ),
        sd_server: resolve_one(
            resource_dir,
            app_data,
            dev_dir,
            SD_SERVER_REL,
            SD_COMPONENT_REL,
        ),
    }
}

/// 兼容入口：不传 `app_data`（跳过 `<app_data>/components` 候选）。
#[must_use]
pub(crate) fn resolve_bundled(resource_dir: &Path, dev_dir: &Path) -> BundledRuntimes {
    resolve_bundled_with(resource_dir, None, dev_dir)
}

/// 查询应用自带运行时路径；找不到的项返回 `null`。
#[tauri::command]
#[must_use]
pub fn bundled_runtimes(app: tauri::AppHandle) -> BundledRuntimes {
    let resource_dir = app.path().resource_dir().unwrap_or_default();
    let app_data = crate::app_data_dir();
    resolve_bundled_with(
        &resource_dir,
        Some(&app_data),
        Path::new(env!("CARGO_MANIFEST_DIR")),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let p = std::env::temp_dir().join(format!(
            "my-chat-runtime-test-{tag}-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir_all(&p).expect("创建临时目录");
        p
    }

    /// 在 `base` 下按相对路径造一个占位文件。
    fn place(base: &Path, rel: &str) {
        let path = base.join(rel);
        std::fs::create_dir_all(path.parent().expect("有父目录")).expect("创建父目录");
        std::fs::write(&path, b"fake").expect("写占位文件");
    }

    #[test]
    fn finds_both_runtimes_in_resource_dir() {
        let root = temp_dir("bundled");
        let res = root.join("resource");
        let dev = root.join("dev");
        place(&res, LLAMA_SERVER_REL);
        place(&res, SD_SERVER_REL);
        std::fs::create_dir_all(&dev).expect("创建开发目录");

        let got = resolve_bundled(&res, &dev);
        assert_eq!(
            got.llama_server.as_deref(),
            Some(res.join(LLAMA_SERVER_REL).to_string_lossy().as_ref())
        );
        assert_eq!(
            got.sd_server.as_deref(),
            Some(res.join(SD_SERVER_REL).to_string_lossy().as_ref())
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn falls_back_to_dev_dir_when_resources_empty() {
        let root = temp_dir("fallback");
        let res = root.join("resource");
        let dev = root.join("dev");
        std::fs::create_dir_all(&res).expect("创建资源目录");
        place(&dev, LLAMA_SERVER_REL);
        place(&dev, SD_SERVER_REL);

        let got = resolve_bundled(&res, &dev);
        assert_eq!(
            got.llama_server.as_deref(),
            Some(dev.join(LLAMA_SERVER_REL).to_string_lossy().as_ref()),
            "资源目录缺失时应回退到开发目录"
        );
        assert!(got.sd_server.is_some(), "sd-server 同样应回退");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 资源目录优先：两边都存在时必须返回资源目录里的那个。
    #[test]
    fn prefers_resource_dir_over_dev_dir() {
        let root = temp_dir("prefer");
        let res = root.join("resource");
        let dev = root.join("dev");
        place(&res, SD_SERVER_REL);
        place(&dev, SD_SERVER_REL);

        let got = resolve_bundled(&res, &dev);
        assert_eq!(
            got.sd_server.as_deref(),
            Some(res.join(SD_SERVER_REL).to_string_lossy().as_ref())
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_runtimes_are_none() {
        let root = temp_dir("missing");
        let res = root.join("resource");
        let dev = root.join("dev");
        std::fs::create_dir_all(&res).expect("创建资源目录");
        std::fs::create_dir_all(&dev).expect("创建开发目录");

        let got = resolve_bundled(&res, &dev);
        assert!(got.llama_server.is_none());
        assert!(got.sd_server.is_none());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 目录不能冒充可执行文件。
    #[test]
    fn directory_is_not_a_runtime() {
        let root = temp_dir("dir");
        let res = root.join("resource");
        let dev = root.join("dev");
        std::fs::create_dir_all(res.join(LLAMA_SERVER_REL)).expect("造同名目录");
        std::fs::create_dir_all(&dev).expect("创建开发目录");

        let got = resolve_bundled(&res, &dev);
        assert!(got.llama_server.is_none(), "目录不是普通文件，必须视为缺失");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 可选组件装在 `<app_data>/components/<llama|sdcpp>/` 时应被命中。
    #[test]
    fn finds_runtime_in_app_data_components() {
        let root = temp_dir("components");
        let res = root.join("resource");
        let data = root.join("data");
        let dev = root.join("dev");
        std::fs::create_dir_all(&res).expect("创建资源目录");
        std::fs::create_dir_all(&dev).expect("创建开发目录");
        place(&data, LLAMA_COMPONENT_REL);
        place(&data, SD_COMPONENT_REL);

        let got = resolve_bundled_with(&res, Some(&data), &dev);
        assert_eq!(
            got.llama_server.as_deref(),
            Some(data.join(LLAMA_COMPONENT_REL).to_string_lossy().as_ref()),
            "components/llama 应命中"
        );
        assert_eq!(
            got.sd_server.as_deref(),
            Some(data.join(SD_COMPONENT_REL).to_string_lossy().as_ref()),
            "components/sdcpp 应命中"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 资源目录优先于 `<app_data>/components`。
    #[test]
    fn prefers_resource_dir_over_app_data_components() {
        let root = temp_dir("prefer-res");
        let res = root.join("resource");
        let data = root.join("data");
        let dev = root.join("dev");
        std::fs::create_dir_all(&dev).expect("创建开发目录");
        place(&res, LLAMA_SERVER_REL);
        place(&data, LLAMA_COMPONENT_REL);
        place(&data, SD_COMPONENT_REL);

        let got = resolve_bundled_with(&res, Some(&data), &dev);
        assert_eq!(
            got.llama_server.as_deref(),
            Some(res.join(LLAMA_SERVER_REL).to_string_lossy().as_ref()),
            "resource_dir 优先"
        );
        assert_eq!(
            got.sd_server.as_deref(),
            Some(data.join(SD_COMPONENT_REL).to_string_lossy().as_ref()),
            "resource_dir 缺失的项继续落到 components"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// `<app_data>/components` 优先于开发回退目录。
    #[test]
    fn prefers_app_data_components_over_dev_dir() {
        let root = temp_dir("prefer-comp");
        let res = root.join("resource");
        let data = root.join("data");
        let dev = root.join("dev");
        std::fs::create_dir_all(&res).expect("创建资源目录");
        place(&dev, LLAMA_SERVER_REL);
        place(&data, LLAMA_COMPONENT_REL);

        let got = resolve_bundled_with(&res, Some(&data), &dev);
        assert_eq!(
            got.llama_server.as_deref(),
            Some(data.join(LLAMA_COMPONENT_REL).to_string_lossy().as_ref()),
            "components 优先于 dev 回退"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
