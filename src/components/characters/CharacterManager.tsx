import { useMemo, useState } from "react";
import clsx from "clsx";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  Plus,
  Trash2,
  Star,
  Upload,
  Download,
  Pencil,
  Users,
  Image as ImageIcon,
  FileJson,
  Undo2,
} from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useT } from "@/lib/i18n";
import {
  pickFile,
  readFile,
  readFileBytes,
  writeFile,
  writeFileBytes,
  getAppDir,
} from "@/lib/tauri";
import { parseCharacterPng } from "@/lib/character-card";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { SearchInput } from "@/components/ui/SearchInput";
import { ListRow } from "@/components/ui/ListRow";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadingState } from "@/components/ui/LoadingState";
import { ErrorState } from "@/components/ui/ErrorState";
import { CharacterEditor } from "./CharacterEditor";
import { PersonaManager } from "./PersonaManager";
import type { CharacterCard } from "@/types";

function emptyCard(): CharacterCard {
  return {
    id: crypto.randomUUID(),
    specVersion: "",
    name: "",
    description: "",
    personality: "",
    scenario: "",
    first_mes: "",
    mes_example: "",
    creator_notes: "",
    system_prompt: "",
    post_history_instructions: "",
    alternate_greetings: [],
    tags: [],
    creator: "",
    character_version: "",
    avatarPath: "",
    created_at: "",
    updated_at: "",
  };
}

function Avatar({ card, size }: { card: CharacterCard; size: "sm" | "lg" }) {
  const box = size === "lg" ? "h-24 w-24" : "h-8 w-8";
  return (
    <span
      className={clsx(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-md)] bg-surface-2",
        box
      )}
    >
      {card.avatarPath ? (
        <img
          src={convertFileSrc(card.avatarPath)}
          alt={card.name}
          className="h-full w-full object-cover"
        />
      ) : (
        <Users className="h-4 w-4 text-ink-mute" />
      )}
    </span>
  );
}

function Section({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-fs-11 font-medium text-ink-mute">{label}</dt>
      <dd className="mt-sp-1 whitespace-pre-wrap break-words text-fs-13 leading-lh-body text-ink">
        {value || "—"}
      </dd>
    </div>
  );
}

/**
 * 角色卡面板：左侧列表 + 右侧详情/编辑。
 *
 * 为什么把 Persona 放进右侧空白态：角色扮演里「我扮演谁」与「有哪些角色卡」是
 * 两个并列入口，但主入口仍是角色卡。未选中卡片时展示 Persona，选中卡片后进入
 * 卡片详情；窄屏下详情占满整宽，返回按钮回列表。
 */
