import { X } from "lucide-react";
import { useTavernStore } from "@/stores/useTavernStore";
import { useT } from "@/lib/i18n";
import type { TavernConversation } from "@/types";

export interface TavernMemoryPanelProps {
  active: TavernConversation;
  tavern: ReturnType<typeof useTavernStore.getState>;
  varKey: string;
  setVarKey: (value: string) => void;
  varVal: string;
  setVarVal: (value: string) => void;
  attName: string;
  setAttName: (value: string) => void;
  attContent: string;
  setAttContent: (value: string) => void;
}

/** 记忆弹层:作者注 / 钉住区 / 变量 / 附件 / Chat Break 软重置。 */
export function TavernMemoryPanel({
  active,
  tavern,
  varKey,
  setVarKey,
  varVal,
  setVarVal,
  attName,
  setAttName,
  attContent,
  setAttContent,
}: TavernMemoryPanelProps) {
  const t = useT();

  return (
    <div className="px-4 py-2 border-b border-border bg-card/60 shrink-0">
      <div className="max-w-3xl mx-auto grid grid-cols-2 gap-2">
        <div>
          <div className="text-[10px] text-muted-foreground mb-0.5">{t("tavern.authorNote")}</div>
          <textarea
            value={active.note || ""}
            onChange={(e) => void tavern.setNote(active.id, e.target.value)}
            rows={2}
            placeholder={t("tavern.authorNoteHint")}
            className="w-full px-2 py-1 text-[11px] bg-background border border-input rounded resize-none"
          />
        </div>
        <div>
          <div className="text-[10px] text-muted-foreground mb-0.5">{t("tavern.pinned")}</div>
          <textarea
            value={active.pinned || ""}
            onChange={(e) => void tavern.setPinned(active.id, e.target.value)}
            rows={2}
            placeholder={t("tavern.pinnedHint")}
            className="w-full px-2 py-1 text-[11px] bg-background border border-input rounded resize-none"
          />
        </div>
      </div>
      {/* 会话消息变量(酒馆 {{var::name}} 宏):每行 key=value,发送时替换 */}
      <div className="max-w-3xl mx-auto mt-1.5">
        <div className="text-[10px] text-muted-foreground mb-0.5">{t("tavern.variables")}</div>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(active.variables || {}).map(([k, v]) => (
            <span
              key={k}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border text-[10px] text-muted-foreground"
            >
              {k}={v}
              <button
                onClick={() => void tavern.removeVariable(active.id, k)}
                className="text-destructive hover:bg-destructive/10 rounded p-px"
                title="删除变量"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          ))}
          <span className="flex items-center gap-1">
            <input
              value={varKey}
              onChange={(e) => setVarKey(e.target.value)}
              placeholder="name"
              className="w-16 px-1 py-0.5 text-[10px] bg-background border border-input rounded"
            />
            <input
              value={varVal}
              onChange={(e) => setVarVal(e.target.value)}
              placeholder="value"
              className="w-32 px-1 py-0.5 text-[10px] bg-background border border-input rounded"
            />
            <button
              onClick={() => {
                if (!varKey.trim()) return;
                void tavern.setVariable(active.id, varKey, varVal);
                setVarKey("");
                setVarVal("");
              }}
              className="px-1.5 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 text-[10px]"
            >
              +
            </button>
          </span>
          <span className="text-[9px] text-muted-foreground">
            prompt 中使用 {`{{var::name}}`} 引用
          </span>
        </div>
      </div>
      {/* 数据银行/聊天附件(酒馆 Data Bank):会话级附件,发送时注入 */}
      <div className="max-w-3xl mx-auto mt-1.5">
        <div className="text-[10px] text-muted-foreground mb-0.5">{t("tavern.attachments")}</div>
        <div className="flex flex-wrap gap-1.5 items-center">
          {(active.attachments || []).map((a) => (
            <span
              key={a.id}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border text-[10px] text-muted-foreground max-w-[240px]"
              title={a.content}
            >
              <span className="truncate">📎 {a.name}</span>
              <button
                onClick={() => void tavern.removeAttachment(active.id, a.id)}
                className="text-destructive hover:bg-destructive/10 rounded p-px"
                title="删除附件"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          ))}
          <span className="flex items-center gap-1">
            <input
              value={attName}
              onChange={(e) => setAttName(e.target.value)}
              placeholder="名称"
              className="w-16 px-1 py-0.5 text-[10px] bg-background border border-input rounded"
            />
            <input
              value={attContent}
              onChange={(e) => setAttContent(e.target.value)}
              placeholder="附件内容(注入上下文)"
              className="w-44 px-1 py-0.5 text-[10px] bg-background border border-input rounded"
            />
            <button
              onClick={() => {
                if (!attName.trim()) return;
                void tavern.addAttachment(active.id, attName, attContent);
                setAttName("");
                setAttContent("");
              }}
              className="px-1.5 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 text-[10px]"
            >
              +
            </button>
          </span>
        </div>
      </div>
      <div className="max-w-3xl mx-auto flex items-center gap-2 mt-1.5">
        <button
          onClick={() => void tavern.softReset(active.id)}
          className="px-2 py-1 text-[10px] rounded border border-destructive/40 text-destructive hover:bg-destructive/10"
          title={t("tavern.softResetHint")}
        >
          {t("tavern.softReset")}
        </button>
        <span className="text-[9px] text-muted-foreground">{t("tavern.softResetHint")}</span>
      </div>
    </div>
  );
}
