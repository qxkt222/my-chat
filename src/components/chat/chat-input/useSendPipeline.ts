import { useCallback } from "react";
import { useChatStore } from "@/stores/useChatStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useConversationStore } from "@/stores/useConversationStore";
import { useMemoryStore } from "@/stores/useMemoryStore";
import { pluginAPI } from "@/plugin/PluginHost";
import { SLASH_COMMANDS } from "@/plugin/commands";
import { mcpListServers, mcpListLiteTools, logDiag, type RagResult } from "@/lib/tauri";
import { buildKnowledgeContext, getConvKnowledgeIds } from "../conv-knowledge";
import { useT } from "@/lib/i18n";
import { createLiteAllowStep, runMcpChain, runMcpStep, type AllowStep } from "../mcp-step";
import { callPluginTool, parsePluginToolRef } from "@/plugins/tool-runner";
import { runPromptChain, type PromptChain } from "@/lib/prompt-chain";
import type { Message, Skill, ModelConfig } from "@/types";

export interface SendPipelineArgs {
  input: string;
  isStreaming: boolean;
  isCompressing: boolean;
  model: ModelConfig | undefined;
  compareList: ModelConfig[];
  models: ModelConfig[];
  skill: Skill | null;
  convMentions: { id: string; name: string }[];
  quoted: Message | null | undefined;
  onClearQuote: (() => void) | undefined;
  ragEnabled: boolean;
  ragRerankEnabled: boolean;
  ragMode: "bm25" | "vector" | "hybrid";
  activeBaseId: string | null | undefined;
  isLite: boolean;
  t: ReturnType<typeof useT>;
  sendMessage: ReturnType<typeof useChatStore.getState>["sendMessage"];
  textareaRef: { current: HTMLTextAreaElement | null };
  sendingRef: { current: boolean };
  setInput: (value: string) => void;
  setSending: (value: boolean) => void;
  setToolStatus: (value: { server: string; tool: string; stage: string } | null) => void;
  setLastSources: (value: RagResult[]) => void;
  setSkill: (value: Skill | null) => void;
  setConvMentions: (value: { id: string; name: string }[]) => void;
}

/**
 * 输入区发送链路：斜杠命令 / MCP 链 / RAG / 引用 / 技能工具 / prompt 链。
 * 从 ChatInput 抽出（纯搬家）；handleSend 的依赖数组与执行顺序保持不变。
 */
