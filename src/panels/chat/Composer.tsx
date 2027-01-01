// panels/chat/Composer.tsx — 输入区：多行输入、附件（host.dialog.openFile + host.fs 读取）、
// `@` 引用（referenceRegistry：registerReferenceSource 注册的来源）、`/` 命令（会话 commands ns + 壳 palette provider）、
// 发送/停止、编辑重发提示、约算 token 提示（lib/context-budget estimateTokens + lib/token-counter formatTokens）。
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Paperclip, Send, Square, X } from "lucide-react";
import { Button } from "@/ui/primitives";
import { AttachmentChip } from "@/ui/kit";
import { formatTokens } from "@/lib/token-counter";
import { estimateTokens } from "@/lib/context-budget";
import { paletteRegistry } from "@/shell/paletteRegistry";
import { referenceRegistry } from "@/shell/paletteReferences";
import type { PanelHostApi } from "@/host/types";
import {
  activeTrigger,
  applyTriggerText,
  bytesToBase64,
  fileBaseName,
  filterSlashItems,
  mimeTypeForImageName,
  toMentionItem,
  toSlashItems,
} from "./logic";
import { readHostAttachment } from "./api";
import type {
  CommandDescriptorView,
  ComposerAttachment,
  MentionItemView,
  SlashItemView,
  TriggerMatch,
} from "./types";
import type { ChatT } from "./i18n";
import css from "./chat.module.css";

export interface ComposerProps {
  t: ChatT;
  host: PanelHostApi;
  value: string;
  onChange: (value: string) => void;
  commands: readonly CommandDescriptorView[];
  kernelReady: boolean;
  readOnly: boolean;
  running: boolean;
  sending: boolean;
  editing: boolean;
  onCancelEdit: () => void;
  onSend: (text: string, attachments: readonly ComposerAttachment[]) => Promise<boolean>;
  onStop: () => void;
  onAttachmentError: (name: string) => void;
}

interface ShellSlashItem {
  id: string;
  title: string;
  description: string;
  run: () => void | Promise<void>;
}

const DIALOG_FILTERS = [
  { name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] },
  {
    name: "Text",
    extensions: ["txt", "md", "json", "csv", "log", "js", "ts", "tsx", "py", "yml", "yaml"],
  },
  { name: "All files", extensions: ["*"] },
];

