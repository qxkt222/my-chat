// workspaces/TranslationWorkspace.tsx — 翻译工作区
//
// 引擎来自设置 → 翻译（useTranslateStore），统一走 commands/translate
// （Google / DeepL / LibreTranslate / 本地 OpenAI 兼容），不再直接 streamChat。
// 对话模型只作为可选的「AI 润色」步骤，默认关闭。

import { useEffect, useRef, useState } from "react";
import { Check, Copy, CornerUpLeft, Plus, Sparkles } from "lucide-react";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useTranslateStore } from "@/stores/useTranslateStore";
import { streamChat, cancelChat } from "@/lib/tauri";
import { TARGET_LANGS, translateText } from "@/lib/translate";
import { useT } from "@/lib/i18n";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { Switch } from "@/components/ui/Switch";

/**
 * AppShell 用条件渲染切工作区，离开就会卸载组件。把源文本 / 目标语言 / 译文 /
 * 润色开关放在模块级缓存里，回来时 useState 从缓存初始化，用户不会丢失输入。
 * 卸载时取消在途润色流。
 */
const uiCache = {
  src: "",
  target: "中文",
  out: "",
  polish: false,
};

/** 缓存只允许模块作用域写入：组件内直接改模块变量会被 react-hooks/immutability 拦下 */
function rememberUi<K extends keyof typeof uiCache>(key: K, value: (typeof uiCache)[K]): void {
  uiCache[key] = value;
}

const ENGINE_LABELS: Record<string, string> = {
  google: "Google 翻译",
  deepl: "DeepL",
  libre: "LibreTranslate",
  local: "本地模型",
};

