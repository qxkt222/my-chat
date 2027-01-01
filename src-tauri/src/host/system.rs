//! host::system — 系统通知 / 剪贴板 / Windows SAPI 朗读（FREEZE §8.3：`host_notify_send`、
//! `host_clipboard_*` 3 条、`host_tts_speak`）。
//!
//! 实现路线：不新增 crate（§10.3），全部走系统自带的 `powershell.exe`（Windows PowerShell
//! 5.1：`System.Windows.Forms` / `System.Drawing` / `System.Speech`），子进程
//! `CREATE_NO_WINDOW` 隐藏控制台。脚本用 `-EncodedCommand`（UTF-16LE base64）传递，用户
//! 文本一律经**环境变量**（base64）传入并在脚本内解码 —— 不做字符串拼接，杜绝注入。

use std::process::Stdio;
use std::time::Duration;

use base64::Engine as _;

/// 通知标题/正文长度上限。
pub const MAX_NOTIFY_TITLE_CHARS: usize = 256;
pub const MAX_NOTIFY_BODY_CHARS: usize = 1024;
/// TTS 文本长度上限（字符）。
pub const MAX_TTS_CHARS: usize = 5000;
/// 剪贴板写入文本上限（字符）。
pub const MAX_CLIPBOARD_CHARS: usize = 2_000_000;

// ── PowerShell 脚本构造（纯函数，可单测）─────────────────────

/// 把脚本文本编码成 PowerShell `-EncodedCommand` 参数（UTF-16LE base64）。
#[must_use]
pub fn encode_ps(script: &str) -> String {
    let mut utf16 = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        utf16.extend_from_slice(&unit.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

/// `powershell.exe` 参数表（`-EncodedCommand` 形式）。
#[must_use]
pub fn powershell_args(script: &str) -> Vec<String> {
    vec![
        "-NoLogo".to_string(),
        "-NoProfile".to_string(),
        "-NonInteractive".to_string(),
        "-ExecutionPolicy".to_string(),
        "Bypass".to_string(),
        "-EncodedCommand".to_string(),
        encode_ps(script),
    ]
}

/// TTS 脚本（SAPI `System.Speech`）：文本在 `MC_TTS_TEXT_B64`（UTF-8→base64），音色在
/// `MC_TTS_VOICE`（可选）。
#[must_use]
pub fn tts_script(rate: i32, volume: i32) -> String {
    format!(
        "$ErrorActionPreference = 'Stop'\n\
         Add-Type -AssemblyName System.Speech\n\
         $s = New-Object System.Speech.Synthesis.SpeechSynthesizer\n\
         if ($env:MC_TTS_VOICE) {{ try {{ $s.SelectVoice($env:MC_TTS_VOICE) }} catch {{ }} }}\n\
         $s.Rate = {rate}\n\
         $s.Volume = {volume}\n\
         $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MC_TTS_TEXT_B64))\n\
         $s.Speak($text)\n\
         $s.Dispose()\n"
    )
}

/// 系统通知脚本（NotifyIcon 气泡）：标题/正文在 `MC_NOTIFY_TITLE` / `MC_NOTIFY_BODY`。
#[must_use]
pub fn notify_script() -> &'static str {
    "$ErrorActionPreference = 'SilentlyContinue'\n\
     Add-Type -AssemblyName System.Windows.Forms\n\
     Add-Type -AssemblyName System.Drawing\n\
     $n = New-Object System.Windows.Forms.NotifyIcon\n\
     $n.Icon = [System.Drawing.SystemIcons]::Information\n\
     $n.BalloonTipTitle = $env:MC_NOTIFY_TITLE\n\
     $n.BalloonTipText = $env:MC_NOTIFY_BODY\n\
     $n.Visible = $true\n\
     $n.ShowBalloonTip(5000)\n\
     Start-Sleep -Milliseconds 5500\n\
     $n.Dispose()\n"
}

/// 读剪贴板文本脚本（UTF-8 输出；空剪贴板输出空串）。
#[must_use]
pub fn clipboard_read_text_script() -> &'static str {
    "$ErrorActionPreference = 'SilentlyContinue'\n\
     [Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n\
     $t = Get-Clipboard -Raw -ErrorAction SilentlyContinue\n\
     if ($t -ne $null) { [Console]::Out.Write([string]$t) }\n"
}

/// 写剪贴板文本脚本：文本在 `MC_CLIP_TEXT_B64`。
#[must_use]
pub fn clipboard_write_text_script() -> &'static str {
    "$ErrorActionPreference = 'Stop'\n\
     $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:MC_CLIP_TEXT_B64))\n\
     Set-Clipboard -Value $text\n"
}

/// 读剪贴板图片脚本：有图片时输出 PNG 的 base64，没有则无输出。
#[must_use]
pub fn clipboard_read_image_script() -> &'static str {
    "$ErrorActionPreference = 'Stop'\n\
     Add-Type -AssemblyName System.Windows.Forms\n\
     Add-Type -AssemblyName System.Drawing\n\
     $img = [System.Windows.Forms.Clipboard]::GetImage()\n\
     if ($img -eq $null) { exit 0 }\n\
     $ms = New-Object System.IO.MemoryStream\n\
     $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)\n\
     [Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))\n"
}

