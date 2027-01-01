// src/main.tsx — 新壳入口（W3-C 正式引导）：全局样式 → bootstrapApp() → <App boot={…}/>。
import "./styles/index.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { bootstrapApp } from "@/app/bootstrap";
import App from "@/app/App";

const rootEl = document.getElementById("root");
if (rootEl === null) {
  throw new Error("Root element not found");
}
const boot = bootstrapApp();
ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <App boot={boot} />
  </React.StrictMode>
);
