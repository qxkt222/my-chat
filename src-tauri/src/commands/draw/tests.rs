// src/commands/draw.rs :: `tests` tests (split from the original file)

use super::{
    append_with_cap, decode_b64_image, parse_size, render_workflow, sniff_image_mime,
    strip_data_url, unique_image_name, DrawRequest, DEFAULT_COMFY_WORKFLOW,
};
use base64::Engine;

fn request() -> DrawRequest {
    DrawRequest {
        engine: "comfyui".to_string(),
        base_url: "http://127.0.0.1:8188".to_string(),
        api_key: None,
        model: Some("sd_xl_base_1.0.safetensors".to_string()),
        prompt: "a cat".to_string(),
        negative_prompt: Some("blurry".to_string()),
        size: "768x512".to_string(),
        steps: Some(28),
        cfg_scale: Some(6.5),
        seed: Some(42),
        sampler: Some("dpmpp_2m".to_string()),
        workflow_json: None,
    }
}

#[test]
fn append_with_cap_aborts_oversized_stream() {
    let mut buf = Vec::new();
    append_with_cap(&mut buf, &[1, 2, 3], 8).expect("未超限应通过");
    append_with_cap(&mut buf, &[4, 5, 6, 7, 8], 8).expect("恰好 8 字节应通过");
    let err = append_with_cap(&mut buf, &[9], 8).expect_err("第 9 字节必须中止");
    assert!(
        err.contains("32") || err.contains("上限"),
        "错误需说明大小上限"
    );
    assert_eq!(buf.len(), 8, "超限片不能写进缓冲");
}

/// T-076 验收：并发同毫秒不覆盖（UUID 名互不相同），扩展名跟随真实格式。
#[test]
fn unique_image_name_never_collides_and_matches_mime() {
    fn extension(name: &str) -> String {
        std::path::Path::new(name)
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_string()
    }
    let first = unique_image_name("image/png");
    let second = unique_image_name("image/png");
    assert_ne!(first, second, "两次落盘名必须不同");
    assert!(first.starts_with("gen-"), "{first}");
    assert!(extension(&first).eq_ignore_ascii_case("png"), "{first}");
    assert!(extension(&unique_image_name("image/jpeg")).eq_ignore_ascii_case("jpg"));
    assert!(extension(&unique_image_name("image/webp")).eq_ignore_ascii_case("webp"));
    assert!(extension(&unique_image_name("image/gif")).eq_ignore_ascii_case("gif"));
}

#[test]
fn sniff_image_mime_detects_png_jpeg_and_rejects_html() {
    let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00];
    assert_eq!(sniff_image_mime(&png), Some("image/png"));
    let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 0x00];
    assert_eq!(sniff_image_mime(&jpeg), Some("image/jpeg"));
    assert_eq!(sniff_image_mime(b"<html>oops</html>"), None);
    assert_eq!(sniff_image_mime(b""), None);
}

#[test]
fn strip_data_url_removes_prefix_variants() {
    assert_eq!(
        strip_data_url("data:image/png;base64,iVBORw0KGgo="),
        "iVBORw0KGgo="
    );
    assert_eq!(strip_data_url(" iVBORw0KGgo= "), "iVBORw0KGgo=");
    assert_eq!(
        strip_data_url("data:text/plain,hello"),
        "data:text/plain,hello"
    );
}

#[test]
fn decode_b64_image_roundtrips_png_header() {
    let bytes = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    let decoded = decode_b64_image(&format!("data:image/png;base64,{encoded}"))
        .expect("合法 base64 必须解码成功");
    assert_eq!(decoded, bytes);
    assert!(decode_b64_image("not base64!!").is_err());
}

#[test]
fn parse_size_parses_and_falls_back() {
    assert_eq!(parse_size("1024x768"), (1024, 768));
    assert_eq!(parse_size("512X512"), (512, 512));
    assert_eq!(parse_size("garbage"), (1024, 1024));
    assert_eq!(parse_size("99999x10"), (1024, 1024));
}

#[test]
fn render_workflow_escapes_prompt_and_stays_valid_json() {
    let mut req = request();
    req.prompt = "quote \" newline\n brace } {{seed}}".to_string();
    let rendered = render_workflow(DEFAULT_COMFY_WORKFLOW, &req);
    let parsed: serde_json::Value =
        serde_json::from_str(&rendered).expect("替换后必须仍是合法 JSON");
    assert_eq!(parsed["6"]["inputs"]["text"], req.prompt);
    assert_eq!(parsed["7"]["inputs"]["text"], "blurry");
    assert_eq!(parsed["5"]["inputs"]["width"], 768);
    assert_eq!(parsed["5"]["inputs"]["height"], 512);
    assert_eq!(parsed["3"]["inputs"]["seed"], 42);
    assert_eq!(parsed["3"]["inputs"]["steps"], 28);
    assert_eq!(parsed["3"]["inputs"]["sampler_name"], "dpmpp_2m");
    assert_eq!(
        parsed["4"]["inputs"]["ckpt_name"],
        "sd_xl_base_1.0.safetensors"
    );
}

#[test]
fn draw_request_deserializes_camel_case() {
    let json = serde_json::json!({
        "engine": "sdwebui",
        "baseUrl": "http://127.0.0.1:7860",
        "apiKey": "",
        "model": null,
        "prompt": "cat",
        "negativePrompt": "dog",
        "size": "512x512",
        "steps": 20,
        "cfgScale": 7.0,
        "seed": -1,
        "sampler": "Euler a",
        "workflowJson": null
    });
    let req: DrawRequest = serde_json::from_value(json).expect("camelCase 契约必须可反序列化");
    assert_eq!(req.engine, "sdwebui");
    assert_eq!(req.base_url, "http://127.0.0.1:7860");
    assert_eq!(req.negative_prompt.as_deref(), Some("dog"));
    assert_eq!(req.cfg_scale, Some(7.0));
}