export function Composer(props: ComposerProps): ReactNode {
  const { t, host, value, onChange, commands } = props;
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [mentionResult, setMentionResult] = useState<{ query: string; items: MentionItemView[] }>({
    query: "",
    items: [],
  });
  const [slashResult, setSlashResult] = useState<{ query: string; items: ShellSlashItem[] }>({
    query: "",
    items: [],
  });
  const [picking, setPicking] = useState(false);
  const attCounter = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const mentionMatch: TriggerMatch | null = activeTrigger(value, "@");
  const slashMatch: TriggerMatch | null = activeTrigger(value, "/");
  const mentionQuery = mentionMatch?.query ?? "";
  const slashQuery = slashMatch?.query ?? "";

  const mentionActive = mentionMatch !== null;
  const slashActive = slashMatch !== null;
  // 仅展示与当前查询匹配的结果（避免换词瞬间闪出上一词的候选）。
  const mentionItems =
    mentionActive && mentionResult.query === mentionQuery ? mentionResult.items : [];
  const shellSlash = slashActive && slashResult.query === slashQuery ? slashResult.items : [];

  // `@` 引用：聚合经 uiServices.registerReferenceSource 注册的全部来源。
  useEffect(() => {
    if (!mentionActive) return;
    const ac = new AbortController();
    let live = true;
    const query = mentionQuery;
    const sources = referenceRegistry.sources();
    const load = async (): Promise<void> => {
      const collected: MentionItemView[] = [];
      await Promise.all(
        sources.map(async (source) => {
          try {
            const refs = await source.search(query, ac.signal);
            for (const ref of refs) {
              collected.push(
                toMentionItem(`${source.id}:${ref.id}`, ref.kind, ref.title, ref.subtitle ?? "")
              );
            }
          } catch {
            // 单个来源失败忽略
          }
        })
      );
      if (!live) return;
      setMentionResult({ query, items: collected.slice(0, 30) });
    };
    void load();
    return () => {
      live = false;
      ac.abort();
    };
  }, [mentionActive, mentionQuery]);

  // `/` 命令：壳 palette provider（prefix === "/"）与会话 commands ns 合并。
  useEffect(() => {
    if (!slashActive) return;
    const ac = new AbortController();
    let live = true;
    const query = slashQuery;
    const providers = paletteRegistry.providers().filter((p) => p.prefix === "/");
    const load = async (): Promise<void> => {
      const collected: ShellSlashItem[] = [];
      await Promise.all(
        providers.map(async (provider) => {
          try {
            const items = await provider.search(query, ac.signal);
            for (const item of items) {
              collected.push({
                id: `shell:${item.id}`,
                title: item.title,
                description: item.subtitle ?? "",
                run: item.run,
              });
            }
          } catch {
            // 单个 provider 失败忽略
          }
        })
      );
      if (!live) return;
      setSlashResult({ query, items: collected });
    };
    void load();
    return () => {
      live = false;
      ac.abort();
    };
  }, [slashActive, slashQuery]);

  const dshSlashItems: SlashItemView[] = filterSlashItems(toSlashItems(commands), slashQuery);

  const readyAttachments = attachments.filter((a) => a.status === "ready");
  const canSend =
    props.kernelReady &&
    !props.readOnly &&
    !props.sending &&
    (value.trim() !== "" || readyAttachments.length > 0);
  const blocked = !props.kernelReady || props.readOnly;

  const pickAttachment = async (): Promise<void> => {
    if (picking || blocked) return;
    setPicking(true);
    try {
      const path = await host.dialog.openFile({ filters: DIALOG_FILTERS });
      if (path === "") return;
      const name = fileBaseName(path);
      const imageMime = mimeTypeForImageName(name);
      attCounter.current += 1;
      const id = `att-${attCounter.current}`;
      const pending: ComposerAttachment = {
        id,
        name,
        path,
        kind: imageMime !== null ? "image" : "file",
        mediaType: imageMime,
        size: null,
        dataBase64: null,
        text: null,
        status: "reading",
      };
      setAttachments((prev) => [...prev, pending]);
      try {
        const read = await readHostAttachment(host, path, imageMime, name, bytesToBase64);
        setAttachments((prev) =>
          prev.map((a) =>
            a.id === id
              ? {
                  ...a,
                  kind: read.kind,
                  mediaType: read.mediaType,
                  size: read.size,
                  dataBase64: read.dataBase64,
                  text: read.text,
                  status: "ready",
                }
              : a
          )
        );
      } catch {
        setAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, status: "failed" } : a)));
        props.onAttachmentError(name);
      }
    } catch {
      // 对话框不可用：忽略
    } finally {
      setPicking(false);
    }
  };

  const removeAttachment = (id: string): void => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const chooseMention = (item: MentionItemView): void => {
    if (mentionMatch === null) return;
    onChange(applyTriggerText(value, mentionMatch, item.insertText));
    textareaRef.current?.focus();
  };

  const chooseDshSlash = (item: SlashItemView): void => {
    if (slashMatch === null) return;
    onChange(applyTriggerText(value, slashMatch, item.title));
    textareaRef.current?.focus();
  };

  const chooseShellSlash = (item: ShellSlashItem): void => {
    void Promise.resolve(item.run()).catch(() => undefined);
    onChange("");
  };

  const submit = async (): Promise<void> => {
    if (!canSend) return;
    const ok = await props.onSend(value, attachments);
    if (ok) {
      onChange("");
      setAttachments([]);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && !event.shiftKey) {
      if (event.nativeEvent.isComposing === true) return;
      event.preventDefault();
      void submit();
    }
  };

  const placeholder = props.readOnly
    ? t("panel.chat.composer.readOnly")
    : !props.kernelReady
      ? t("panel.chat.composer.needKernel")
      : t("panel.chat.composer.placeholder");

  const showMention = mentionActive && !blocked;
  const showSlash = slashActive && !blocked;

  return (
    <form className={css.composer} onSubmit={onSubmit} data-testid="chat-composer">
      {props.editing && (
        <div className={css.editBanner} data-testid="chat-edit-banner">
          <span>{t("panel.chat.message.editBanner")}</span>
          <Button
            size="sm"
            variant="ghost"
            icon={<X size={13} />}
            onClick={props.onCancelEdit}
            data-testid="chat-cancel-edit"
          >
            {t("panel.chat.message.cancelEdit")}
          </Button>
        </div>
      )}

      {attachments.length > 0 && (
        <div
          className={css.attachments}
          data-testid="chat-attachments"
          aria-label={t("panel.chat.composer.attachmentsLabel")}
        >
          {attachments.map((att) => (
            <AttachmentChip
              key={att.id}
              name={att.name}
              testId="chat-attachment"
              kind={
                att.kind === "image"
                  ? t("panel.chat.composer.kindImage")
                  : t("panel.chat.composer.kindFile")
              }
              status={
                att.status === "reading"
                  ? "uploading"
                  : att.status === "failed"
                    ? "failed"
                    : "ready"
              }
              {...(att.size !== null && att.status === "ready" ? { size: att.size } : {})}
              onRemove={() => {
                removeAttachment(att.id);
              }}
              removeLabel={t("panel.chat.composer.removeAttachment")}
            />
          ))}
        </div>
      )}

      <div className={css.composerBox}>
        {showMention && (
          <div
            className={css.popup}
            role="listbox"
            aria-label={t("panel.chat.composer.mentionTitle")}
            data-testid="chat-mention-popup"
          >
            <div className={css.popupTitle}>{t("panel.chat.composer.mentionTitle")}</div>
            {mentionItems.length === 0 ? (
              <p className={css.popupEmpty}>{t("panel.chat.composer.noMatches")}</p>
            ) : (
              mentionItems.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className={css.popupItem}
                  data-testid={`chat-mention-${index}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    chooseMention(item);
                  }}
                >
                  <span className={css.popupItemTitle}>{item.title}</span>
                  <span className={css.popupSub}>{item.subtitle}</span>
                </button>
              ))
            )}
          </div>
        )}

        {showSlash && (
          <div
            className={css.popup}
            role="listbox"
            aria-label={t("panel.chat.composer.slashTitle")}
            data-testid="chat-slash-popup"
          >
            <div className={css.popupTitle}>{t("panel.chat.composer.slashTitle")}</div>
            {dshSlashItems.length === 0 && shellSlash.length === 0 ? (
              <p className={css.popupEmpty}>{t("panel.chat.composer.noMatches")}</p>
            ) : (
              <>
                {dshSlashItems.map((item, index) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={false}
                    className={css.popupItem}
                    data-testid={`chat-slash-${index}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      chooseDshSlash(item);
                    }}
                  >
                    <span className={css.popupItemTitle}>{item.title}</span>
                    <span className={css.popupSub}>{item.description}</span>
                  </button>
                ))}
                {shellSlash.map((item, index) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={false}
                    className={css.popupItem}
                    data-testid={`chat-shell-slash-${index}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      chooseShellSlash(item);
                    }}
                  >
                    <span className={css.popupItemTitle}>{item.title}</span>
                    <span className={css.popupSub}>{item.description}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className={css.textarea}
          value={value}
          rows={3}
          placeholder={placeholder}
          aria-label={t("panel.chat.composer.label")}
          disabled={blocked}
          data-testid="chat-input"
          onChange={(e) => {
            onChange(e.currentTarget.value);
          }}
          onKeyDown={onKeyDown}
        />

        <div className={css.composerBar}>
          <button
            type="button"
            className={css.iconBtn}
            onClick={() => {
              void pickAttachment();
            }}
            disabled={blocked || picking}
            aria-label={t("panel.chat.composer.attach")}
            title={t("panel.chat.composer.attach")}
            data-testid="chat-attach"
          >
            <Paperclip size={15} />
          </button>
          <span className={css.composerHint}>
            {value.trim() !== ""
              ? t("panel.chat.composer.tokens", { tokens: formatTokens(estimateTokens(value)) })
              : props.running
                ? t("panel.chat.composer.runningHint")
                : ""}
          </span>
          {props.running && (
            <Button
              variant="outline"
              size="sm"
              icon={<Square size={13} />}
              onClick={props.onStop}
              data-testid="chat-stop"
            >
              {t("panel.chat.stopGenerating")}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            type="submit"
            icon={<Send size={14} />}
            disabled={!canSend}
            data-testid="chat-send"
          >
            {props.sending ? t("panel.chat.sending") : t("panel.chat.send")}
          </Button>
        </div>
      </div>
    </form>
  );
}
