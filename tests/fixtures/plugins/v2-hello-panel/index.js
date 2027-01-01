// com.example.hello-panel — 合成 v2 入口（Blob URL 动态 import；用 window.__MYCHAT_PLUGIN_RUNTIME__）。
const runtime = window.__MYCHAT_PLUGIN_RUNTIME__;
const h = runtime && runtime.h;

export function loadPanel() {
  const Component = (props) => h("div", { "data-hello": "1" }, props && props.title ? props.title : "Hello Panel");
  return { default: Component };
}

export const commands = [
  { id: "greet", title: "Greet", run: (ctx) => ctx.notify("hello") },
];

export async function activate(ctx) {
  const prev = ctx.storage.get("activations");
  ctx.storage.set("activations", String((Number(prev) || 0) + 1));
  ctx.storage.set("lastNote", "hello from v2 fixture");
  try { await ctx.settings.set("greeting", "hi"); } catch {}
  ctx.notify("Hello Panel activated");
}
