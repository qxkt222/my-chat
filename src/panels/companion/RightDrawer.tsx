// panels/companion/RightDrawer.tsx — 舞台右抽屉：记忆 / 日记 / 心情记录 / 设置（声线、开关、主动问候、删除伙伴）。
//   · 记忆：memory/list（按 companion:<id> 过滤）、companion/remember、companion/recall、companion/extractMemory、
//     memory/save（编辑）、memory/delete；
//   · 日记：companion/listDiaries、diaryGenerate、deleteDiary；
//   · 心情记录：companion/listMoodLogs、deleteMoodLog；
//   · 设置：companion/update（资料 / 声线 / 开关）、companion/updateSettings（全局健康提示/自动记忆/自动日记）、
//     companion/listProactive|proactiveCreate|updateProactive|deleteProactive、companion/delete。
// 各表单的本地编辑态由父组件按 activeId 重新挂载（key）重置。
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { Switch } from "@/ui/primitives";
import { ErrorBanner } from "./ErrorBanner";
import type { CompanionT } from "./i18n";
import { engineLabelKey, proactiveKindLabelKey } from "./logic";
import {
  PROACTIVE_KINDS,
  type CompanionProactive,
  type CompanionSettings,
  type CompanionView,
  type DrawerTab,
  type ProactiveKind,
  type VoiceEngine,
} from "./types";
import type { CompanionController, ProfileDraft, VoiceDraft } from "./useCompanion";
import css from "./companion.module.css";

export interface RightDrawerProps {
  c: CompanionController;
  t: CompanionT;
}

const TABS: ReadonlyArray<{ id: DrawerTab; key: string }> = [
  { id: "memory", key: "panel.companion.drawer.tab.memory" },
  { id: "diary", key: "panel.companion.drawer.tab.diary" },
  { id: "mood", key: "panel.companion.drawer.tab.mood" },
  { id: "settings", key: "panel.companion.drawer.tab.settings" },
];

export function RightDrawer({ c, t }: RightDrawerProps): ReactNode {
  return (
    <aside
      className={css.drawer}
      data-testid="companion-drawer"
      aria-label={t("panel.companion.drawer.title")}
    >
      <header className={css.drawerHead}>
        <strong className={css.drawerTitle}>{t("panel.companion.drawer.title")}</strong>
        <button
          type="button"
          className={css.iconButton}
          data-testid="companion-drawer-close"
          aria-label={t("panel.companion.drawer.close")}
          onClick={c.closeDrawer}
        >
          ✕
        </button>
      </header>
      <div className={css.drawerTabs} role="tablist" aria-label={t("panel.companion.drawer.title")}>
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={c.drawerTab === tab.id}
            data-testid={`companion-tab-${tab.id}`}
            className={clsx(css.drawerTab, c.drawerTab === tab.id && css.drawerTabActive)}
            onClick={() => c.selectDrawerTab(tab.id)}
          >
            {t(tab.key)}
          </button>
        ))}
      </div>
      <div className={css.drawerBody} data-testid="companion-drawer-panel" data-tab={c.drawerTab}>
        {c.drawerTab === "memory" && <MemorySection c={c} t={t} />}
        {c.drawerTab === "diary" && <DiarySection c={c} t={t} />}
        {c.drawerTab === "mood" && <MoodSection c={c} t={t} />}
        {c.drawerTab === "settings" && <SettingsSection c={c} t={t} />}
      </div>
    </aside>
  );
}

// ── 记忆 ─────────────────────────────────────────────────────────────────────

