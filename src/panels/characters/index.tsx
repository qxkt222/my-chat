// panels/characters/index.tsx — 角色卡面板（PanelModule.default；0.6.0 W7-B 真实实现，替换 W3-C 占位）。
//
// 数据：角色卡经内核 `characters` ns（list/save/remove/setFavorite/reorder）；头像字节与导出文件经
// host.fs（`<filesRoot>/characters/avatars/<id>.png`、`<filesRoot>/exports/…`）；PNG 卡解析与 V2 JSON
// 导出用 `@/lib/character-card`；「我的角色」Persona 经 `chat` ns 的 tavern.*Persona。
// 三态：loading（LoadingState）/ error（ErrorState + 重试 + kernel:ready 自动重拉）/ ready。
// 四 tab 页签？两页签：角色卡 | 我的角色（?tab=personas 可深链）。

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Download,
  Image as ImageIcon,
  Pencil,
  Plus,
  Star,
  Trash2,
  Upload,
  UserRound,
} from "lucide-react";
import type { CharacterCard, Persona } from "@/types";
import {
  base64FromBytes,
  buildExportPng,
  parseCharacterJson,
  parseCharacterPng,
  toExportJson,
} from "@/lib/character-card";
import { Button, SearchField, SegmentedTabs, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import { uiServices } from "@/shell/ui-services";
import type { PanelProps } from "../types";
import { CharacterAvatar, __clearAvatarCacheForTests } from "./CharacterAvatar";
import { CharacterEditor, type EditorSavePayload } from "./CharacterEditor";
import { PersonaSection, newPersona } from "./PersonaSection";
import {
  MAX_AVATAR_BYTES,
  coerceCharacterCard,
  createCharactersClient,
  decodeBase64,
  emptyCharacterCard,
  safeExportName,
} from "./data";
import { makeCharactersT, type CharactersTranslate } from "./i18n";
import css from "./CharactersPanel.module.css";

export { __clearAvatarCacheForTests };

type LoadState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready" };

type TabId = "cards" | "personas";

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function nowIso(): string {
  return new Date().toISOString();
}

function textBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export default function CharactersPanel(props: PanelProps): ReactNode {
  const { params, host, kernel, i18n, events } = props;
  const t = useMemo<CharactersTranslate>(() => makeCharactersT(i18n), [i18n]);
  const [client] = useState(() => createCharactersClient({ kernel, host: { fs: host.fs } }));

  const [tab, setTab] = useState<TabId>(() =>
    params.get("tab") === "personas" ? "personas" : "cards"
  );
  const [status, setStatus] = useState<LoadState>({ kind: "loading" });
  const [cards, setCards] = useState<CharacterCard[]>([]);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ card: CharacterCard; isNew: boolean } | null>(null);
  const [importing, setImporting] = useState(false);

  const [personas, setPersonas] = useState<Persona[]>([]);
  const [activePersonaId, setActivePersonaId] = useState("");
  const [personasLoading, setPersonasLoading] = useState(true);
  const [personasError, setPersonasError] = useState<string | null>(null);

  // 注意：不在此函数开头同步 setState（react-hooks/set-state-in-effect）；「加载中」由调用方在
  // 事件处理器里显式置位，effect 首跑时初始态本来就是 loading。
  const reloadCards = useCallback(async (): Promise<void> => {
    try {
      const list = await client.list();
      setCards(list);
      setStatus({ kind: "ready" });
    } catch (err) {
      setStatus({ kind: "error", message: errorMessage(err) });
    }
  }, [client]);

  const reloadPersonas = useCallback(async (): Promise<void> => {
    try {
      const [list, active] = await Promise.all([
        client.listPersonas(),
        client.getActivePersonaId(),
      ]);
      setPersonas(list);
      setActivePersonaId(active);
      setPersonasError(null);
    } catch (err) {
      setPersonasError(errorMessage(err));
    } finally {
      setPersonasLoading(false);
    }
  }, [client]);

  const retryAll = useCallback((): void => {
    setStatus({ kind: "loading" });
    void reloadCards();
    setPersonasLoading(true);
    void reloadPersonas();
  }, [reloadCards, reloadPersonas]);

  const retryPersonas = useCallback((): void => {
    setPersonasLoading(true);
    void reloadPersonas();
  }, [reloadPersonas]);

  // 首跑：直接发起请求并在回调里落状态（react-hooks/set-state-in-effect 认可的回调路径）。
  useEffect(() => {
    let alive = true;
    void client.list().then(
      (list) => {
        if (!alive) return;
        setCards(list);
        setStatus({ kind: "ready" });
      },
      (err: unknown) => {
        if (alive) setStatus({ kind: "error", message: errorMessage(err) });
      }
    );
    return () => {
      alive = false;
    };
  }, [client]);

  useEffect(() => {
    let alive = true;
    void Promise.all([client.listPersonas(), client.getActivePersonaId()]).then(
      ([list, active]) => {
        if (!alive) return;
        setPersonas(list);
        setActivePersonaId(active);
        setPersonasError(null);
        setPersonasLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        setPersonasError(errorMessage(err));
        setPersonasLoading(false);
      }
    );
    return () => {
      alive = false;
    };
  }, [client]);

  // 内核重连（generation 换代）→ 自动重拉；错误态即可恢复。
  useEffect(() => {
    return events.on("kernel:ready", () => {
      void reloadCards();
      void reloadPersonas();
    });
  }, [events, reloadCards, reloadPersonas]);

  const selected = useMemo(
    () => (selectedId === null ? null : (cards.find((c) => c.id === selectedId) ?? null)),
    [cards, selectedId]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q === "") return cards;
    return cards.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.tags.some((tag) => tag.toLowerCase().includes(q)) ||
        c.description.toLowerCase().includes(q)
    );
  }, [cards, search]);

  const toast = useCallback((kind: "success" | "error" | "info", message: string): void => {
    uiServices.toast(kind, message);
  }, []);

  // ── 卡片动作 ────────────────────────────────────────────

  const replaceCard = useCallback((saved: CharacterCard): void => {
    setCards((prev) => {
      const exists = prev.some((c) => c.id === saved.id);
      return exists ? prev.map((c) => (c.id === saved.id ? saved : c)) : [...prev, saved];
    });
  }, []);

  const handleToggleFavorite = useCallback(
    (card: CharacterCard): void => {
      const next = !(card.favorite === true);
      void (async () => {
        try {
          await client.setFavorite(card.id, next);
          setCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, favorite: next } : c)));
        } catch (err) {
          toast("error", t("characters.panel.favoriteFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [client, t, toast]
  );

  const handleDelete = useCallback(
    (card: CharacterCard): void => {
      const name = card.name === "" ? card.id : card.name;
      void (async () => {
        const ok = await uiServices.confirm({
          title: t("characters.panel.deleteConfirmTitle"),
          message: t("characters.panel.deleteConfirm", { name }),
          confirmLabel: t("characters.panel.delete"),
          cancelLabel: t("characters.panel.cancel"),
          danger: true,
        });
        if (!ok) return;
        try {
          await client.remove(card.id);
          await client.removeAvatar(card.id);
          setCards((prev) => prev.filter((c) => c.id !== card.id));
          setSelectedId((cur) => (cur === card.id ? null : cur));
          toast("success", t("characters.panel.deleted", { name }));
        } catch (err) {
          toast("error", t("characters.panel.deleteFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [client, t, toast]
  );

  const handleMove = useCallback(
    (card: CharacterCard, dir: -1 | 1): void => {
      const index = cards.findIndex((c) => c.id === card.id);
      const target = index + dir;
      if (index < 0 || target < 0 || target >= cards.length) return;
      const next = [...cards];
      const a = next[index];
      const b = next[target];
      if (a === undefined || b === undefined) return;
      next[index] = b;
      next[target] = a;
      setCards(next);
      void client.reorder(next.map((c) => c.id)).catch((err: unknown) => {
        toast("error", t("characters.panel.saveFailed", { error: errorMessage(err) }));
        void reloadCards();
      });
    },
    [cards, client, t, toast, reloadCards]
  );

  const handleSave = useCallback(
    async (payload: EditorSavePayload): Promise<void> => {
      const editingId = editing?.card.id ?? payload.card.id;
      let next: CharacterCard = { ...payload.card, id: editingId };
      if (payload.clearAvatar) {
        await client.removeAvatar(editingId);
        next = { ...next, avatarPath: "" };
      }
      if (payload.avatarBytes !== null) {
        const path = await client.writeAvatar(editingId, payload.avatarBytes);
        next = { ...next, avatarPath: path };
      }
      const saved = await client.save(next);
      replaceCard(saved);
      setEditing(null);
      setSelectedId(saved.id);
      toast("success", t("characters.panel.saved"));
    },
    [client, editing, replaceCard, t, toast]
  );

  const handleConvertToPersona = useCallback(
    async (name: string, description: string): Promise<void> => {
      const created = await client.putPersona(newPersona(name, description));
      setPersonas((prev) => [...prev, created]);
      toast("success", t("char.convertPersonaDone"));
    },
    [client, t, toast]
  );

  const pickImage = useCallback(async (): Promise<Uint8Array | null> => {
    const path = await host.dialog.openFile({
      filters: [
        { name: t("characters.panel.avatarUpload"), extensions: ["png", "jpg", "jpeg", "webp"] },
      ],
    });
    if (path === "") return null;
    const bytes = await host.fs.readBytes(path);
    if (bytes.length > MAX_AVATAR_BYTES) throw new Error(t("characters.panel.avatarTooLarge"));
    return bytes;
  }, [host, t]);

  const handleImport = useCallback((): void => {
    void (async () => {
      try {
        const path = await host.dialog.openFile({
          filters: [{ name: t("char.import"), extensions: ["json", "png"] }],
        });
        if (path === "") return;
        setImporting(true);
        const ext = path.split(".").pop()?.toLowerCase() ?? "";
        let json: string;
        let avatarBytes: Uint8Array | null = null;
        if (ext === "png") {
          const bytes = await host.fs.readBytes(path);
          const parsed = parseCharacterPng(base64FromBytes(bytes));
          if (parsed === null) throw new Error(t("char.importFail"));
          json = parsed.json;
          avatarBytes = parsed.avatarBase64 === null ? null : decodeBase64(parsed.avatarBase64);
        } else {
          json = await host.fs.readText(path);
        }
        const data = parseCharacterJson(json);
        if (data === null) throw new Error(t("char.importFail"));
        const now = nowIso();
        let draft = coerceCharacterCard({
          ...data,
          id: crypto.randomUUID(),
          created_at: now,
          updated_at: now,
          avatarPath: "",
        });
        if (draft === null) throw new Error(t("char.importFail"));
        if (avatarBytes !== null) {
          const avatarPath = await client.writeAvatar(draft.id, avatarBytes);
          draft = { ...draft, avatarPath };
        }
        const saved = await client.save(draft);
        replaceCard(saved);
        setSelectedId(saved.id);
        setTab("cards");
        toast("success", t("characters.panel.imported", { name: saved.name }));
      } catch (err) {
        toast("error", t("characters.panel.importFailed", { error: errorMessage(err) }));
      } finally {
        setImporting(false);
      }
    })();
  }, [host, client, t, toast, replaceCard]);

  const handleExport = useCallback(
    (card: CharacterCard, asPng: boolean): void => {
      void (async () => {
        try {
          const json = toExportJson(card);
          const safe = safeExportName(card.name);
          if (asPng) {
            if (card.avatarPath === "") {
              toast("error", t("char.exportNeedAvatar"));
              return;
            }
            const avatarBytes = await host.fs.readBytes(card.avatarPath);
            const pngBase64 = buildExportPng(base64FromBytes(avatarBytes), json);
            const path = await client.writeExport(`${safe}.png`, decodeBase64(pngBase64));
            toast("success", t("characters.panel.exported", { path }));
          } else {
            const path = await client.writeExport(`${safe}.json`, textBytes(json));
            toast("success", t("characters.panel.exported", { path }));
          }
        } catch (err) {
          toast("error", t("characters.panel.exportFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [host, client, t, toast]
  );

  // ── Persona 动作 ────────────────────────────────────────

  const handlePersonaSave = useCallback(
    async (input: { id: string | null; name: string; description: string }): Promise<void> => {
      const existing = input.id === null ? undefined : personas.find((p) => p.id === input.id);
      const record: Persona =
        existing === undefined
          ? newPersona(input.name, input.description)
          : { ...existing, name: input.name, description: input.description };
      const saved = await client.putPersona(record);
      setPersonas((prev) => {
        const exists = prev.some((p) => p.id === saved.id);
        return exists ? prev.map((p) => (p.id === saved.id ? saved : p)) : [...prev, saved];
      });
      toast("success", t("characters.panel.personaSaved"));
    },
    [client, personas, t, toast]
  );

  const handlePersonaDelete = useCallback(
    (persona: Persona): void => {
      void (async () => {
        const ok = await uiServices.confirm({
          title: t("characters.panel.personaDelete"),
          message: t("characters.panel.personaDeleteConfirm", { name: persona.name }),
          confirmLabel: t("characters.panel.delete"),
          cancelLabel: t("characters.panel.cancel"),
          danger: true,
        });
        if (!ok) return;
        try {
          await client.deletePersona(persona.id);
          setPersonas((prev) => prev.filter((p) => p.id !== persona.id));
          if (activePersonaId === persona.id) setActivePersonaId("");
          toast("success", t("characters.panel.personaDeleted", { name: persona.name }));
        } catch (err) {
          toast("error", t("characters.panel.deleteFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [client, activePersonaId, t, toast]
  );

  const handlePersonaSetActive = useCallback(
    (persona: Persona): void => {
      void (async () => {
        try {
          await client.setActivePersonaId(persona.id);
          setActivePersonaId(persona.id);
        } catch (err) {
          toast("error", t("characters.panel.saveFailed", { error: errorMessage(err) }));
        }
      })();
    },
    [client, t, toast]
  );

  // ── 渲染 ────────────────────────────────────────────────

  const tabs = [
    {
      value: "cards" as const,
      label: t("characters.panel.tabCards"),
      id: "characters-tab-cards",
      panelId: "characters-panel-cards",
    },
    {
      value: "personas" as const,
      label: t("characters.panel.tabPersonas"),
      id: "characters-tab-personas",
      panelId: "characters-panel-personas",
    },
  ] as const;

  const renderCards = (): ReactNode => {
    if (status.kind === "loading") {
      return <LoadingState label={t("characters.panel.loading")} testId="characters-loading" />;
    }
    if (status.kind === "error") {
      return (
        <ErrorState
          title={t("characters.panel.kernelUnavailable")}
          message={t("characters.panel.loadFailed", { error: status.message })}
          testId="characters-error"
          actions={
            <Button variant="outline" size="sm" data-testid="characters-retry" onClick={retryAll}>
              {t("characters.panel.retry")}
            </Button>
          }
        />
      );
    }
    if (cards.length === 0) {
      return (
        <EmptyState
          title={t("char.empty")}
          description={t("char.importHint")}
          icon={<UserRound size={24} aria-hidden="true" />}
          testId="characters-empty"
          action={
            <div className={css.emptyActions}>
              <Button
                variant="primary"
                size="sm"
                data-testid="characters-empty-new"
                onClick={() => setEditing({ card: emptyCharacterCard(), isNew: true })}
              >
                {t("char.new")}
              </Button>
              <Button variant="outline" size="sm" onClick={handleImport} disabled={importing}>
                {t("char.import")}
              </Button>
            </div>
          }
        />
      );
    }
    return (
      <div className={css.body}>
        <aside className={css.aside} data-testid="characters-list" aria-label={t("char.title")}>
          {filtered.length === 0 ? (
            <EmptyState
              title={t("characters.panel.noMatch")}
              description={t("characters.panel.noMatchDesc")}
              testId="characters-no-match"
            />
          ) : (
            <ul className={css.cardList}>
              {filtered.map((c) => {
                const active = selectedId === c.id;
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      className={css.cardRow}
                      data-active={active ? "true" : "false"}
                      data-testid={`character-row-${c.id}`}
                      onClick={() => setSelectedId(c.id)}
                    >
                      <CharacterAvatar card={c} client={client} size="sm" />
                      <span className={css.cardRowText}>
                        <span className={css.cardRowName}>
                          {c.name === "" ? t("characters.panel.untitledCard") : c.name}
                          {c.favorite === true && (
                            <Star
                              size={12}
                              aria-label={t("characters.panel.favoriteBadge")}
                              className={css.starIcon}
                            />
                          )}
                        </span>
                        <span className={css.cardRowMeta}>{c.tags.join(" · ") || "—"}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
        <section className={css.detail} data-testid="character-detail">
          {selected === null ? (
            <EmptyState
              title={t("char.title")}
              description={t("char.importHint")}
              testId="characters-none-selected"
            />
          ) : (
            <CharacterDetail
              card={selected}
              index={cards.findIndex((c) => c.id === selected.id)}
              total={cards.length}
              client={client}
              t={t}
              onEdit={() => setEditing({ card: selected, isNew: false })}
              onExportJson={() => handleExport(selected, false)}
              onExportPng={() => handleExport(selected, true)}
              onToggleFavorite={() => handleToggleFavorite(selected)}
              onDelete={() => handleDelete(selected)}
              onMoveUp={() => handleMove(selected, -1)}
              onMoveDown={() => handleMove(selected, 1)}
            />
          )}
        </section>
      </div>
    );
  };

  return (
    <section className={css.root} data-testid="panel-characters" data-panel-id="characters">
      <header className={css.header}>
        <div className={css.headerText}>
          <h1 className={css.title}>{t("char.title")}</h1>
          <p className={css.subtitle}>{t("characters.panel.count", { n: cards.length })}</p>
        </div>
        <div className={css.headerActions}>
          <Button
            variant="outline"
            size="sm"
            data-testid="characters-import"
            disabled={importing}
            icon={<Upload size={14} aria-hidden="true" />}
            onClick={handleImport}
          >
            {t("char.import")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="characters-new"
            icon={<Plus size={14} aria-hidden="true" />}
            onClick={() => setEditing({ card: emptyCharacterCard(), isNew: true })}
          >
            {t("char.new")}
          </Button>
        </div>
      </header>

      <div className={css.tabRow}>
        <SegmentedTabs
          items={tabs}
          value={tab}
          onChange={setTab}
          label={t("characters.panel.tabsLabel")}
          size="sm"
        />
        {tab === "cards" && cards.length > 0 && (
          <SearchField
            className={css.search}
            placeholder={t("characters.panel.searchPlaceholder")}
            value={search}
            onChange={setSearch}
            onClear={() => {
              setSearch("");
            }}
            clearLabel={t("characters.panel.cancel")}
            aria-label={t("characters.panel.searchPlaceholder")}
          />
        )}
      </div>

      {tab === "cards" ? (
        renderCards()
      ) : (
        <PersonaSection
          personas={personas}
          activePersonaId={activePersonaId}
          loading={personasLoading}
          error={personasError}
          t={t}
          onRetry={retryPersonas}
          onSave={handlePersonaSave}
          onDelete={handlePersonaDelete}
          onSetActive={handlePersonaSetActive}
        />
      )}

      {editing !== null && (
        <CharacterEditor
          key={editing.card.id}
          card={editing.card}
          isNew={editing.isNew}
          client={client}
          t={t}
          pickImage={pickImage}
          onCancel={() => setEditing(null)}
          onSave={handleSave}
          onConvertToPersona={handleConvertToPersona}
        />
      )}
    </section>
  );
}

interface CharacterDetailProps {
  card: CharacterCard;
  index: number;
  total: number;
  client: Parameters<typeof CharacterAvatar>[0]["client"];
  t: CharactersTranslate;
  onEdit(): void;
  onExportJson(): void;
  onExportPng(): void;
  onToggleFavorite(): void;
  onDelete(): void;
  onMoveUp(): void;
  onMoveDown(): void;
}

function DetailField({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <div className={css.detailField}>
      <dt className={css.detailLabel}>{label}</dt>
      <dd className={css.detailValue}>{value === "" ? "—" : value}</dd>
    </div>
  );
}

function CharacterDetail(props: CharacterDetailProps): ReactNode {
  const {
    card,
    index,
    total,
    client,
    t,
    onEdit,
    onExportJson,
    onExportPng,
    onToggleFavorite,
    onDelete,
    onMoveUp,
    onMoveDown,
  } = props;
  const favorite = card.favorite === true;
  const embeddedCount = card.character_book?.entries.length ?? 0;
  const boundCount = card.lorebookIds?.length ?? 0;
  const specLabel =
    card.specVersion === "3"
      ? t("characters.panel.specV3")
      : card.specVersion === "2"
        ? t("characters.panel.specV2")
        : t("characters.panel.specV1");
  return (
    <div
      className={css.detailInner}
      data-testid="character-detail-inner"
      data-character-id={card.id}
    >
      <div className={css.detailHead}>
        <CharacterAvatar card={card} client={client} size="lg" />
        <div className={css.detailHeadText}>
          <h2 className={css.detailName} data-testid="character-detail-name">
            {card.name === "" ? t("characters.panel.untitledCard") : card.name}
          </h2>
          <div className={css.tagRow}>
            <Tag tone="quiet">{specLabel}</Tag>
            {favorite && <Tag tone="warning">{t("characters.panel.favoriteBadge")}</Tag>}
            {card.tags.map((tag) => (
              <Tag key={tag} tone="outline">
                {tag}
              </Tag>
            ))}
          </div>
          <p className={css.detailMeta}>
            {card.creator !== ""
              ? t("characters.panel.creator", { name: card.creator })
              : t("characters.panel.creatorUnknown")}
            {card.character_version !== ""
              ? ` · ${t("characters.panel.version", { version: card.character_version })}`
              : ""}
            {embeddedCount > 0
              ? ` · ${t("characters.panel.embeddedLoreCount", { n: embeddedCount })}`
              : ""}
            {boundCount > 0 ? ` · ${t("characters.panel.boundLoreCount", { n: boundCount })}` : ""}
          </p>
        </div>
      </div>

      <div className={css.detailActions}>
        <Button
          variant="primary"
          size="sm"
          data-testid="character-edit"
          icon={<Pencil size={14} aria-hidden="true" />}
          onClick={onEdit}
        >
          {t("char.edit")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="character-export-json"
          icon={<Download size={14} aria-hidden="true" />}
          onClick={onExportJson}
        >
          {t("characters.panel.exportJson")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="character-export-png"
          icon={<ImageIcon size={14} aria-hidden="true" />}
          onClick={onExportPng}
        >
          {t("characters.panel.exportPng")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="character-favorite"
          icon={<Star size={14} aria-hidden="true" />}
          onClick={onToggleFavorite}
        >
          {favorite ? t("characters.panel.unfavorite") : t("characters.panel.favorite")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="character-move-up"
          disabled={index <= 0}
          onClick={onMoveUp}
        >
          {t("characters.panel.moveUp")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="character-move-down"
          disabled={index < 0 || index >= total - 1}
          onClick={onMoveDown}
        >
          {t("characters.panel.moveDown")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="character-delete"
          icon={<Trash2 size={14} aria-hidden="true" />}
          onClick={onDelete}
        >
          {t("characters.panel.delete")}
        </Button>
      </div>

      <dl className={css.detailGrid}>
        <DetailField label={t("char.description")} value={card.description} />
        <DetailField label={t("char.personality")} value={card.personality} />
        <DetailField label={t("char.scenario")} value={card.scenario} />
        <DetailField label={t("char.firstMes")} value={card.first_mes} />
      </dl>
    </div>
  );
}