// ── 输入清洗 ──────────────────────────────────────────────────

fn clean_text(input: &str, max_chars: usize, keep_newlines: bool) -> Result<String, String> {
    if input.trim().is_empty() {
        return Err("文本为空".to_string());
    }
    let cleaned: String = input
        .chars()
        .filter(|c| !c.is_control() || (keep_newlines && (*c == '\n' || *c == '\t')))
        .take(max_chars)
        .collect();
    Ok(cleaned)
}

/// TTS 入参边界：文本非空、≤5000 字符；rate ∈ [-10,10]（默认 0）；volume ∈ [0,100]（默认 100）；
/// 音色名可选、≤128 字符。
pub fn validate_tts_input(
    text: &str,
    rate: Option<i32>,
    volume: Option<i32>,
    voice: Option<&str>,
) -> Result<(String, i32, i32, Option<String>), String> {
    let cleaned = clean_text(text, MAX_TTS_CHARS, true)?;
    let rate = rate.unwrap_or(0).clamp(-10, 10);
    let volume = volume.unwrap_or(100).clamp(0, 100);
    let voice = voice
        .map(|v| {
            v.chars()
                .filter(|c| !c.is_control() && *c != '\0')
                .take(128)
                .collect::<String>()
        })
        .filter(|v| !v.trim().is_empty());
    if let Some(v) = &voice {
        if v.len() > 128 {
            return Err("音色名过长".to_string());
        }
    }
    Ok((cleaned, rate, volume, voice))
}

// ── PowerShell 执行 ───────────────────────────────────────────

fn b64_text(text: &str) -> String {
    base64::engine::general_purpose::STANDARD.encode(text.as_bytes())
}

async fn run_powershell(
    script: &str,
    envs: &[(String, String)],
    timeout: Duration,
) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.args(powershell_args(script))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in envs {
        cmd.env(k, v);
    }
    crate::platform::hide_console_tokio(&mut cmd);
    let child = cmd
        .spawn()
        .map_err(|e| format!("启动 powershell.exe 失败: {e}"))?;
    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(out)) if out.status.success() => {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        }
        Ok(Ok(out)) => {
            let err = String::from_utf8_lossy(&out.stderr);
            Err(format!(
                "powershell 退出码 {:?}: {}",
                out.status.code(),
                crate::http::truncate_for_error(&err)
            ))
        }
        Ok(Err(e)) => Err(format!("等待 powershell 失败: {e}")),
        Err(_) => Err(format!("powershell 超时（{}s）", timeout.as_secs())),
    }
}

// ── Tauri 命令 ────────────────────────────────────────────────

/// `host_notify_send(title, body)`：系统通知（NotifyIcon 气泡，后台进程 5.5s 后自退）。
#[tauri::command]
pub fn host_notify_send(title: String, body: String) -> Result<(), String> {
    let title = clean_text(&title, MAX_NOTIFY_TITLE_CHARS, false)?;
    let body = clean_text(&body, MAX_NOTIFY_BODY_CHARS, true)?;
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(powershell_args(notify_script()))
        .env("MC_NOTIFY_TITLE", &title)
        .env("MC_NOTIFY_BODY", &body)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::platform::hide_console_std(&mut cmd);
    cmd.spawn()
        .map(|_child| ())
        .map_err(|e| format!("启动通知进程失败: {e}"))
}

/// `host_clipboard_read_text()`：读剪贴板文本（无文本时返回空串）。
#[tauri::command]
pub async fn host_clipboard_read_text() -> Result<String, String> {
    let out = run_powershell(clipboard_read_text_script(), &[], Duration::from_secs(8)).await?;
    Ok(out.trim_end_matches('\0').to_string())
}

/// `host_clipboard_write_text(text)`。
#[tauri::command]
pub async fn host_clipboard_write_text(text: String) -> Result<(), String> {
    if text.is_empty() {
        return Err("文本为空".to_string());
    }
    if text.chars().count() > MAX_CLIPBOARD_CHARS {
        return Err(format!("文本过长（上限 {MAX_CLIPBOARD_CHARS} 字符）"));
    }
    let envs = vec![("MC_CLIP_TEXT_B64".to_string(), b64_text(&text))];
    run_powershell(clipboard_write_text_script(), &envs, Duration::from_secs(8))
        .await
        .map(|_| ())
}