function MemorySection({ c, t }: RightDrawerProps): ReactNode {
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const busy = c.memoryBusy !== null;
  const submitAdd = (): void => {
    const text = draft.trim();
    if (text === "" || busy) return;
    setDraft("");
    void c.addMemory(text);
  };
  return (
    <section className={css.section} data-testid="companion-memory-panel">
      <p className={css.hint}>{t("panel.companion.memory.desc", { id: c.activeId ?? "" })}</p>
      <form
        className={css.inlineForm}
        onSubmit={(event) => {
          event.preventDefault();
          submitAdd();
        }}
      >
        <input
          className={css.textInput}
          data-testid="companion-memory-input"
          value={draft}
          placeholder={t("panel.companion.memory.addPlaceholder")}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="submit"
          className={css.smallButton}
          data-testid="companion-memory-add"
          disabled={busy || draft.trim() === ""}
        >
          {t("panel.companion.memory.add")}
        </button>
      </form>
      <form
        className={css.inlineForm}
        onSubmit={(event) => {
          event.preventDefault();
          void c.recallMemories(c.memoryQuery);
        }}
      >
        <input
          className={css.textInput}
          data-testid="companion-memory-search"
          value={c.memoryQuery}
          placeholder={t("panel.companion.memory.searchPlaceholder")}
          onChange={(event) => c.setMemoryQuery(event.target.value)}
        />
        <button
          type="submit"
          className={css.smallButton}
          data-testid="companion-memory-recall"
          disabled={busy || c.memoryQuery.trim() === ""}
        >
          {t("panel.companion.memory.recall")}
        </button>
        {c.memoryHits !== null && (
          <button
            type="button"
            className={css.smallButton}
            data-testid="companion-memory-recall-clear"
            onClick={c.clearRecall}
          >
            {t("panel.companion.memory.clearSearch")}
          </button>
        )}
      </form>
      <div className={css.rowActions}>
        <button
          type="button"
          className={css.smallButton}
          data-testid="companion-memory-extract"
          disabled={busy}
          onClick={() => {
            void c.extractMemories();
          }}
        >
          {c.memoryBusy === "extract"
            ? t("panel.companion.memory.extracting")
            : t("panel.companion.memory.extract")}
        </button>
      </div>
      {c.memoryStatus === "error" && (
        <ErrorBanner
          error={c.memoryError}
          t={t}
          titleKey="panel.companion.error.title.memory"
          testId="companion-memory-error"
          onRetry={c.retryMemory}
        />
      )}
      {c.memoryHits !== null ? (
        <div data-testid="companion-memory-hits">
          <h4 className={css.sectionSub}>
            {t("panel.companion.memory.recallSection", { count: c.memoryHits.length })}
          </h4>
          {c.memoryHits.map((hit) => (
            <div
              key={hit.id}
              className={css.listItem}
              data-testid={`companion-memory-hit-${hit.id}`}
            >
              <p className={css.itemText}>{hit.content}</p>
              <span className={css.itemMeta}>
                {t("panel.companion.memory.similarity", { score: hit.similarity.toFixed(2) })}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div data-testid="companion-memory-list">
          <h4 className={css.sectionSub}>
            {t("panel.companion.memory.listSection", { count: c.memories.length })}
          </h4>
          {(c.memoryStatus === "idle" || c.memoryStatus === "loading") &&
            c.memories.length === 0 && (
              <p className={css.hint} data-testid="companion-memory-loading">
                {t("panel.companion.memory.loading")}
              </p>
            )}
          {c.memoryStatus === "ready" && c.memories.length === 0 && (
            <div className={css.emptyBox} data-testid="companion-memory-empty">
              <p className={css.hint}>{t("panel.companion.memory.empty")}</p>
              <p className={css.hint}>{t("panel.companion.memory.emptyHint")}</p>
            </div>
          )}
          {c.memories.map((memory) =>
            editingId === memory.id ? (
              <div
                key={memory.id}
                className={css.listItem}
                data-testid={`companion-memory-item-${memory.id}`}
              >
                <textarea
                  className={css.textArea}
                  data-testid={`companion-memory-edit-input-${memory.id}`}
                  rows={3}
                  value={editingText}
                  onChange={(event) => setEditingText(event.target.value)}
                />
                <div className={css.rowActions}>
                  <button
                    type="button"
                    className={css.smallButton}
                    data-testid={`companion-memory-save-${memory.id}`}
                    disabled={busy}
                    onClick={() => {
                      void c.saveMemoryEdit(memory, editingText);
                      setEditingId(null);
                    }}
                  >
                    {t("panel.companion.memory.save")}
                  </button>
                  <button
                    type="button"
                    className={css.smallButton}
                    data-testid={`companion-memory-cancel-${memory.id}`}
                    onClick={() => setEditingId(null)}
                  >
                    {t("panel.companion.memory.cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <div
                key={memory.id}
                className={css.listItem}
                data-testid={`companion-memory-item-${memory.id}`}
              >
                <p className={css.itemText}>{memory.content}</p>
                <div className={css.rowActions}>
                  <button
                    type="button"
                    className={css.smallButton}
                    data-testid={`companion-memory-edit-${memory.id}`}
                    disabled={busy}
                    onClick={() => {
                      setEditingId(memory.id);
                      setEditingText(memory.content);
                    }}
                  >
                    {t("panel.companion.memory.edit")}
                  </button>
                  <button
                    type="button"
                    className={css.smallButton}
                    data-testid={`companion-memory-delete-${memory.id}`}
                    disabled={busy}
                    onClick={() => {
                      void c.removeMemory(memory.id);
                    }}
                  >
                    {t("panel.companion.memory.delete")}
                  </button>
                </div>
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
}

// ── 日记 ─────────────────────────────────────────────────────────────────────

function DiarySection({ c, t }: RightDrawerProps): ReactNode {
  return (
    <section className={css.section} data-testid="companion-diary-panel">
      <div className={css.rowActions}>
        <button
          type="button"
          className={css.smallButton}
          data-testid="companion-diary-generate"
          disabled={c.diaryBusy}
          onClick={() => {
            void c.generateDiaryNow();
          }}
        >
          {c.diaryBusy
            ? t("panel.companion.diary.generating")
            : t("panel.companion.diary.generate")}
        </button>
      </div>
      {c.diaryStatus === "error" && (
        <ErrorBanner
          error={c.diaryError}
          t={t}
          titleKey="panel.companion.error.title.diary"
          testId="companion-diary-error"
          onRetry={c.retryDiary}
        />
      )}
      {(c.diaryStatus === "idle" || c.diaryStatus === "loading") && c.diaries.length === 0 && (
        <p className={css.hint} data-testid="companion-diary-loading">
          {t("panel.companion.drawer.loading")}
        </p>
      )}
      {c.diaryStatus === "ready" && c.diaries.length === 0 && (
        <div className={css.emptyBox} data-testid="companion-diary-empty">
          <p className={css.hint}>{t("panel.companion.diary.empty")}</p>
          <p className={css.hint}>{t("panel.companion.diary.emptyHint")}</p>
        </div>
      )}
      {c.diaries.map((diary) => (
        <article
          key={diary.id}
          className={css.listItem}
          data-testid={`companion-diary-item-${diary.id}`}
        >
          <header className={css.itemHead}>
            <strong className={css.itemTitle}>{diary.date}</strong>
            {diary.auto === true && (
              <span className={css.tag}>{t("panel.companion.diary.auto")}</span>
            )}
            <button
              type="button"
              className={css.smallButton}
              data-testid={`companion-diary-delete-${diary.id}`}
              disabled={c.diaryBusy}
              onClick={() => {
                void c.removeDiary(diary.id);
              }}
            >
              {t("panel.companion.diary.delete")}
            </button>
          </header>
          <p className={css.diaryText}>{diary.summaryMd}</p>
        </article>
      ))}
    </section>
  );
}

// ── 心情记录 ─────────────────────────────────────────────────────────────────

function MoodSection({ c, t }: RightDrawerProps): ReactNode {
  return (
    <section className={css.section} data-testid="companion-mood-panel">
      {c.moodListStatus === "error" && (
        <ErrorBanner
          error={c.moodListError}
          t={t}
          titleKey="panel.companion.error.title.mood"
          testId="companion-moodlist-error"
          onRetry={c.retryMoodList}
        />
      )}
      {(c.moodListStatus === "idle" || c.moodListStatus === "loading") && c.moods.length === 0 && (
        <p className={css.hint} data-testid="companion-moodlist-loading">
          {t("panel.companion.drawer.loading")}
        </p>
      )}
      {c.moodListStatus === "ready" && c.moods.length === 0 && (
        <div className={css.emptyBox} data-testid="companion-moodlist-empty">
          <p className={css.hint}>{t("panel.companion.moodLog.empty")}</p>
          <p className={css.hint}>{t("panel.companion.moodLog.emptyHint")}</p>
        </div>
      )}
      {c.moods.map((mood) => (
        <div
          key={mood.id}
          className={css.listItem}
          data-testid={`companion-moodlog-item-${mood.id}`}
        >
          <div className={css.itemHead}>
            <strong className={css.itemTitle}>{mood.date}</strong>
            <span className={css.tag}>{mood.label}</span>
            <span className={css.itemMeta}>
              {mood.score > 0 ? "+" : ""}
              {mood.score}
            </span>
            <button
              type="button"
              className={css.smallButton}
              data-testid={`companion-moodlog-delete-${mood.id}`}
              onClick={() => {
                void c.removeMoodLog(mood.id);
              }}
            >
              {t("panel.companion.moodLog.delete")}
            </button>
          </div>
          {mood.note !== undefined && mood.note !== "" && (
            <p className={css.itemText}>{mood.note}</p>
          )}
        </div>
      ))}
    </section>
  );
}

// ── 设置 ─────────────────────────────────────────────────────────────────────

function SettingsSection({ c, t }: RightDrawerProps): ReactNode {
  const companion = c.activeCompanion;
  if (companion === null) return null;
  return (
    <section className={css.section} data-testid="companion-settings-panel">
      <ProfileForm companion={companion} t={t} onSave={c.saveProfileSettings} />
      <VoiceForm companion={companion} t={t} onSave={c.saveVoiceSettings} />
      <ToggleGroup
        companion={companion}
        settings={c.settings}
        t={t}
        onCompanionFlag={(flag, next) => {
          void c.setCompanionFlag(flag, next);
        }}
        onSettingsFlag={(flag, next) => {
          void c.setSettingsFlag(flag, next);
        }}
      />
      <ProactiveForm t={t} busy={c.proactiveBusy} onCreate={c.addProactive} />
      <ProactiveList c={c} t={t} />
      <DangerZone companion={companion} t={t} onDelete={c.removeCompanion} />
    </section>
  );
}

function ProfileForm({
  companion,
  t,
  onSave,
}: {
  companion: CompanionView;
  t: CompanionT;
  onSave: (draft: ProfileDraft) => Promise<boolean>;
}): ReactNode {
  const [name, setName] = useState(companion.name);
  const [speechStyle, setSpeechStyle] = useState(companion.speechStyle ?? "");
  const [greetingStyle, setGreetingStyle] = useState(companion.greetingStyle ?? "");
  const [busy, setBusy] = useState(false);
  const submit = (): void => {
    if (busy) return;
    setBusy(true);
    void onSave({ name, speechStyle, greetingStyle }).finally(() => setBusy(false));
  };
  return (
    <div className={css.subSection} data-testid="companion-profile-form">
      <h4 className={css.sectionSub}>{t("panel.companion.settings.profileTitle")}</h4>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t("panel.companion.settings.name")}</span>
        <input
          className={css.textInput}
          data-testid="companion-setting-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t("panel.companion.settings.speech")}</span>
        <input
          className={css.textInput}
          data-testid="companion-setting-speech"
          value={speechStyle}
          onChange={(event) => setSpeechStyle(event.target.value)}
        />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t("panel.companion.settings.catchphrase")}</span>
        <input
          className={css.textInput}
          data-testid="companion-setting-greeting"
          value={greetingStyle}
          onChange={(event) => setGreetingStyle(event.target.value)}
        />
      </label>
      <div className={css.rowActions}>
        <button
          type="button"
          className={css.smallButton}
          data-testid="companion-setting-profile-save"
          disabled={busy}
          onClick={submit}
        >
          {busy ? t("panel.companion.saving") : t("panel.companion.settings.profileSave")}
        </button>
      </div>
    </div>
  );
}

function VoiceForm({
  companion,
  t,
  onSave,
}: {
  companion: CompanionView;
  t: CompanionT;
  onSave: (draft: VoiceDraft) => Promise<boolean>;
}): ReactNode {
  const [engine, setEngine] = useState<VoiceEngine>(companion.voice.engine);
  const [voiceId, setVoiceId] = useState(companion.voice.voiceId ?? "");
  const [rate, setRate] = useState(String(companion.voice.rate));
  const [volume, setVolume] = useState(String(companion.voice.volume));
  const [busy, setBusy] = useState(false);
  const submit = (): void => {
    if (busy) return;
    const rateNum = Number(rate);
    const volumeNum = Number(volume);
    setBusy(true);
    void onSave({
      engine,
      voiceId,
      rate: Number.isFinite(rateNum) && rate.trim() !== "" ? rateNum : 0,
      volume: Number.isFinite(volumeNum) && volume.trim() !== "" ? volumeNum : 100,
    }).finally(() => setBusy(false));
  };
  return (
    <div className={css.subSection} data-testid="companion-voice-form">
      <h4 className={css.sectionSub}>{t("panel.companion.settings.voiceTitle")}</h4>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t("panel.companion.settings.engine")}</span>
        <select
          className={css.select}
          data-testid="companion-setting-engine"
          value={engine}
          onChange={(event) => setEngine(event.target.value as VoiceEngine)}
        >
          {(["sapi", "sherpa", "none"] as const).map((value) => (
            <option key={value} value={value}>
              {t(engineLabelKey(value))}
            </option>
          ))}
        </select>
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t("panel.companion.settings.voiceId")}</span>
        <input
          className={css.textInput}
          data-testid="companion-setting-voiceid"
          value={voiceId}
          placeholder={t("panel.companion.settings.voiceIdPlaceholder")}
          onChange={(event) => setVoiceId(event.target.value)}
        />
      </label>
      <div className={css.fieldRow}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t("panel.companion.settings.rate")}</span>
          <input
            className={css.textInput}
            data-testid="companion-setting-rate"
            type="number"
            min={-10}
            max={10}
            value={rate}
            onChange={(event) => setRate(event.target.value)}
          />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t("panel.companion.settings.volume")}</span>
          <input
            className={css.textInput}
            data-testid="companion-setting-volume"
            type="number"
            min={0}
            max={100}
            value={volume}
            onChange={(event) => setVolume(event.target.value)}
          />
        </label>
      </div>
      <div className={css.rowActions}>
        <button
          type="button"
          className={css.smallButton}
          data-testid="companion-setting-voice-save"
          disabled={busy}
          onClick={submit}
        >
          {busy ? t("panel.companion.saving") : t("panel.companion.settings.voiceSave")}
        </button>
      </div>
    </div>
  );
}

function ToggleRow({
  testId,
  label,
  checked,
  onChange,
}: {
  testId: string;
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}): ReactNode {
  return (
    <div className={css.toggleRow} data-testid={testId}>
      <span className={css.fieldLabel}>{label}</span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

function ToggleGroup({
  companion,
  settings,
  t,
  onCompanionFlag,
  onSettingsFlag,
}: {
  companion: CompanionView;
  settings: CompanionSettings;
  t: CompanionT;
  onCompanionFlag: (
    flag: "proactive" | "memoryAutoExtract" | "diaryEnabled",
    next: boolean
  ) => void;
  onSettingsFlag: (
    flag: "healthHintsEnabled" | "diaryAutoEnabled" | "memoryAutoEnabled",
    next: boolean
  ) => void;
}): ReactNode {
  return (
    <div className={css.subSection} data-testid="companion-toggles">
      <h4 className={css.sectionSub}>{t("panel.companion.settings.togglesTitle")}</h4>
      <ToggleRow
        testId="companion-setting-proactive"
        label={t("panel.companion.settings.proactive")}
        checked={companion.proactive}
        onChange={(next) => onCompanionFlag("proactive", next)}
      />
      <ToggleRow
        testId="companion-setting-memory-extract"
        label={t("panel.companion.settings.memoryExtract")}
        checked={companion.memoryAutoExtract}
        onChange={(next) => onCompanionFlag("memoryAutoExtract", next)}
      />
      <ToggleRow
        testId="companion-setting-diary"
        label={t("panel.companion.settings.diary")}
        checked={companion.diaryEnabled}
        onChange={(next) => onCompanionFlag("diaryEnabled", next)}
      />
      <ToggleRow
        testId="companion-setting-health"
        label={t("panel.companion.settings.healthHints")}
        checked={settings.healthHintsEnabled}
        onChange={(next) => onSettingsFlag("healthHintsEnabled", next)}
      />
      <ToggleRow
        testId="companion-setting-memory-auto"
        label={t("panel.companion.settings.memoryAuto")}
        checked={settings.memoryAutoEnabled}
        onChange={(next) => onSettingsFlag("memoryAutoEnabled", next)}
      />
      <ToggleRow
        testId="companion-setting-diary-auto"
        label={t("panel.companion.settings.diaryAuto")}
        checked={settings.diaryAutoEnabled}
        onChange={(next) => onSettingsFlag("diaryAutoEnabled", next)}
      />
    </div>
  );
}

function ProactiveForm({
  t,
  busy,
  onCreate,
}: {
  t: CompanionT;
  busy: boolean;
  onCreate: (draft: { kind: ProactiveKind; text: string; time: string }) => Promise<boolean>;
}): ReactNode {
  const [kind, setKind] = useState<ProactiveKind>("morning");
  const [text, setText] = useState("");
  const [time, setTime] = useState("");
  const submit = (): void => {
    if (busy) return;
    void onCreate({ kind, text, time }).then((ok) => {
      if (ok) {
        setText("");
        setTime("");
      }
    });
  };
  return (
    <div className={css.subSection} data-testid="companion-proactive-form">
      <h4 className={css.sectionSub}>{t("panel.companion.settings.proactiveTitle")}</h4>
      <p className={css.hint}>{t("panel.companion.settings.proactiveDesc")}</p>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t("panel.companion.settings.proactiveKind")}</span>
        <select
          className={css.select}
          data-testid="companion-proactive-kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as ProactiveKind)}
        >
          {PROACTIVE_KINDS.map((value) => (
            <option key={value} value={value}>
              {t(proactiveKindLabelKey(value))}
            </option>
          ))}
        </select>
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t("panel.companion.settings.proactiveText")}</span>
        <input
          className={css.textInput}
          data-testid="companion-proactive-text"
          value={text}
          placeholder={t("panel.companion.settings.proactiveTextPlaceholder")}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t("panel.companion.settings.proactiveTime")}</span>
        <input
          className={css.textInput}
          data-testid="companion-proactive-time"
          value={time}
          placeholder="08:00"
          onChange={(event) => setTime(event.target.value)}
        />
      </label>
      <div className={css.rowActions}>
        <button
          type="button"
          className={css.smallButton}
          data-testid="companion-proactive-create"
          disabled={busy}
          onClick={submit}
        >
          {t("panel.companion.settings.proactiveCreate")}
        </button>
      </div>
    </div>
  );
}

function ProactiveList({ c, t }: RightDrawerProps): ReactNode {
  return (
    <div className={css.subSection} data-testid="companion-proactive-list">
      {c.proactiveStatus === "error" && (
        <ErrorBanner
          error={c.proactiveError}
          t={t}
          titleKey="panel.companion.error.title.proactive"
          testId="companion-proactive-error"
          onRetry={c.retryProactive}
        />
      )}
      {(c.proactiveStatus === "idle" || c.proactiveStatus === "loading") &&
        c.proactive.length === 0 && (
          <p className={css.hint} data-testid="companion-proactive-loading">
            {t("panel.companion.drawer.loading")}
          </p>
        )}
      {c.proactiveStatus === "ready" && c.proactive.length === 0 && (
        <p className={css.hint} data-testid="companion-proactive-empty">
          {t("panel.companion.settings.proactiveEmpty")}
        </p>
      )}
      {c.proactive.map((item: CompanionProactive) => (
        <div
          key={item.id}
          className={css.listItem}
          data-testid={`companion-proactive-item-${item.id}`}
          data-enabled={item.enabled}
        >
          <p className={css.itemText}>
            <span className={css.tag}>{t(proactiveKindLabelKey(item.kind))}</span> {item.text}
          </p>
          <span className={css.itemMeta}>
            {t("panel.companion.settings.proactiveDelivery", { count: item.deliveryCount ?? 0 })}
          </span>
          <div className={css.rowActions}>
            <button
              type="button"
              className={css.smallButton}
              data-testid={`companion-proactive-toggle-${item.id}`}
              disabled={c.proactiveBusy}
              onClick={() => {
                void c.toggleProactive(item);
              }}
            >
              {item.enabled
                ? t("panel.companion.settings.proactiveDisable")
                : t("panel.companion.settings.proactiveEnable")}
            </button>
            <button
              type="button"
              className={css.smallButton}
              data-testid={`companion-proactive-delete-${item.id}`}
              disabled={c.proactiveBusy}
              onClick={() => {
                void c.removeProactive(item.id);
              }}
            >
              {t("panel.companion.settings.proactiveDelete")}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function DangerZone({
  companion,
  t,
  onDelete,
}: {
  companion: CompanionView;
  t: CompanionT;
  onDelete: (id: string) => Promise<void>;
}): ReactNode {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className={css.dangerZone} data-testid="companion-danger-zone">
      <h4 className={css.sectionSub}>{t("panel.companion.settings.dangerTitle")}</h4>
      <p className={css.hint}>{t("panel.companion.settings.dangerDesc")}</p>
      {confirming ? (
        <div className={css.rowActions}>
          <button
            type="button"
            className={css.dangerButton}
            data-testid="companion-delete-confirm"
            onClick={() => {
              void onDelete(companion.id);
            }}
          >
            {t("panel.companion.settings.deleteConfirm")}
          </button>
          <button
            type="button"
            className={css.smallButton}
            data-testid="companion-delete-cancel"
            onClick={() => setConfirming(false)}
          >
            {t("panel.companion.settings.deleteCancel")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={css.dangerButton}
          data-testid="companion-delete"
          onClick={() => setConfirming(true)}
        >
          {t("panel.companion.settings.deleteCompanion")}
        </button>
      )}
    </div>
  );
}
