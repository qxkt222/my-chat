// components/layout/AppShell.tsx — 新壳骨架（docs/ui-redesign.md §4）
//
//   Topbar
//   ├ Sidebar + PanelHost
//   StatusBar
//
// 这里不再持有 settingsOpen / AppMode：设置是 settings 面板，角色扮演/推演
// 是 PanelHost 的两个面板。壳层只负责布局与顶栏搜索回调。

import { PanelHost } from "@/router/PanelHost";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { Topbar } from "./Topbar";

interface Props {
  /** 打开全局搜索（Ctrl+K 命令面板由 App 持有状态） */
  onOpenSearch: () => void;
}

export function AppShell({ onOpenSearch }: Props) {
  return (
    <div data-testid="app-shell" className="flex min-h-0 flex-1 flex-col bg-canvas text-ink">
      <Topbar onOpenSearch={onOpenSearch} />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <PanelHost />
        </main>
      </div>
      <StatusBar />
    </div>
  );
}