/// `host_clipboard_read_image()`：读剪贴板图片 → PNG 的 base64；没有图片返回 `null`。
#[tauri::command]
pub async fn host_clipboard_read_image() -> Result<Option<String>, String> {
    let out = run_powershell(clipboard_read_image_script(), &[], Duration::from_secs(10)).await?;
    let trimmed = out.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .map_err(|e| format!("剪贴板图片编码非法: {e}"))?;
    const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";
    if !bytes.starts_with(PNG_MAGIC) {
        return Err("剪贴板图片不是 PNG".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

/// `host_tts_speak(text, rate?, volume?, voice?)`：Windows SAPI 朗读（阻塞到读完）。
#[tauri::command]
pub async fn host_tts_speak(
    text: String,
    rate: Option<i32>,
    volume: Option<i32>,
    voice: Option<String>,
) -> Result<(), String> {
    let (text, rate, volume, voice) = validate_tts_input(&text, rate, volume, voice.as_deref())?;
    let mut envs = vec![("MC_TTS_TEXT_B64".to_string(), b64_text(&text))];
    if let Some(v) = voice {
        envs.push(("MC_TTS_VOICE".to_string(), v));
    }
    if cfg!(not(windows)) {
        return Err("host_tts_speak 目前仅支持 Windows SAPI（System.Speech）".to_string());
    }
    // 朗读时长随文本增长：基准 15s + 每字符 250ms，封顶 180s。
    let timeout = Duration::from_millis(15_000 + (text.chars().count() as u64) * 250)
        .min(Duration::from_secs(180));
    run_powershell(&tts_script(rate, volume), &envs, timeout)
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_ps_is_utf16le_base64() {
        let encoded = encode_ps("hi");
        // "hi" UTF-16LE = 68 00 69 00
        assert_eq!(encoded, "aABpAA==");
        // 解码回来一致（含中文与引号）
        let script = "Write-Output '你好\"x\"'";
        let dec = base64::engine::general_purpose::STANDARD
            .decode(encode_ps(script))
            .unwrap();
        let units: Vec<u16> = dec
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        assert_eq!(String::from_utf16(&units).unwrap(), script);
    }

    #[test]
    fn powershell_args_use_encoded_command_and_noninteractive() {
        let args = powershell_args("x");
        assert!(args.contains(&"-NoProfile".to_string()));
        assert!(args.contains(&"-NonInteractive".to_string()));
        assert!(args.contains(&"-EncodedCommand".to_string()));
        assert_eq!(args.last().unwrap(), &encode_ps("x"));
    }

    #[test]
    fn tts_script_embeds_only_numeric_rate_volume() {
        let s = tts_script(-3, 80);
        assert!(s.contains("$s.Rate = -3"));
        assert!(s.contains("$s.Volume = 80"));
        assert!(s.contains("System.Speech"));
        assert!(s.contains("MC_TTS_TEXT_B64"));
        assert!(s.contains("$s.Speak($text)"));
    }

    #[test]
    fn tts_input_is_clamped_and_empty_rejected() {
        assert!(validate_tts_input("   ", None, None, None).is_err());
        let (text, rate, vol, voice) = validate_tts_input(
            "你好\n世界",
            Some(99),
            Some(999),
            Some(" Microsoft Huihui Desktop "),
        )
        .unwrap();
        assert_eq!(text, "你好\n世界");
        assert_eq!(rate, 10);
        assert_eq!(vol, 100);
        assert_eq!(voice.as_deref(), Some(" Microsoft Huihui Desktop "));
        let (_, rate, vol, voice) =
            validate_tts_input("x", Some(-99), Some(-5), Some("   ")).unwrap();
        assert_eq!(rate, -10);
        assert_eq!(vol, 0);
        assert!(voice.is_none());
        // 超长文本截断到上限
        let long = "字".repeat(MAX_TTS_CHARS + 100);
        let (t, _, _, _) = validate_tts_input(&long, None, None, None).unwrap();
        assert_eq!(t.chars().count(), MAX_TTS_CHARS);
    }

    #[test]
    fn notify_and_clipboard_scripts_read_env_and_never_interpolate() {
        assert!(notify_script().contains("$env:MC_NOTIFY_TITLE"));
        assert!(notify_script().contains("$env:MC_NOTIFY_BODY"));
        assert!(clipboard_write_text_script().contains("$env:MC_CLIP_TEXT_B64"));
        assert!(clipboard_read_text_script().contains("Get-Clipboard"));
        assert!(clipboard_read_image_script().contains("Clipboard]::GetImage()"));
        // 用户文本（含引号/命令分隔符）只出现在 env base64 里，不出现在脚本里
        let evil = "a'; Remove-Item C:\\ -Recurse; '";
        let b64 = b64_text(evil);
        assert!(!b64.contains('\''));
        let script = tts_script(0, 100);
        assert!(!script.contains(evil));
    }

    #[test]
    fn notify_send_rejects_empty_title() {
        assert!(host_notify_send("  ".into(), "body".into()).is_err());
        assert!(host_notify_send("t".into(), "  ".into()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn powershell_encoded_command_runs() {
        // 真调一次 PowerShell（不依赖网络/UI）：验证 -EncodedCommand 编码与输出。
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let out = rt.block_on(run_powershell(
            "Write-Output 'pong-ok'",
            &[],
            Duration::from_secs(20),
        ));
        match out {
            Ok(s) => assert_eq!(s.trim(), "pong-ok"),
            Err(e) => panic!("powershell 调用失败: {e}"),
        }
    }
}
