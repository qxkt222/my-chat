// plugins/v3/iframe.ts — v3 sandbox iframe 的 `srcdoc` 文档构造（CSP + sandbox 属性 + 内联引导）。
//
// 隔离口径（FR-PLUG-1 / 03 §5.7 T1–T5）：
//   · `sandbox="allow-scripts"`：**不加 `allow-same-origin`**（opaque origin，读不到宿主 DOM/cookie/localStorage）；
//     不加 allow-forms / allow-popups / allow-top-navigation。
//   · 文档内 CSP：`default-src 'none'; connect-src 'none'`，脚本只允许内联引导与 blob/mcplugin 入口（插件自身）；
//     图片仅 data:/blob:/mcmedia 只读协议；无网络直连。
//   · 入口两种加载形态：
//       - `mcplugin`：`http://mcplugin.localhost/<id>/<entry>`（wry/WebView2 对 `mcplugin://<id>/<path>` 的还原前形态；
//         Rust protocol.rs 附 `Access-Control-Allow-Origin: *` 供 opaque origin 做 ESM import——未在真窗口实测，见 S10）；
//       - `blob` 回退：宿主读入口源码内嵌进 srcdoc，沙箱内 `URL.createObjectURL(new Blob([source]))` 后 import。

import { sandboxBootstrapSource, type SandboxBoot } from "./bootstrap";

/** iframe sandbox 属性（禁止 allow-same-origin —— FREEZE §12.13）。 */
export const SANDBOX_IFRAME_SANDBOX = "allow-scripts";

/** 沙箱文档 CSP（`meta http-equiv`）。 */
export const SANDBOX_DOC_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob: mcplugin: http://mcplugin.localhost",
  "style-src 'unsafe-inline'",
  "img-src data: blob: mcmedia: http://mcmedia.localhost",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** `mcplugin://<id>/<entry>` 在 WebView2/wry 下的可达形态（Rust protocol.rs 三种形态归一）。 */
export function mcpluginEntryUrl(pluginId: string, entry: string): string {
  return `http://mcplugin.localhost/${pluginId}/${entry.replace(/^\/+/, "")}`;
}

export interface SandboxSrcdocInput {
  pluginId: string;
  /** UI 入口：`mcplugin`（默认由宿主拼 URL）或 `blob`（内嵌源码回退）。 */
  entry: SandboxBoot["entry"];
  /** 可选初始面板 id。 */
  panelId?: string;
  locale?: string;
}

/** `</script>` / HTML 注释序列在 `<script>` 内的安全转义（JSON 值嵌入脚本上下文）。 */
function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** 构造 iframe 的 srcdoc（自带 CSP meta 与内联引导脚本；不含任何宿主数据）。 */
export function buildSandboxSrcdoc(input: SandboxSrcdocInput): string {
  const boot: SandboxBoot = { pluginId: input.pluginId, entry: input.entry };
  const bootstrap = sandboxBootstrapSource();
  // 引导以 `(async function)(boot, env)` 形式执行；env 只暴露 iframe 自身的全局对象。
  const runtime =
    "(function(){" +
    "var boot=" +
    scriptSafeJson(boot) +
    ";" +
    "var env={" +
    "parent:window.parent," +
    "addEventListener:function(t,l){window.addEventListener(t,l);}," +
    "document:document," +
    "URL:URL,Blob:Blob," +
    "importModule:function(u){return import(u);}," +
    "setGlobalRegister:function(fn){window.__MYCHAT_PLUGIN_V3__={register:fn};}" +
    "};" +
    "try{(" +
    bootstrap +
    ")(boot,env);}catch(e){window.parent.postMessage({__mychat:'mychat-plugin-v3',type:'ready',contributions:{panels:[],settingsPages:[],commands:[]},error:'bootstrap-crashed: '+String(e&&e.message||e)},'*');}" +
    "})();";

  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_DOC_CSP}">` +
    '</head><body><div id="root"></div>' +
    `<script>${runtime}</script>` +
    "</body></html>"
  );
}

/** 沙箱内 `init` 消息（宿主 → iframe）需要带的附加字段（面板 id / 查询串 / 语言）。 */
export interface SandboxInitExtras {
  panelId?: string;
  query?: string;
  locale?: string;
}
