// mychat-plugin-host-kv — 合成 Host 半入口（仅探针：apply 时不注册任何工具，只标记已加载）。
export const name = "mychat-plugin-host-kv";
export function apply(ctx) {
  if (ctx && typeof ctx.provide === "function") ctx.provide("host-kv-probe", { loaded: true });
}
