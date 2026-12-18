// components/chat/ConversationSettingsDialog.tsx — 会话设置：知识库挂载。
//
// 只消费 useKnowledgeStore 的读接口（bases），不改知识库 store。
// 选中的 1–N 个知识库保存在会话级 localStorage（见 conv-knowledge.ts），
// 发送时每个知识库各检索一次并合并注入。

import { useState } from "react";
import { Database, Library } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { showToast } from "@/components/ui/Toast";
import { useKnowledgeStore } from "@/stores/useKnowledgeStore";
import { getConvKnowledgeIds, setConvKnowledgeIds } from "./conv-knowledge";

export interface ConversationSettingsDialogProps {
  open: boolean;
  convId: string | null;
  onClose: () => void;
  /** 保存后回传最新挂载列表，供调用方刷新工具栏徽标 */
  onSaved: (ids: string[]) => void;
}

export function ConversationSettingsDialog({
  open,
  convId,
  onClose,
  onSaved,
}: ConversationSettingsDialogProps) {
  const bases = useKnowledgeStore((s) => s.bases);
  // 组件只在打开时挂载，初始值即当前会话的挂载列表（无需 effect 回填）
  const [selected, setSelected] = useState<string[]>(() => getConvKnowledgeIds(convId));

  const toggle = (id: string, checked: boolean) => {
    setSelected((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)));
  };

  const handleSave = () => {
    if (!convId) return;
    const ids = setConvKnowledgeIds(convId, selected);
    onSaved(ids);
    showToast("success", ids.length > 0 ? `已挂载 ${ids.length} 个知识库` : "已取消知识库挂载");
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="会话设置"
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button onClick={handleSave}>保存</Button>
        </>
      }
    >
      <div className="space-y-sp-3">
        <div className="flex items-start gap-sp-2">
          <Database className="mt-[2px] h-4 w-4 shrink-0 text-ink-mute" aria-hidden="true" />
          <p className="text-fs-12 text-ink-dim">
            挂载的知识库会在每次发送时参与检索并注入上下文。可多选；不选则沿用输入区的知识库开关。
          </p>
        </div>

        {bases.length === 0 ? (
          <EmptyState
            icon={<Library className="h-6 w-6" aria-hidden="true" />}
            title="还没有知识库"
            description="先在「知识库」面板创建并导入文档，再回到这里挂载到本会话。"
          />
        ) : (
          <ul className="divide-y divide-line rounded-[var(--radius-md)] border border-line">
            {bases.map((base) => (
              <li
                key={base.id}
                className="flex items-center justify-between gap-sp-2 px-sp-3 py-sp-2"
              >
                <Checkbox
                  checked={selected.includes(base.id)}
                  onChange={(checked) => toggle(base.id, checked)}
                  label={
                    <span className="flex flex-col">
                      <span className="text-fs-13 text-ink">{base.name}</span>
                      {base.description && (
                        <span className="text-fs-11 text-ink-mute">{base.description}</span>
                      )}
                    </span>
                  }
                />
              </li>
            ))}
          </ul>
        )}

        <p className="text-fs-11 text-ink-mute">已选 {selected.length} 个知识库</p>
      </div>
    </Dialog>
  );
}
