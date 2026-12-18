import { useState, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { ImagePlus, UserRound, BookOpen, Smile } from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useT } from "@/lib/i18n";
import { pickFile, readFileBytes, getAppDir, writeFileBytes } from "@/lib/tauri";
import { showToast } from "@/components/ui/Toast";
import { emotionKeys, emotionImagePath } from "@/lib/emotion";
import { loreEntriesToText, mergeLoreBook } from "@/lib/character-card";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Select } from "@/components/ui/Select";
import type { CharacterCard } from "@/types";

interface Props {
  card: CharacterCard;
  /** null = 新建 */
  isNew?: boolean;
  onClose: () => void;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-sp-1 block text-fs-11 font-medium text-ink-mute">{label}</span>
      {children}
    </label>
  );
}

/** 角色卡编辑器:全字段 + 头像 + 内嵌世界书(行格式"关键词:内容")+ 预设下拉 + 转换人设 */
export function CharacterEditor({ card, isNew, onClose }: Props) {
  const t = useT();
  const store = useCharacterStore();
  const [form, setForm] = useState<CharacterCard>({ ...card });
  // 行格式只用于显示:多行内容被转义成一行,保存时再按索引合并回原条目
  const [loreText, setLoreText] = useState(() =>
    loreEntriesToText(card.character_book?.entries || [])
  );
  const [avatarB64, setAvatarB64] = useState<string | null>(null);

  const patch = (p: Partial<CharacterCard>) => setForm((f) => ({ ...f, ...p }));

  const uploadAvatar = async () => {
    const path = await pickFile("图片", ["png", "jpg", "jpeg", "webp"]);
    if (!path) return;
    const b64 = await readFileBytes(path);
    setAvatarB64(b64);
  };

  /** 上传某个情绪的表情图(存 avatars/emotions/{cardId}/{key}.png) */
  const uploadEmotion = async (emotionKey: string) => {
    const path = await pickFile("图片", ["png", "jpg", "jpeg", "webp"]);
    if (!path) return;
    const b64 = await readFileBytes(path);
    const appDir = await getAppDir();
    const dest = `${appDir}/characters/avatars/emotions/${form.id}/${emotionKey}.png`;
    await writeFileBytes(dest, b64);
    showToast("success", t("char.emotionSaved", { key: emotionKey }));
  };

  const save = async () => {
    // isNew 时沿用 emptyCard 的 id,保证头像路径与卡 id 一致
    const finalCard: CharacterCard = {
      ...form,
      name: form.name.trim() || "Unnamed",
      // 只合并用户实际编辑的字段;原 book 的 name/scan_depth/token_budget 与条目
      // 高级字段(selective/constant/keyssecondary/...)全部保留(T-022)
      character_book: mergeLoreBook(form.character_book, loreText, `${form.name} 世界观`),
    };
    if (avatarB64) {
      const appDir = await getAppDir();
      finalCard.avatarPath = `${appDir}/characters/avatars/${finalCard.id}.png`;
      await writeFileBytes(finalCard.avatarPath, avatarB64);
    }
    if (isNew) {
      await store.createCharacter(finalCard);
    } else {
      await store.saveCharacter({ ...finalCard, updated_at: new Date().toISOString() });
    }
    showToast("success", t("char.saved"));
    onClose();
  };

  /** 转换为人设:取 name + description(酒馆惯例,{{user}}/{{char}} 需按需调整) */
  const convertToPersona = async () => {
    if (!form.name.trim()) return;
    await store.createPersona(form.name.trim(), form.description.trim());
    showToast("success", t("char.convertPersonaDone"));
  };

  const footer = (
    <>
      <Button
        variant="ghost"
        icon={<UserRound className="h-3.5 w-3.5" />}
        onClick={() => void convertToPersona()}
        title={t("char.convertPersona")}
      >
        {t("char.convertPersona")}
      </Button>
      <div className="flex-1" />
      <Button variant="ghost" onClick={onClose}>
        {t("settings.cancel")}
      </Button>
      <Button onClick={() => void save()}>{t("settings.save")}</Button>
    </>
  );

  return (
    <Dialog
      open
      onClose={onClose}
      title={isNew ? t("char.new") : t("char.edit")}
      footer={footer}
      width={720}
    >
      <div className="space-y-sp-3">
        {/* 头像 + 名称 */}
        <div className="flex items-start gap-sp-3">
          <button
            type="button"
            onClick={() => void uploadAvatar()}
            title={t("char.avatar")}
            className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-md)] border border-line bg-surface-2 hover:opacity-80"
          >
            {avatarB64 ? (
              <img
                src={`data:image/png;base64,${avatarB64}`}
                alt="avatar"
                className="h-full w-full object-cover"
              />
            ) : form.avatarPath ? (
              <img
                src={convertFileSrc(form.avatarPath)}
                alt="avatar"
                className="h-full w-full object-cover"
              />
            ) : (
              <ImagePlus className="h-5 w-5 text-ink-mute" />
            )}
          </button>
          <div className="flex-1 space-y-sp-2">
            <Field label={`${t("char.name")} *`}>
              <Input value={form.name} onChange={(e) => patch({ name: e.target.value })} />
            </Field>
            <div className="grid gap-sp-2 sm:grid-cols-2">
              <Field label={t("char.tags")}>
                <Input
                  value={form.tags.join(", ")}
                  onChange={(e) =>
                    patch({
                      tags: e.target.value
                        .split(/[,，]/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </Field>
              <Field label={t("char.preset")}>
                <Select
                  value={form.presetId || ""}
                  onChange={(value) => patch({ presetId: value || undefined })}
                  options={[
                    { value: "", label: t("char.presetNone") },
                    ...store.presets.map((p) => ({ value: p.id, label: p.name })),
                  ]}
                />
              </Field>
            </div>
            {/* 绑定独立世界书(角色级,多选;与全局/内嵌/Persona/会话合并注入) */}
            <div>
              <span className="mb-sp-1 block text-fs-11 font-medium text-ink-mute">
                {t("char.lorebookBind")}
              </span>
              <div className="flex flex-wrap gap-sp-1">
                {Object.entries(store.lorebooks).length === 0 && (
                  <span className="text-fs-11 text-ink-mute">{t("char.lorebookBindNone")}</span>
                )}
                {Object.entries(store.lorebooks).map(([id, b]) => {
                  const on = form.lorebookIds?.includes(id) ?? false;
                  return (
                    <Checkbox
                      key={id}
                      checked={on}
                      onChange={(checked) =>
                        patch({
                          lorebookIds: checked
                            ? [...(form.lorebookIds || []), id]
                            : (form.lorebookIds || []).filter((x) => x !== id),
                        })
                      }
                      label={b.name || id}
                      className={on ? "text-blue-600" : ""}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <Field label={t("char.description")}>
          <Textarea
            value={form.description}
            onChange={(e) => patch({ description: e.target.value })}
            rows={3}
          />
        </Field>

        <div className="grid gap-sp-2 sm:grid-cols-2">
          <Field label={t("char.personality")}>
            <Textarea
              value={form.personality}
              onChange={(e) => patch({ personality: e.target.value })}
              rows={2}
            />
          </Field>
          <Field label={t("char.scenario")}>
            <Textarea
              value={form.scenario}
              onChange={(e) => patch({ scenario: e.target.value })}
              rows={2}
            />
          </Field>
        </div>

        <Field label={t("char.firstMes")}>
          <Textarea
            value={form.first_mes}
            onChange={(e) => patch({ first_mes: e.target.value })}
            rows={3}
            placeholder="支持 {{user}} / {{char}} 宏"
          />
        </Field>
        <Field label={t("char.alternateGreetings")}>
          <Textarea
            value={form.alternate_greetings.join("\n---\n")}
            onChange={(e) =>
              patch({
                alternate_greetings: e.target.value
                  .split(/^---$/m)
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
            rows={2}
            placeholder="多个开场备用,用 --- 分隔"
          />
        </Field>
        <Field label={t("char.mesExample")}>
          <Textarea
            value={form.mes_example}
            onChange={(e) => patch({ mes_example: e.target.value })}
            rows={3}
          />
        </Field>

        <Field label={t("char.systemPrompt")}>
          <Textarea
            value={form.system_prompt}
            onChange={(e) => patch({ system_prompt: e.target.value })}
            rows={3}
            placeholder={`可留空用预设模板。支持 ${"{{char}} / {{user}} / {{description}} / {{lorebook}}"} 等宏`}
          />
        </Field>
        <Field label={t("char.postHistory")}>
          <Textarea
            value={form.post_history_instructions}
            onChange={(e) => patch({ post_history_instructions: e.target.value })}
            rows={2}
          />
        </Field>

        {/* V3 扩展:深度提示词(酒馆 Depth Prompt)——对话到第 N 条消息时注入 */}
        <div className="grid grid-cols-[100px_1fr] gap-sp-2">
          <Field label={t("char.depthPromptDepth")}>
            <Input
              type="number"
              min={0}
              value={form.depth_prompt?.depth ?? 0}
              onChange={(e) =>
                patch({
                  depth_prompt: {
                    depth: Math.max(0, Math.floor(+e.target.value || 0)),
                    prompt: form.depth_prompt?.prompt || "",
                  },
                })
              }
            />
          </Field>
          <Field label={t("char.depthPrompt")}>
            <Textarea
              value={form.depth_prompt?.prompt || ""}
              onChange={(e) =>
                patch({
                  depth_prompt: {
                    depth: form.depth_prompt?.depth ?? 0,
                    prompt: e.target.value,
                  },
                })
              }
              rows={2}
              placeholder={t("char.depthPromptPlaceholder")}
            />
          </Field>
        </div>

        {/* 内嵌世界书(行格式:关键词:内容) */}
        <div>
          <div className="mb-sp-1 flex items-center gap-sp-1">
            <BookOpen className="h-3 w-3 text-blue-500" />
            <span className="text-fs-11 font-medium text-ink-mute">{t("char.loreEmbedded")}</span>
          </div>
          <Textarea
            value={loreText}
            onChange={(e) => setLoreText(e.target.value)}
            rows={4}
            placeholder="每行一条:关键词1,关键词2:条目内容(对话中出现关键词时自动注入)"
            className="font-mono"
          />
        </div>

        {/* 表情管理(酒馆 Character Expressions):卡带 extensions.emotions 时显示 */}
        <div>
          <div className="mb-sp-1 flex items-center gap-sp-1">
            <Smile className="h-3 w-3 text-blue-500" />
            <span className="text-fs-11 font-medium text-ink-mute">{t("char.emotions")}</span>
          </div>
          {emotionKeys(form).length === 0 ? (
            <p className="text-fs-11 text-ink-mute">{t("char.noEmotions")}</p>
          ) : (
            <div className="flex flex-wrap gap-sp-2">
              {emotionKeys(form).map((key) => {
                const path = emotionImagePath(form, key);
                return (
                  <div key={key} className="flex flex-col items-center gap-sp-1">
                    <button
                      type="button"
                      onClick={() => void uploadEmotion(key)}
                      title={t("char.emotionUpload", { key })}
                      className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-[var(--radius-md)] border border-line bg-surface-2 hover:opacity-80"
                    >
                      {path ? (
                        <img
                          src={convertFileSrc(path)}
                          alt={key}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ImagePlus className="h-4 w-4 text-ink-mute" />
                      )}
                    </button>
                    <span className="text-fs-11 text-ink-mute">{key}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
