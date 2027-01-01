// plugins/developer/template.ts — v3 插件模板生成（插件中心「开发者」tab）。
//
// 产出：`plugin.json`（v3 manifest）+ `ui/index.js`（自包含 ESM 面板入口：`mount(root, props)`，只用沙箱 RPC 代理）。
// 生成结果保证通过 validateV3Manifest（tests/plugins 钉住）。

import { validateV3Manifest, type V3Manifest } from "../v3/manifest";

export interface V3TemplateInput {
  id: string;
  name: string;
  description?: string;
  author?: string;
  withPanel?: boolean;
  withStorage?: boolean;
  withNotify?: boolean;
  withNotesRead?: boolean;
}

export interface V3TemplateOutput {
  manifest: V3Manifest;
  manifestText: string;
  entrySource: string;
  files: Record<string, string>;
}

/** 归一化用户输入的插件 id：小写、非法字符→`-`、首字符非 [a-z] 时前置 `com.example.`、截断到 64。 */
export function sanitizeV3PluginId(raw: string): string {
  let s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/\.+/g, ".")
    .replace(/^[.-]+|[.-]+$/g, "");
  if (s === "") return "com.example.my-plugin";
  if (!/^[a-z]/.test(s)) s = `com.example.${s}`;
  // 逐段截断：首段 ≤48（首字母 + 1..47），后续段 ≤24；空段兜底为 x。
  const segments = s.split(".").map((seg, index) => {
    const capped = seg.slice(0, index === 0 ? 48 : 24).replace(/-+$/g, "");
    return capped === "" ? "x" : capped;
  });
  // 首段至少 2 字符（id 正则首段为 [a-z][a-z0-9-]{1,47}）
  const first = segments[0] ?? "";
  if (first.length < 2) segments[0] = `com.example.${first}`;
  let out = segments.join(".");
  if (out.length > 64) out = out.slice(0, 64).replace(/[.-]+$/g, "");
  return out;
}

/** 校验模板输入；返回错误 key 列表（i18n `panel.plugins.dev.error.*`）。 */
export function validateV3TemplateInput(input: V3TemplateInput): string[] {
  const errors: string[] = [];
  const id = input.id.trim();
  if (id === "") errors.push("idRequired");
  else if (!/^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$/.test(id) || id.length > 64) {
    errors.push("idInvalid");
  }
  if (input.name.trim() === "") errors.push("nameRequired");
  else if (input.name.trim().length > 80) errors.push("nameTooLong");
  if ((input.description ?? "").length > 500) errors.push("descTooLong");
  return errors;
}

function panelKeyOf(id: string): string {
  // 面板 key = 插件 id（v3 入口契约：panels 的 key 即面板 id）。
  return id;
}

function buildEntrySource(input: V3TemplateInput, id: string): string {
  const lines: string[] = [];
  lines.push(
    `// ${id} — v3 UI 半入口（mychat plugin v3；沙箱 iframe 内运行，只经白名单 RPC 访问宿主）。`
  );
  lines.push(
    `// 可用能力（由 plugin.json 的 permissions 决定）：props.kernel.rpc / props.host.storage / props.host.ui …`
  );
  lines.push(`export default {`);
  lines.push(`  id: ${JSON.stringify(id)},`);
  if (input.withPanel !== false) {
    lines.push(`  panels: {`);
    lines.push(`    ${JSON.stringify(panelKeyOf(id))}: {`);
    lines.push(`      mount(root, props) {`);
    lines.push(`        root.innerHTML = "";`);
    lines.push(`        const title = document.createElement("h3");`);
    lines.push(`        title.textContent = ${JSON.stringify(input.name.trim() || id)};`);
    lines.push(`        root.appendChild(title);`);
    lines.push(`        const status = document.createElement("p");`);
    lines.push(`        root.appendChild(status);`);
    if (input.withNotesRead === true) {
      lines.push(
        `        // kernel:notes.read → 只读方法（list/get/search…）放行，写方法被宿主拒绝并记审计`
      );
      lines.push(`        props.kernel.rpc("notes", "list", {}).then(`);
      lines.push(
        `          (res) => { status.textContent = "notes: " + String(res && res.total || 0); },`
      );
      lines.push(
        `          (err) => { status.textContent = "notes error: " + String(err && err.code || err); }`
      );
      lines.push(`        );`);
    }
    if (input.withStorage === true) {
      lines.push(`        // storage:kv → 内核 mychat_plugin_storage（每插件 ≤1MB）`);
      lines.push(`        const btn = document.createElement("button");`);
      lines.push(`        btn.textContent = "save";`);
      lines.push(`        btn.addEventListener("click", () => {`);
      lines.push(
        `          props.host.storage.set("lastOpened", String(Date.now())).catch(() => undefined);`
      );
      lines.push(`        });`);
      lines.push(`        root.appendChild(btn);`);
    }
    lines.push(`        if (typeof props.host.ui?.notify === "function") {`);
    lines.push(`          // ui:notify 未声明时宿主拒绝（只记审计，不抛给页面）`);
    lines.push(`        }`);
    lines.push(`      },`);
    lines.push(`    },`);
    lines.push(`  },`);
  }
  if (input.withNotify === true) {
    lines.push(`  async activate(ctx) {`);
    lines.push(
      `    try { ctx.host.ui.notify(${JSON.stringify(`插件 ${input.name.trim() || id} 已激活`)}); } catch {}`
    );
    lines.push(`  },`);
  }
  lines.push(`  deactivate() {},`);
  lines.push(`};`);
  lines.push("");
  return lines.join("\n");
}

/** 生成 v3 插件模板（manifest + 入口源码）；manifest 校验失败时抛错（输入先过 validateV3TemplateInput）。 */
export function buildV3Template(input: V3TemplateInput): V3TemplateOutput {
  const id = input.id.trim();
  const permissions: string[] = [];
  if (input.withNotify === true) permissions.push("ui:notify");
  if (input.withStorage === true) permissions.push("storage:kv");
  if (input.withNotesRead === true) permissions.push("kernel:notes.read");

  const raw: Record<string, unknown> = {
    schemaVersion: 3,
    id,
    name: input.name.trim() || id,
    version: "1.0.0",
    author: (input.author ?? "").trim() || "my-chat developer",
    engines: { mychat: ">=0.6.0 <0.7.0" },
    permissions,
  };
  const desc = (input.description ?? "").trim();
  if (desc !== "") raw["description"] = desc;
  if (input.withPanel !== false) {
    raw["ui"] = {
      entry: "ui/index.js",
      contributes: { panels: [{}], palette: false },
    };
  }
  const validation = validateV3Manifest(raw, {
    files: input.withPanel !== false ? ["ui/index.js"] : [],
  });
  if (!validation.ok) {
    throw new Error(`模板 manifest 非法：${validation.errors.join("；")}`);
  }
  const manifest = validation.manifest;
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const entrySource = buildEntrySource(input, id);
  const files: Record<string, string> = { "plugin.json": manifestText };
  if (input.withPanel !== false) files["ui/index.js"] = entrySource;
  return { manifest, manifestText, entrySource, files };
}