export function useSendPipeline({
  input,
  isStreaming,
  isCompressing,
  model,
  compareList,
  models,
  skill,
  convMentions,
  quoted,
  onClearQuote,
  ragEnabled,
  ragRerankEnabled,
  ragMode,
  activeBaseId,
  isLite,
  t,
  sendMessage,
  textareaRef,
  sendingRef,
  setInput,
  setSending,
  setToolStatus,
  setLastSources,
  setSkill,
  setConvMentions,
}: SendPipelineArgs) {
  const handleSend = useCallback(async () => {
    const content = input.trim();
    // T-034: 门闩必须在任何 await 之前同步置位。旧实现里 RAG/rerank/技能工具
    // 的 await 都发生在 isStreaming 置位之前，期间可并发进入两条 sendMessage。
    if (!content || isStreaming || isCompressing || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const convStore = useConversationStore.getState();
      // T-034: 预处理开始即钉住目标会话；期间切换 activeId 不会写错会话，
      // 本轮 systemPrompt 也取自这个会话。
      const pinnedConvId = convStore.activeId;

      // Slash command (plugin dispatch) — no model required
      if (content.startsWith("/")) {
        const [cmdRawRaw, ...rest] = content.slice(1).split(/\s+/);
        const cmdRaw = cmdRawRaw ?? "";
        const args = rest.join(" ");
        setInput("");
        if (textareaRef.current) textareaRef.current.style.height = "auto";

        let convId = convStore.activeId;
        if (!convId) {
          const conv = await convStore.create();
          convId = conv.id;
        }

        const userMsg = {
          id: crypto.randomUUID(),
          role: "user" as const,
          content,
          timestamp: new Date().toISOString(),
        };
        await convStore.addMessage(convId, userMsg);

        let result: string | null = null;

        // 工具调用阶段化状态(工具阶段状态):初始化→调用中→读取结果→完成,
        // 在输入区上方显示当前阶段,避免长工具调用看起来像卡死
        const setStage = (stage: string) =>
          setToolStatus({ server: cmdRaw, tool: stage.split(" ")[0] || cmdRaw, stage });

        // MCP tool chain: /mcp <server> <tool> [argsJson] :: <tool2> [argsJson] :: ...
        // 步骤解析与顺序执行已抽到 ./mcp-step.ts 的 runMcpChain
        if (cmdRaw.toLowerCase() === "mcp") {
          if (args) {
            try {
              if (isLite) {
                // 对话模式：只放行 mcpListLiteTools() 白名单内的 (server.id, tool)。
                // 白名单为空 → 每一步都被拒绝并返回明确说明，且不发起 MCP IPC。
                const allowStep = createLiteAllowStep(await mcpListLiteTools());
                result = await runMcpChain(args, setStage, allowStep);
              } else {
                result = await runMcpChain(args, setStage);
              }
            } catch (e) {
              result = `${t("chat.mcpCallFailed")}${e}`;
            } finally {
              setToolStatus(null);
            }
          } else {
            result = t("chat.mcpUsage");
          }
        }

        // 插件工具（契约 §4.4）：/tool <pluginId>/<tool> [json args]
        if (result === null && cmdRaw.toLowerCase() === "tool") {
          const trimmed = args.trim();
          if (!trimmed) {
            result = t("chat.toolUsage");
          } else {
            const ws = trimmed.search(/\s/);
            const fullName = ws === -1 ? trimmed : trimmed.slice(0, ws);
            const argText = ws === -1 ? "" : trimmed.slice(ws).trim();
            let toolArgs: unknown = {};
            let parseError: string | null = null;
            if (argText !== "") {
              try {
                toolArgs = JSON.parse(argText);
              } catch (e) {
                parseError = e instanceof Error ? e.message : String(e);
              }
            }
            if (parseError !== null) {
              result = `${t("chat.toolCallFailed")}${parseError}`;
            } else {
              setStage(t("tool.calling"));
              try {
                result = await callPluginTool(fullName, toolArgs);
              } catch (e) {
                result = `${t("chat.toolCallFailed")}${e}`;
              } finally {
                setToolStatus(null);
              }
            }
          }
        }

        if (result === null) {
          setStage(t("tool.calling"));
          try {
            result = await pluginAPI.executeCommand(cmdRaw.toLowerCase(), args);
          } finally {
            setToolStatus(null);
          }
        }

        if (result != null) {
          const asmMsg = {
            id: crypto.randomUUID(),
            role: "assistant" as const,
            content: result,
            timestamp: new Date().toISOString(),
          };
          await convStore.addMessage(convId, asmMsg);
        } else {
          await convStore.addMessage(convId, {
            id: crypto.randomUUID(),
            role: "assistant" as const,
            content: t("chat.unknownCmd", {
              cmd: cmdRaw,
              list: SLASH_COMMANDS.map((c) => "/" + c.cmd).join("、"),
            }),
            timestamp: new Date().toISOString(),
          });
        }
        return;
      }

      if (!model) return;

      setInput("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";

      // 知识库注入：会话级挂载优先（1–N 个），否则沿用全局 activeBaseId + RAG 开关。
      // 两步都走 buildKnowledgeContext，保证「编辑重发」与正常发送的注入一致。
      let knowledgeContext: string | undefined;
      let sources: RagResult[] = [];
      const mountedKbIds = getConvKnowledgeIds(pinnedConvId);
      const kbIds =
        mountedKbIds.length > 0 ? mountedKbIds : ragEnabled && activeBaseId ? [activeBaseId] : [];
      if (kbIds.length > 0) {
        const result = await buildKnowledgeContext(content, kbIds, {
          mode: ragMode,
          rerank: ragRerankEnabled,
          model: { api_url: model.api_url, api_key: model.api_key, model: model.model },
        });
        knowledgeContext = result.context;
        sources = result.sources;
      }
      setLastSources(sources);

      // Prepend quoted message (Chatbox Message Quoting) as markdown blockquote
      let finalContent = content;
      if (quoted?.content) {
        const quoteText = quoted.content.replace(/\n/g, "\n> ").slice(0, 600);
        const who = quoted.model
          ? `${quoted.model}`
          : quoted.role === "user"
            ? t("chat.quoteUser")
            : t("chat.quoteAI");
        finalContent = `> **${t("chat.quoteBy", { who })}**：\n> ${quoteText}\n\n${content}`;
      }
      onClearQuote?.();

      // 三层指令作用域(全局 < 项目/知识库 < 会话):合并后作为 systemPrompt 基础
      // 对话子模式：技能仅 lite_enabled 可用，项目指令不应用
      // （全局指令/会话提示词属于用户既有上下文，保留）
      const activeSkill = isLite ? (skill && skill.lite_enabled ? skill : null) : skill;
      // T-034: 会话级提示词也按钉住的会话取 —— 预处理期间切走不能换掉本轮人设。
      const liveConvStore = useConversationStore.getState();
      const activeConv = pinnedConvId
        ? (liveConvStore.allConversations.find((c) => c.id === pinnedConvId) ??
          liveConvStore.conversations.find((c) => c.id === pinnedConvId))
        : liveConvStore.getActive();
      const settingsState = useSettingsStore.getState();
      let systemPrompt = activeSkill?.systemPrompt || activeConv?.system_prompt || undefined;
      // 会话级系统提示词优先,否则按作用域合并:全局指令 + 命中当前知识库的项目指令
      if (!systemPrompt) {
        const scoped: string[] = [];
        if (settingsState.globalInstruction.trim()) {
          scoped.push(settingsState.globalInstruction.trim());
        }
        if (!isLite) {
          const proj = settingsState.projectInstructions.filter(
            (p) => !p.kbId || p.kbId === activeBaseId
          );
          for (const p of proj) {
            if (p.instruction.trim()) scoped.push(p.instruction.trim());
          }
        }
        if (scoped.length > 0) systemPrompt = scoped.join("\n\n");
      }

      // Agent 记忆：技能绑定的记忆标签 → 注入长期记忆（稳定前缀，缓存友好）
      if (activeSkill) {
        const memText = useMemoryStore
          .getState()
          .byTags(JSON.parse(activeSkill.memory_tags || "[]") as string[]);
        if (memText) {
          systemPrompt = systemPrompt ? `${systemPrompt}\n\n${memText}` : memText;
        }
      }

      // Agent 工具：技能绑定的 MCP 工具（tools_json = ["server/tool", ...]）→ 真实调用，
      // 结果注入 systemPrompt（此前 tools_json 从不执行，绑定工具是死字段）
      if (activeSkill?.tools_json) {
        try {
          const toolRefs = JSON.parse(activeSkill.tools_json) as string[];
          // 先解析每条引用：plugin/<pluginId>/<tool> 走插件工具，其余走 MCP。
          const parsedRefs = toolRefs.map((ref) => ({
            ref,
            pluginRef: parsePluginToolRef(ref),
          }));
          const hasMcpRef = parsedRefs.some((entry) => entry.pluginRef === null);

          // MCP 服务清单只在确有 MCP 引用时拉取；失败只影响 MCP 分支，不拖累 plugin 分支。
          let allowStep: AllowStep | undefined;
          let servers: Awaited<ReturnType<typeof mcpListServers>> | null = null;
          let serversError: string | null = null;
          if (hasMcpRef) {
            // 对话模式：技能绑定的工具同样受白名单约束（按 server.id 匹配）。
            // 白名单拉取失败按「全拒」处理 —— fail-closed，宁可不调也不越权。
            if (isLite) {
              try {
                allowStep = createLiteAllowStep(await mcpListLiteTools());
              } catch {
                allowStep = () => false;
              }
            }
            try {
              servers = await mcpListServers();
            } catch (e) {
              serversError = e instanceof Error ? e.message : String(e);
            }
          }

          const outputs: string[] = [];
          let prev = "";
          for (const { ref, pluginRef } of parsedRefs) {
            // 插件工具（契约 §4.4）：plugin/<pluginId>/<tool> [json args]
            if (pluginRef !== null) {
              if (!pluginRef.ok) {
                outputs.push(`【工具 ${ref.trim()}】调用失败: ${pluginRef.error}`);
                continue;
              }
              try {
                const out = await callPluginTool(pluginRef.fullName, pluginRef.args);
                outputs.push(`【工具 ${pluginRef.fullName}】\n${out}`);
              } catch (e) {
                outputs.push(`【工具 ${pluginRef.fullName}】调用失败: ${e}`);
              }
              continue;
            }
            // MCP 工具：mcpListServers 失败只写该条失败说明
            if (servers === null) {
              outputs.push(
                `【工具 ${ref.trim()}】调用失败: ${serversError ?? "mcpListServers failed"}`
              );
              continue;
            }
            const [serverName, toolName] = ref.split("/");
            const server = servers.find(
              (s) => s.name === (serverName || "").trim() || s.id === (serverName || "").trim()
            );
            if (!server || !toolName) continue;
            try {
              const out = await runMcpStep(server, toolName.trim(), "", prev, allowStep);
              outputs.push(`【工具 ${server.name}/${toolName.trim()}】\n${out}`);
              prev = out;
            } catch (e) {
              outputs.push(`【工具 ${server.name}/${toolName.trim()}】调用失败: ${e}`);
            }
          }
          if (outputs.length > 0) {
            const toolCtx = outputs.join("\n\n");
            systemPrompt = systemPrompt
              ? `${systemPrompt}\n\n【工具调用结果】\n${toolCtx}`
              : `【工具调用结果】\n${toolCtx}`;
          }
        } catch {
          /* tools_json 解析失败静默,不影响发送 */
        }
      }

      // @ 旧会话上下文(自动压缩):选择会话后,发送时拉取其最近消息作为上下文
      if (convMentions.length > 0) {
        const convs = convStore.conversations;
        const parts: string[] = [];
        for (const m of convMentions) {
          const c = convs.find((x) => x.id === m.id);
          if (!c) continue;
          // 自动压缩:最多取最近 8 条,每条截断 300 字(超出上下文上限不硬塞)
          const snippet = c.messages
            .slice(-8)
            .map((mm) => `${mm.role === "user" ? "用户" : "AI"}：${mm.content.slice(0, 300)}`)
            .join("\n");
          parts.push(`【引用会话 ${m.name}】\n${snippet}`);
        }
        if (parts.length > 0) {
          const refText = parts.join("\n\n");
          systemPrompt = systemPrompt ? `${systemPrompt}\n\n${refText}` : refText;
        }
      }

      // 角色扮演会话:三段式在 useChatStore.sendMessage 内组装(DeepSeek 缓存核心——
      // stableSystem 前缀恒定、世界书/摘要尾部),这里只保留基础提示词(技能/记忆/会话 prompt)
      void activeConv?.character_id;

      // 对话子模式无多模型对比能力：只发当前模型
      let targetModels = isLite
        ? [
            {
              name: model.name,
              api_url: model.api_url,
              api_key: model.api_key,
              model: model.model,
            },
          ]
        : [
            model,
            ...compareList.map((m) => ({
              name: m.name,
              api_url: m.api_url,
              api_key: m.api_key,
              model: m.model,
            })),
          ];
      // A skill can pin a specific model; otherwise send to active + compare models
      if (activeSkill?.model) {
        const pinned = models.find((m) => m.name === activeSkill.model);
        if (pinned)
          targetModels = [
            {
              name: pinned.name,
              api_url: pinned.api_url,
              api_key: pinned.api_key,
              model: pinned.model,
            },
          ];
      }
      // F2: 技能可覆写温度（如「严谨代码」用低温）——发送时注入目标模型配置
      if (activeSkill?.temperature != null) {
        targetModels = targetModels.map((m) => ({
          ...m,
          temperature: activeSkill.temperature as number,
        }));
      }

      // T-034: 显式传入钉住的 convId；缺省（无会话）时 sendMessage 自行创建。
      await sendMessage(finalContent, targetModels, systemPrompt, knowledgeContext, {
        convId: pinnedConvId ?? undefined,
      });
      setSkill(null); // skills apply to a single message
      setConvMentions([]); // @ 会话引用单次生效
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [
    input,
    isStreaming,
    isCompressing,
    model,
    sendMessage,
    ragEnabled,
    activeBaseId,
    compareList,
    quoted,
    onClearQuote,
    skill,
    convMentions,
    ragRerankEnabled,
    ragMode,
    models,
    isLite,
    t,
    // 以下均为 ref / useState setter（父组件内身份恒定），加入依赖不改变重建时机
    sendingRef,
    textareaRef,
    setConvMentions,
    setInput,
    setLastSources,
    setSending,
    setSkill,
    setToolStatus,
  ]);

  return { handleSend };
}

export interface RunChainArgs {
  input: string;
  model: ModelConfig | undefined;
  sendMessage: ReturnType<typeof useChatStore.getState>["sendMessage"];
  sendingRef: { current: boolean };
  setSending: (value: boolean) => void;
  setInput: (value: string) => void;
  setChainPick: (value: PromptChain[] | null) => void;
  setChainRunning: (value: boolean) => void;
}

/** prompt 链执行（`..` 触发的多步工作流）。从 ChatInput 抽出，依赖数组不变。 */
export function useRunChain({
  input,
  model,
  sendMessage,
  sendingRef,
  setSending,
  setInput,
  setChainPick,
  setChainRunning,
}: RunChainArgs) {
  const handleRunChain = useCallback(
    async (chain: PromptChain) => {
      if (!input.trim() || !model || sendingRef.current) return;
      const initial = input.trim();
      // T-034: 整条链钉住同一个会话，并占用同一个发送门闩。
      const pinnedConvId = useConversationStore.getState().activeId;
      sendingRef.current = true;
      setSending(true);
      setInput("");
      setChainPick(null);
      setChainRunning(true);
      try {
        // T-021: send 直接返回该步最终正文（已落库），不再回读最后一条 assistant。
        await runPromptChain(chain, initial, (content) =>
          sendMessage(content, [model], undefined, undefined, {
            convId: pinnedConvId ?? undefined,
          })
        );
      } catch (e) {
        logDiag(`Prompt chain error: ${String(e)}`);
      } finally {
        sendingRef.current = false;
        setSending(false);
        setChainRunning(false);
      }
    },
    // 以下均为 ref / useState setter（父组件内身份恒定），加入依赖不改变重建时机
    [input, model, sendMessage, sendingRef, setChainPick, setChainRunning, setInput, setSending]
  );

  return { handleRunChain };
}