export function CharacterManager() {
  const t = useT();
  const store = useCharacterStore();
  const [editing, setEditing] = useState<CharacterCard | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  const characters = store.characters;
  const selected = characters.find((c) => c.id === selectedId) ?? null;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return characters;
    return characters.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.tags.some((tag) => tag.toLowerCase().includes(q)) ||
        c.description.toLowerCase().includes(q)
    );
  }, [characters, search]);

  const startNew = () => {
    setEditing(emptyCard());
    setIsNew(true);
  };
  const startEdit = (c: CharacterCard) => {
    setEditing(c);
    setIsNew(false);
  };

  const importCard = async () => {
    const path = await pickFile("角色卡", ["json", "png"]);
    if (!path) return;
    const ext = path.split(".").pop()?.toLowerCase() || "";
    try {
      if (ext === "png") {
        const b64 = await readFileBytes(path);
        const parsed = parseCharacterPng(b64);
        if (!parsed) {
          showToast("error", t("char.importFail"));
          return;
        }
        const card = await store.importCharacter(parsed.json, parsed.avatarBase64);
        if (card) {
          setSelectedId(card.id);
          showToast("success", t("char.imported", { name: card.name }));
        } else {
          showToast("error", t("char.importFail"));
        }
      } else {
        const json = await readFile(path);
        const card = await store.importCharacter(json, null);
        if (card) {
          setSelectedId(card.id);
          showToast("success", t("char.imported", { name: card.name }));
        } else {
          showToast("error", t("char.importFail"));
        }
      }
    } catch (e) {
      showToast("error", `${t("char.importFail")} ${String(e)}`);
    }
  };

  const exportCard = async (c: CharacterCard, asPng: boolean) => {
    try {
      const appDir = await getAppDir();
      // 只替换文件名非法字符，保留中文名
      const safe = c.name.replace(/[\\/:*?"<>|\s]/g, "_") || "card";
      if (asPng) {
        const b64 = await store.exportCharacterPng(c.id);
        if (!b64) {
          showToast("error", t("char.exportNeedAvatar"));
          return;
        }
        await writeFileBytes(`${appDir}/exports/${safe}.png`, b64);
        showToast("success", t("char.exported", { path: `${appDir}\\exports\\${safe}.png` }));
      } else {
        const json = await store.exportCharacterJson(c.id);
        if (!json) return;
        await writeFile(`${appDir}/exports/${safe}.json`, json);
        showToast("success", t("char.exported", { path: `${appDir}\\exports\\${safe}.json` }));
      }
    } catch (e) {
      showToast("error", `${t("char.importFail")} ${String(e)}`);
    }
  };

  const removeCard = async (c: CharacterCard) => {
    if (!(await askConfirm(`确定删除角色卡「${c.name}」？此操作不可撤销。`))) return;
    try {
      await store.removeCharacter(c.id);
      setSelectedId(null);
      showToast("success", `已删除角色卡「${c.name}」`);
    } catch (e) {
      setError(`删除角色卡失败：${String(e)}`);
    }
  };

  let listBody;
  if (error) {
    listBody = (
      <ErrorState
        message={error}
        onRetry={() => {
          setError(null);
          void store.load();
        }}
      />
    );
  } else if (store.loaded === false && characters.length === 0) {
    listBody = <LoadingState message="正在加载角色卡…" />;
  } else if (filtered.length === 0) {
    listBody = (
      <EmptyState
        icon={<Users className="h-6 w-6" />}
        title={characters.length === 0 ? t("char.empty") : "没有匹配的角色卡"}
        description={characters.length === 0 ? t("char.importHint") : "换个关键词试试"}
      />
    );
  } else {
    listBody = filtered.map((c) => (
      <ListRow
        key={c.id}
        active={selectedId === c.id}
        onClick={() => setSelectedId(c.id)}
        leading={<Avatar card={c} size="sm" />}
        title={
          <span className="flex items-center gap-sp-1">
            {c.name}
            {c.favorite && <Star className="h-3 w-3 text-warning" />}
          </span>
        }
        meta={c.tags.join("、") || "—"}
        className="border border-line"
        actions={
          <>
            <IconButton
              size="sm"
              icon={<Pencil className="h-3.5 w-3.5" />}
              label={t("char.edit")}
              onClick={(e) => {
                e.stopPropagation();
                startEdit(c);
              }}
            />
            <IconButton
              size="sm"
              icon={<Star className={clsx("h-3.5 w-3.5", c.favorite && "text-warning")} />}
              label={t("persona.activate")}
              onClick={(e) => {
                e.stopPropagation();
                void store.toggleFavorite(c.id);
              }}
            />
            <IconButton
              size="sm"
              icon={<Download className="h-3.5 w-3.5" />}
              label={t("char.exportJson")}
              onClick={(e) => {
                e.stopPropagation();
                void exportCard(c, false);
              }}
            />
            <IconButton
              size="sm"
              icon={<Trash2 className="h-3.5 w-3.5" />}
              label={t("memory.delete")}
              className="hover:text-danger"
              onClick={(e) => {
                e.stopPropagation();
                void removeCard(c);
              }}
            />
          </>
        }
      />
    ));
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-sp-3 flex shrink-0 flex-wrap items-center gap-sp-2">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="搜索角色卡名称或标签"
          className="w-64 max-w-full"
        />
        <div className="flex-1" />
        <Button variant="ghost" icon={<Upload className="h-3.5 w-3.5" />} onClick={importCard}>
          {t("char.import")}
        </Button>
        <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={startNew}>
          {t("char.new")}
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-sp-3 md:flex-row">
        <aside
          className={clsx(
            "flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface md:w-72",
            selected && "hidden md:flex"
          )}
        >
          <div className="min-h-0 flex-1 overflow-y-auto">{listBody}</div>
        </aside>

        <section
          className={clsx(
            "min-h-0 flex-1 overflow-y-auto rounded-[var(--radius-lg)] border border-line bg-surface p-sp-4",
            !selected && "hidden md:block"
          )}
        >
          {selected ? (
            <div className="space-y-sp-4">
              <div className="flex items-center gap-sp-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="md:hidden"
                  icon={<Undo2 className="h-3.5 w-3.5" />}
                  onClick={() => setSelectedId(null)}
                >
                  返回列表
                </Button>
              </div>
              <div className="flex items-start gap-sp-4">
                <Avatar card={selected} size="lg" />
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-fs-18 font-semibold text-ink">{selected.name}</h3>
                  <div className="mt-sp-2 flex flex-wrap gap-sp-1">
                    {selected.favorite && <Badge tone="warning">收藏</Badge>}
                    {(selected.tags.length > 0 ? selected.tags : ["—"]).map((tag) => (
                      <Badge key={tag}>{tag}</Badge>
                    ))}
                  </div>
                  <p className="mt-sp-2 text-fs-11 text-ink-mute">
                    {selected.creator ? `作者：${selected.creator}` : "未填写作者"}
                    {selected.character_version ? ` · v${selected.character_version}` : ""}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-sp-2">
                <Button
                  icon={<Pencil className="h-3.5 w-3.5" />}
                  onClick={() => startEdit(selected)}
                >
                  {t("char.edit")}
                </Button>
                <Button
                  variant="ghost"
                  icon={<FileJson className="h-3.5 w-3.5" />}
                  onClick={() => void exportCard(selected, false)}
                >
                  {t("char.exportJson")}
                </Button>
                <Button
                  variant="ghost"
                  icon={<ImageIcon className="h-3.5 w-3.5" />}
                  onClick={() => void exportCard(selected, true)}
                >
                  导出 PNG
                </Button>
                <Button
                  variant="ghost"
                  icon={<Star className="h-3.5 w-3.5" />}
                  onClick={() => void store.toggleFavorite(selected.id)}
                >
                  {selected.favorite ? "取消收藏" : "收藏"}
                </Button>
                <Button
                  variant="danger"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => void removeCard(selected)}
                >
                  {t("memory.delete")}
                </Button>
              </div>

              <dl className="grid gap-sp-4 border-t border-line pt-sp-4 sm:grid-cols-2">
                <Section label={t("char.description")} value={selected.description} />
                <Section label={t("char.personality")} value={selected.personality} />
                <Section label={t("char.scenario")} value={selected.scenario} />
                <Section label={t("char.firstMes")} value={selected.first_mes} />
              </dl>
            </div>
          ) : (
            <PersonaManager />
          )}
        </section>
      </div>

      {editing && <CharacterEditor card={editing} isNew={isNew} onClose={() => setEditing(null)} />}
    </div>
  );
}
