// com.example.notes-reader — 合成 v3 UI 半入口（在 sandbox iframe 内运行；只经白名单 RPC 访问宿主）。
export default {
  id: "com.example.notes-reader",
  panels: {
    "notes-reader-panel": {
      mount(root, props) {
        root.innerHTML = "";
        const status = document.createElement("p");
        status.textContent = "loading";
        root.appendChild(status);
        // kernel:notes.read → 只读方法 list 放行；写方法（create/update/delete）会被宿主拒绝并记审计
        props.kernel.rpc("notes", "list", {}).then(
          (res) => {
            status.textContent = "notes:" + String((res && res.total) || 0);
            return props.host.storage.set("lastCount", String((res && res.total) || 0));
          },
          (err) => {
            status.textContent = "error:" + String((err && err.code) || err);
          }
        );
      },
    },
  },
  async activate(ctx) {
    try { ctx.host.ui.notify("Notes Reader activated"); } catch {}
  },
  deactivate() {},
};