export function TranslationWorkspace() {
  const t = useT();
  const models = useSettingsStore((s) => s.models);
  const activeModel = useSettingsStore((s) => s.activeModel);
  const engine = useTranslateStore((s) => s.engine);
  const loadTranslate = useTranslateStore((s) => s.load);
  const model = models.find((m) => m.name === activeModel);

  const [src, setSrcState] = useState(uiCache.src);
  const [target, setTargetState] = useState(uiCache.target);
  const [out, setOutState] = useState(uiCache.out);
  const [polish, setPolishState] = useState(uiCache.polish);
  const [busy, setBusy] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  /** 在途润色请求 id：卸载清理时用它取消流 */
  const requestRef = useRef<string | null>(null);

  // 设置里可能还没加载过引擎配置：进来补一次（load 自身容错）
  useEffect(() => {
    void loadTranslate();
  }, [loadTranslate]);

  // 受控 setter：同步模块级缓存，卸载后回来仍能恢复
  const setSrc = (v: string) => {
    rememberUi("src", v);
    setSrcState(v);
  };
  const setTarget = (v: string) => {
    rememberUi("target", v);
    setTargetState(v);
  };
  const setOut = (v: string) => {
    rememberUi("out", v);
    setOutState(v);
  };
  const setPolish = (v: boolean) => {
    rememberUi("polish", v);
    setPolishState(v);
  };

  useEffect(
    () => () => {
      const id = requestRef.current;
      requestRef.current = null;
      if (id) cancelChat(id);
    },
    []
  );

  /** 可选步骤：用对话模型润色引擎译文（保留原译文直到润色完成）。 */
  const runPolish = async (base: string): Promise<void> => {
    if (!model || !base.trim()) return;
    const requestId = crypto.randomUUID();
    requestRef.current = requestId;
    setPolishing(true);
    let acc = "";
    try {
      await streamChat(
        {
          model_config: {
            name: model.name,
            provider: model.provider || "",
            api_url: model.api_url,
            api_key: model.api_key,
            model: model.model,
          },
          messages: [
            {
              role: "system",
              content: "你是译文润色助手。只输出润色后的译文，保持原意与格式，不要解释。",
            },
            { role: "user", content: base },
          ],
          temperature: 0.3,
          thinking_enabled: false,
        },
        requestId,
        {
          onToken: (d) => {
            acc += d;
            setOut(acc);
          },
          onDone: () => {
            if (requestRef.current === requestId) requestRef.current = null;
            if (!acc.trim()) setOut(base);
            setPolishing(false);
          },
          onError: (e) => {
            if (requestRef.current === requestId) requestRef.current = null;
            setOut(base);
            setErr(`润色失败：${String(e)}`);
            setPolishing(false);
          },
        }
      );
    } catch (e) {
      if (requestRef.current === requestId) requestRef.current = null;
      setOut(base);
      setErr(`润色失败：${String(e)}`);
      setPolishing(false);
    }
  };

  const doTranslate = async () => {
    const text = src.trim();
    if (!text || busy || polishing) return;
    setBusy(true);
    setErr("");
    setOut("");
    try {
      const translated = await translateText(text, target);
      setOut(translated);
      if (polish && model) await runPolish(translated);
    } catch (e) {
      setErr(`${t("trans.fail")}${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const copyOut = () => {
    if (!out) return;
    navigator.clipboard
      .writeText(out)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => undefined);
  };

  const replaceSrc = () => {
    if (!out) return;
    setSrc(out);
  };

  const appendToSrc = () => {
    if (!out) return;
    setSrc(src.trim() ? `${src}\n${out}` : out);
  };

  const engineLabel = ENGINE_LABELS[engine] ?? engine;
  const targetOptions = TARGET_LANGS.map((l) => ({ value: l, label: l }));

  return (
    <Panel
      title={t("trans.title")}
      subtitle={`当前引擎：${engineLabel}${polish ? " · AI 润色已开启" : ""}`}
      actions={
        <div className="flex items-center gap-sp-2">
          <Badge tone="blue">{engineLabel}</Badge>
          <div className="w-32">
            <Select
              aria-label="目标语言"
              value={target}
              onChange={setTarget}
              options={targetOptions}
            />
          </div>
        </div>
      }
    >
      <div className="flex h-full min-h-0 flex-col gap-sp-3">
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-sp-3">
          <div className="flex min-h-0 flex-col gap-sp-2">
            <div className="text-fs-12 font-medium text-ink-dim">原文</div>
            <Textarea
              value={src}
              onChange={(e) => setSrc(e.target.value)}
              placeholder={t("trans.srcPlaceholder")}
              className="min-h-[240px] flex-1 resize-none"
            />
          </div>
          <div className="flex min-h-0 flex-col gap-sp-2">
            <div className="flex items-center gap-sp-2 text-fs-12 font-medium text-ink-dim">
              译文
              {polishing && <Badge tone="blue">润色中…</Badge>}
            </div>
            <Textarea
              value={out}
              readOnly
              placeholder={t("trans.outPlaceholder")}
              className="min-h-[240px] flex-1 resize-none bg-surface-2"
            />
          </div>
        </div>

        {err && (
          <div
            role="alert"
            className="rounded-[var(--radius-sm)] border border-danger bg-danger-bg px-sp-3 py-sp-2 text-fs-12 text-danger"
          >
            {err}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-sp-2 border-t border-line pt-sp-3">
          <Switch checked={polish} onChange={setPolish} label="AI 润色" ariaLabel="AI 润色" />
          <span className="text-fs-11 text-ink-mute">
            {model ? `使用 ${model.name}` : "未配置对话模型，润色不可用"}
          </span>
          <div className="flex-1" />
          <Button
            size="sm"
            variant="ghost"
            icon={copied ? <Check /> : <Copy />}
            onClick={copyOut}
            disabled={!out}
          >
            {copied ? "已复制" : "复制"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<CornerUpLeft />}
            onClick={replaceSrc}
            disabled={!out}
          >
            替换原文
          </Button>
          <Button size="sm" variant="ghost" icon={<Plus />} onClick={appendToSrc} disabled={!out}>
            追加到原文
          </Button>
          <Button
            icon={<Sparkles />}
            loading={busy || polishing}
            onClick={() => void doTranslate()}
            disabled={!src.trim() || busy || polishing}
          >
            {busy || polishing ? t("trans.busy") : t("trans.button")}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
