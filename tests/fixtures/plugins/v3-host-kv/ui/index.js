// com.example.host-kv — 合成 v3 UI 半入口（最小形态）。
export default {
  id: "com.example.host-kv",
  panels: {
    "host-kv-panel": {
      mount(root) {
        root.textContent = "host-kv probe ready";
      },
    },
  },
};
