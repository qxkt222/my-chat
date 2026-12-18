import { useState } from "react";
import clsx from "clsx";
import { convertFileSrc } from "@tauri-apps/api/core";
import { UserRound, Plus, Trash2, Star, ImagePlus, Pencil } from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useT } from "@/lib/i18n";
import { pickFile, readFileBytes, writeFileBytes, getAppDir } from "@/lib/tauri";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { EmptyState } from "@/components/ui/EmptyState";
import type { Persona } from "@/types";

/** 用户自己的角色扮演(酒馆 Persona):多 persona + 头像 + 全局激活 */
export function PersonaManager() {
  const t = useT();
  const store = useCharacterStore();
  const [editing, setEditing] = useState<Persona | null>(null);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");

  const openNew = () => {
    setEditing({ id: "", name: "", description: "", avatarPath: "", created_at: "" });
    setName("");
    setDesc("");
  };
  const openEdit = (p: Persona) => {
    setEditing(p);
    setName(p.name);
    setDesc(p.description);
  };

  const save = async () => {
    if (!editing || !name.trim()) return;
    if (editing.id) {
      await store.savePersona({ ...editing, name: name.trim(), description: desc.trim() });
    } else {
      await store.createPersona(name.trim(), desc.trim());
    }
    setEditing(null);
  };

  const removePersona = async (p: Persona) => {
    if (!(await askConfirm(`确定删除人设「${p.name}」？`))) return;
    await store.removePersona(p.id);
    if (editing?.id === p.id) setEditing(null);
  };

  const setAvatar = async (p: Persona) => {
    const path = await pickFile("图片", ["png", "jpg", "jpeg", "webp"]);
    if (!path) return;
    const b64 = await readFileBytes(path);
    const appDir = await getAppDir();
    const avatarPath = `${appDir}/characters/avatars/persona-${p.id}.png`;
    await writeFileBytes(avatarPath, b64);
    await store.savePersona({ ...p, avatarPath });
  };

  return (
    <div className="space-y-sp-3">
      <div className="flex flex-wrap items-center gap-sp-2">
        <UserRound className="h-4 w-4 text-blue-500" />
        <span className="text-fs-15 font-semibold text-ink">{t("persona.title")}</span>
        <span className="truncate text-fs-11 text-ink-mute">{t("persona.subtitle")}</span>
        <div className="flex-1" />
        <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={openNew}>
          {t("persona.new")}
        </Button>
      </div>

      {store.personas.length === 0 ? (
        <EmptyState
          icon={<UserRound className="h-6 w-6" />}
          title={t("persona.empty")}
          description="创建一个人设，角色扮演里的 {{user}} 就是 TA"
        />
      ) : (
        <div className="grid gap-sp-2 sm:grid-cols-2">
          {store.personas.map((p) => {
            const active = store.activePersonaId === p.id;
            return (
              <div
                key={p.id}
                className={clsx(
                  "flex items-center gap-sp-2 rounded-[var(--radius-md)] border px-sp-2 py-sp-2",
                  active ? "border-blue-200 bg-blue-50" : "border-line bg-surface"
                )}
              >
                <button
                  type="button"
                  onClick={() => void setAvatar(p)}
                  title={t("persona.avatar")}
                  className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-2 hover:opacity-80"
                >
                  {p.avatarPath ? (
                    <img
                      src={convertFileSrc(p.avatarPath)}
                      alt={p.name}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <ImagePlus className="h-3.5 w-3.5 text-ink-mute" />
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-fs-12 font-medium text-ink">{p.name}</div>
                  <div className="truncate text-fs-11 text-ink-mute">{p.description || "—"}</div>
                </div>
                <IconButton
                  size="sm"
                  icon={<Star className={clsx("h-3.5 w-3.5", active && "text-warning")} />}
                  label={t("persona.activate")}
                  onClick={() => void store.setActivePersona(p.id)}
                />
                <IconButton
                  size="sm"
                  icon={<Pencil className="h-3.5 w-3.5" />}
                  label={t("memory.edit")}
                  onClick={() => openEdit(p)}
                />
                <IconButton
                  size="sm"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  label={t("memory.delete")}
                  className="hover:text-danger"
                  onClick={() => void removePersona(p)}
                />
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <div className="space-y-sp-2 rounded-[var(--radius-md)] border border-line bg-surface-2/40 p-sp-3">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("persona.name")}
          />
          <Textarea
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            rows={3}
            placeholder={t("persona.descPlaceholder")}
          />
          <div className="flex justify-end gap-sp-2">
            <Button variant="ghost" onClick={() => setEditing(null)}>
              {t("settings.cancel")}
            </Button>
            <Button onClick={() => void save()} disabled={!name.trim()}>
              {t("settings.save")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
