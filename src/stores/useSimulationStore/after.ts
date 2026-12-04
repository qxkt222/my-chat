// stores/useSimulationStore/after.ts — 回合收尾·状态同步·自动记忆（从 useSimulationStore.ts 拆出）
import type { SimulationConversation } from "@/types";
import { streamChat } from "@/lib/tauri";
import {
  parseStateTable,
  parseStateText,
  parseTimeLabel,
  parseTimelineLines,
} from "@/lib/sim-prompt";
import { toModelConfig } from "@/lib/model-config";
import { runSummarize, SUMMARIZE_THRESHOLD } from "@/lib/summarize";
import { LAZY_SYNC_INTERVAL } from "./constants";
import type { SimulationGet, SimulationSet, SimulationState } from "./types";
import { uuid } from "./utils";

export function createSimulationAfterActions(
  set: SimulationSet,
  get: SimulationGet
): Pick<
  SimulationState,
  "afterTurn" | "continueRounds" | "timeStep" | "updateStateAndTimeline" | "summarizeIfNeeded"
> {
  return {
    /** 每轮推演完成后的收尾:记忆卡 + 世界状态同步(按 stateUpdate 策略分派)+ 漂移回锚 */
    afterTurn: async (convId: string) => {
      // 记忆卡(复用记账式阈值)
      if (get().autoSummarize) void get().summarizeIfNeeded(convId);
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv) return;
      // 漂移回锚(39):距上次回锚 ≥ 10 条消息自动产出锚点(防 AI GM 漂移)
      const anchorLast = conv.anchor_msg_count ?? 0;
      if (conv.messages.length - anchorLast >= 10 && !get().isSyncing) {
        void get().anchorNow(convId);
      }
      switch (conv.stateUpdate) {
        case "every":
          await get().updateStateAndTimeline(convId);
          break;
        case "lazy": {
          // 惰性:距上次同步 N 次推演后自动刷一次(手动同步归零由按钮完成)
          const count = (conv.stateSyncCount ?? 0) + 1;
          if (count >= LAZY_SYNC_INTERVAL) {
            await get().updateStateAndTimeline(convId);
          } else {
            await get().patch(convId, { stateSyncCount: count });
          }
          break;
        }
        case "inline": {
          // 内嵌:从推演输出解析(无额外流);解析失败保持旧状态
          const cur = get().conversations.find((c) => c.id === convId);
          const lastAsm = [...(cur?.messages || [])].reverse().find((m) => m.role === "assistant");
          if (cur && lastAsm?.content) {
            const next: Partial<SimulationConversation> = {};
            const time = parseTimeLabel(lastAsm.content, cur.timeLabel || "");
            if (time) next.timeLabel = time;
            const stateText = parseStateText(lastAsm.content);
            if (stateText && cur.stateMode === "text") next.worldState = stateText;
            const table = parseStateTable(lastAsm.content);
            if (table && cur.stateMode === "table") next.stateTable = table;
            const tl = parseTimelineLines(lastAsm.content, time || cur.timeLabel || "当前");
            if (tl.length > 0) next.timeline = [...cur.timeline, ...tl];
            if (Object.keys(next).length > 0) await get().patch(convId, next);
          }
          break;
        }
      }
    },

    continueRounds: async (n) => {
      if (get().isStreaming) return;
      // T-107:autoRounds 此前只写不读,是死选项。省略 n 时改取当前会话的
      // autoRounds(创建时的「自动推演轮数」),让该设置真正生效。
      const target = n ?? get().getActive()?.autoRounds ?? 1;
      set({ cancelRounds: false });
      const rounds = Math.max(1, Math.floor(target) || 1);
      for (let i = 0; i < rounds; i++) {
        if (get().cancelRounds || !get().getActive()) break;
        await get().sendMessage(
          "继续推演:基于当前局面自然发展,推进剧情/世界演化。若非战术行动无需掷骰。"
        );
        // 等待一帧,让 UI 的取消按钮可见
        await new Promise((r) => setTimeout(r, 50));
      }
    },

    timeStep: async (duration) => {
      if (!duration.trim()) return;
      await get().sendMessage(
        `【时间推进】经过 ${duration.trim()},请推演此间发生的事件,并更新当前时间。`
      );
    },

    updateStateAndTimeline: async (convId) => {
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv || get().isSyncing) return;
      const model = get().resolveModel(conv);
      if (!model) return;

      // 独立流(不污染会话):只输出 JSON,前端解析更新世界状态 + 时间线
      const transcript = conv.messages
        .slice(-10)
        .map((m) => `${m.role === "user" ? "玩家" : "推演"}：\n${m.content.slice(0, 800)}`)
        .join("\n\n---\n\n")
        .slice(0, 9000);
      const sys =
        "你是推演世界状态同步器。根据最近的推演内容,提取当前世界状态与关键事件。" +
        "只输出一个 JSON 对象,不要任何其他文字或 markdown 包裹。格式:" +
        '{"world_state":"2-4句当前局面概括","table":{"键":"值"},"time":"当前时间标签","event":"本次关键事件一句话"}。' +
        "world_state 用中文;table 只在存在明确数值/状态(兵力、资源、士气等)时给出,否则为 {};time 与上一时间不同则更新,相同可省略;event 概括本次最重要进展。";

      set({ isSyncing: true });
      let acc = "";
      try {
        await new Promise<void>((resolve) => {
          void streamChat(
            {
              model_config: toModelConfig(model),
              messages: [
                { role: "system", content: sys },
                { role: "user", content: transcript },
              ],
              temperature: 0.3,
              thinking_enabled: false,
            },
            uuid(),
            {
              onToken: (d) => {
                acc += d;
              },
              onDone: () => resolve(),
              onError: () => resolve(),
            }
          );
        });
        const parsed = extractJsonObject(acc);
        const cur = get().conversations.find((c) => c.id === convId);
        if (parsed && cur) {
          const next: Partial<SimulationConversation> = { stateSyncCount: 0 };
          if (typeof parsed.world_state === "string" && parsed.world_state.trim()) {
            next.worldState = parsed.world_state.trim();
          }
          if (parsed.table && typeof parsed.table === "object") {
            const tbl: Record<string, string> = {};
            for (const [k, v] of Object.entries(parsed.table)) {
              const s = typeof v === "string" ? v.trim() : JSON.stringify(v);
              if (s) tbl[k] = s;
            }
            if (Object.keys(tbl).length > 0) next.stateTable = tbl;
          }
          if (typeof parsed.time === "string" && parsed.time.trim()) {
            next.timeLabel = parsed.time.trim();
          }
          if (typeof parsed.event === "string" && parsed.event.trim()) {
            next.timeline = [
              ...cur.timeline,
              {
                time:
                  (typeof parsed.time === "string" && parsed.time.trim()) ||
                  cur.timeLabel ||
                  "当前",
                event: parsed.event.trim(),
              },
            ];
          }
          if (Object.keys(next).length > 0) await get().patch(convId, next);
        }
      } catch {
        /* 同步失败静默,不影响主流程 */
      } finally {
        set({ isSyncing: false });
      }
    },

    summarizeIfNeeded: async (convId) => {
      if (!get().autoSummarize) return;
      const conv = get().conversations.find((c) => c.id === convId);
      if (!conv || conv.messages.length === 0) return;
      const model = get().resolveModel(conv);
      if (!model) return;
      const lastCount = conv.summary_msg_count ?? 0;
      if (conv.messages.length - lastCount < SUMMARIZE_THRESHOLD) return;

      const transcript = conv.messages
        .map((m) => `${m.role === "user" ? "玩家" : "推演"}：\n${m.content.slice(0, 800)}`)
        .join("\n\n---\n\n")
        .slice(0, 9000);
      const sys = conv.summary
        ? "你是对话记忆管理员。下面是已有的对话摘要和新增对话。请把新增内容合并进摘要，保留关键事实、局势、人物关系、未决问题，输出一份精炼的中文摘要（500 字内），只输出摘要正文，不要任何前后缀。"
        : "你是对话记忆管理员。请把以下推演对话提炼成精炼的中文摘要（保留关键事实、世界局势、人物关系、未决事件），500 字内，只输出摘要正文。";

      const result = await runSummarize({
        model,
        systemPrompt: sys,
        userContent: conv.summary
          ? `【已有摘要】\n${conv.summary}\n\n【新增对话】\n${transcript}`
          : transcript,
        label: "sim-summarize",
      });
      const summary = result.summary;
      // 只有完整结束才落盘：中断时的半截摘要会覆盖掉上一份好摘要
      if (result.complete && summary) {
        await get().patch(convId, { summary, summary_msg_count: conv.messages.length });
      }
    },
  };
}

/** 容错 JSON 提取:剥掉 ```json 包裹/前后缀文字,取首个 { 到末个 } */
function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    return obj && typeof obj === "object" ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
