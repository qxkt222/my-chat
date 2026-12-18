import { useState } from "react";
import {
  Database,
  DownloadCloud,
  FolderOpen,
  Link2,
  RefreshCw,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { useT } from "@/lib/i18n";
import {
  createBackup,
  deleteBackup,
  isBackendUnavailable,
  listBackups,
  restoreBackup,
  webdavDownload,
  webdavList,
  webdavUpload,
  type WebdavRemoteItem,
} from "@/lib/tauri";
import { readStoredBackupDir, writeStoredBackupDir } from "@/lib/prefs";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingState } from "@/components/ui/LoadingState";

interface BackupItem {
  name: string;
  path: string;
  ts: number;
  size_mb: number;
}

/**
 * 会话内的 WebDAV 连接信息。
 *
 * 需求明确「至少做会话内保留 + 明确提示不会保存」：模块级变量在设置面板
 * 卸载/重挂载之间仍然存活，但进程退出即丢失，不会落到任何持久化介质上。
 */
const sessionWebdav = {
  url: "",
  username: "",
  password: "",
};

type RemoteAction = "test" | "list" | "download" | "upload";

function formatRemoteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function DataManager() {
  const t = useT();
  // 挂载时读回上次用过的备份目录，免得每次都要重新输入
  const [backupDir, setBackupDir] = useState(() => readStoredBackupDir());
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [busy, setBusy] = useState(false);

  // WebDAV config（会话内保留，不落盘）
  const [wdUrl, setWdUrl] = useState(sessionWebdav.url);
  const [wdUser, setWdUser] = useState(sessionWebdav.username);
  const [wdPass, setWdPass] = useState(sessionWebdav.password);
  const [remoteItems, setRemoteItems] = useState<WebdavRemoteItem[]>([]);
  const [remoteAction, setRemoteAction] = useState<RemoteAction | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  // null = 尚未调用过；false = 命令不存在（后端未就绪）；true = 可用
  const [backendReady, setBackendReady] = useState<boolean | null>(null);

  const defaultDir = "数据-备份";
  const webdavConfigured = wdUrl.trim() !== "" && wdUser.trim() !== "";

  // dir 参数：备份成功后要按「刚用过」的目录刷新，而 setBackupDir 不会立刻
  // 改变闭包里的 backupDir（空输入时 dir 会回落到 defaultDir）。
  const refreshList = async (dir: string = backupDir) => {
    if (!dir.trim()) return;
    try {
      setBackups(await listBackups(dir.trim()));
    } catch (e) {
      showToast("error", `${t("data.listFail")}${errorText(e)}`);
    }
  };

  /** 输入即持久化；空值在 prefs 里等价于删除 key */
  const changeDir = (value: string) => {
    setBackupDir(value);
    writeStoredBackupDir(value);
  };

  /** 「清除」按钮：清空输入 + 删除已存路径，两条路径都走 writeStoredBackupDir("") */
  const clearDir = () => {
    setBackupDir("");
    writeStoredBackupDir("");
  };

  const doBackup = async () => {
    const dir = backupDir.trim() || defaultDir;
    setBusy(true);
    try {
      const p = await createBackup(dir);
      showToast("success", `${t("data.backupDone")}${p}`);
      setBackupDir(dir);
      // 记下真正用过的目录（含回落到默认目录的情况），下次自动带出
      writeStoredBackupDir(dir);
      void refreshList(dir);
    } catch (e) {
      showToast("error", `${t("data.backupFail")}${errorText(e)}`);
    }
    setBusy(false);
  };

  const doRestore = async (item: BackupItem) => {
    if (!(await askConfirm(t("data.restoreConfirm", { name: item.name })))) return;
    try {
      const msg = await restoreBackup(item.path);
      showToast("success", msg);
    } catch (e) {
      showToast("error", `${t("data.restoreFail")}${errorText(e)}`);
    }
  };

  const doDelete = async (item: BackupItem) => {
    if (!(await askConfirm(t("data.deleteConfirm", { name: item.name })))) return;
    try {
      await deleteBackup(item.path);
      showToast("success", t("data.deleted", { name: item.name }));
      await refreshList();
    } catch (e) {
      showToast("error", `${t("data.deleteFail")}${errorText(e)}`);
    }
  };

  const requireWebdavConfig = (): boolean => {
    if (!webdavConfigured) {
      showToast("error", "请先填写 WebDAV 地址与账号");
      return false;
    }
    return true;
  };

  /** 连接测试与远端刷新走同一条 webdav_list：能列出文件就说明连通。 */
  const runRemote = async (action: "test" | "list") => {
    if (!requireWebdavConfig()) return;
    setRemoteAction(action);
    setRemoteError(null);
    try {
      const items = await webdavList(wdUrl.trim(), wdUser.trim(), wdPass);
      setRemoteItems(items);
      setBackendReady(true);
      if (action === "test") {
        showToast("success", `WebDAV 连接成功，远端共 ${items.length} 个备份`);
      }
    } catch (e) {
      if (isBackendUnavailable(e)) {
        setBackendReady(false);
        setRemoteError("后端未就绪：当前版本没有 WebDAV 列表/下载命令");
        showToast("error", "后端未就绪：WebDAV 列表功能暂不可用");
      } else {
        setBackendReady(true);
        setRemoteError(errorText(e));
        showToast("error", `WebDAV 连接失败：${errorText(e)}`);
      }
    } finally {
      setRemoteAction(null);
    }
  };

  const doRemoteRestore = async (item: WebdavRemoteItem) => {
    if (!requireWebdavConfig()) return;
    const ok = await askConfirm(
      `从远端恢复「${item.name}」将在下次启动应用时覆盖本地数据，且无法撤销。建议先做一次本地备份，确定继续？`
    );
    if (!ok) return;
    setRemoteAction("download");
    setRemoteError(null);
    try {
      await webdavDownload(wdUrl.trim(), wdUser.trim(), wdPass, item.name);
      setBackendReady(true);
      // 后端语义：下载并写恢复 marker，重启后才真正覆盖；这里不能刷新本地列表
      showToast("success", `已安排从远端恢复 ${item.name}，重启应用后生效`);
    } catch (e) {
      if (isBackendUnavailable(e)) {
        setBackendReady(false);
        setRemoteError("后端未就绪：当前版本没有 WebDAV 下载命令");
        showToast("error", "后端未就绪：无法从远端恢复");
      } else {
        setBackendReady(true);
        setRemoteError(errorText(e));
        showToast("error", `远端恢复失败：${errorText(e)}`);
      }
    } finally {
      setRemoteAction(null);
    }
  };

  const doUpload = async (item: BackupItem) => {
    if (!requireWebdavConfig()) return;
    setRemoteAction("upload");
    try {
      // Upload the whole backup directory recursively to the configured URL
      await webdavUpload(wdUrl.trim(), wdUser.trim(), wdPass, item.path);
      setBackendReady(true);
      showToast("success", t("data.uploaded", { name: item.name }));
    } catch (e) {
      if (isBackendUnavailable(e)) {
        setBackendReady(false);
        showToast("error", "后端未就绪：WebDAV 上传暂不可用");
      } else {
        showToast("error", `${t("data.uploadFail")}${errorText(e)}`);
      }
    } finally {
      setRemoteAction(null);
    }
  };

  const remoteBusy = remoteAction !== null;

  return (
    <div className="flex flex-col gap-sp-5">
      {/* Local backup */}
      <section className="flex flex-col gap-sp-2">
        <div className="flex items-center gap-sp-2">
          <Database aria-hidden="true" className="h-4 w-4 text-blue-500" />
          <h3 className="text-fs-13 font-semibold text-ink">{t("data.localBackup")}</h3>
        </div>
        <div className="flex items-end gap-sp-2">
          <div className="relative flex-1">
            <Input
              value={backupDir}
              onChange={(e) => changeDir(e.target.value)}
              placeholder={t("data.backupDirPlaceholder", { dir: defaultDir })}
              className="pr-sp-6"
            />
            <button
              type="button"
              onClick={clearDir}
              disabled={!backupDir}
              className="absolute right-sp-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-mute transition-colors hover:text-ink disabled:opacity-30"
              title={t("data.clearDir")}
              aria-label={t("data.clearDir")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <Button
            onClick={() => void doBackup()}
            disabled={busy}
            icon={<FolderOpen className="h-3.5 w-3.5" />}
          >
            {busy ? t("data.backingUp") : t("data.backupNow")}
          </Button>
          <Button
            variant="ghost"
            onClick={() => void refreshList()}
            disabled={!backupDir.trim()}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            {t("data.refresh")}
          </Button>
        </div>

        {backups.length > 0 ? (
          <div className="flex flex-col gap-sp-1">
            {backups.map((b) => (
              <div
                key={b.name}
                className="flex items-center gap-sp-2 rounded-[var(--radius-sm)] border border-line px-sp-2 py-sp-1 text-fs-12"
              >
                <span className="flex-1 truncate text-ink">{b.name}</span>
                <span className="shrink-0 text-fs-11 text-ink-mute">
                  {new Date(b.ts * 1000).toLocaleString()} · {b.size_mb} MB
                </span>
                <Button
                  size="sm"
                  variant="accent"
                  onClick={() => void doUpload(b)}
                  disabled={remoteBusy}
                  icon={<UploadCloud className="h-3 w-3" />}
                >
                  {t("data.upload")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void doRestore(b)}>
                  {t("data.restore")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void doDelete(b)}
                  icon={<Trash2 className="h-3 w-3" />}
                  className="text-danger hover:bg-danger-bg"
                >
                  {t("data.delete")}
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-fs-11 text-ink-mute">{t("data.noBackups")}</p>
        )}
      </section>

      {/* WebDAV config + remote list */}
      <section className="flex flex-col gap-sp-2 border-t border-line pt-sp-4">
        <div className="flex flex-wrap items-center gap-sp-2">
          <UploadCloud aria-hidden="true" className="h-4 w-4 text-blue-500" />
          <h3 className="text-fs-13 font-semibold text-ink">{t("data.webdavTitle")}</h3>
          {backendReady === false && <Badge tone="danger">后端未就绪</Badge>}
          {backendReady === true && <Badge tone="success">已连接</Badge>}
        </div>

        <div className="flex flex-col gap-sp-2">
          <Input
            value={wdUrl}
            onChange={(e) => {
              setWdUrl(e.target.value);
              sessionWebdav.url = e.target.value;
            }}
            placeholder={t("data.webdavUrlPlaceholder")}
          />
          <div className="flex gap-sp-2">
            <Input
              value={wdUser}
              onChange={(e) => {
                setWdUser(e.target.value);
                sessionWebdav.username = e.target.value;
              }}
              placeholder={t("data.username")}
            />
            <Input
              type="password"
              value={wdPass}
              onChange={(e) => {
                setWdPass(e.target.value);
                sessionWebdav.password = e.target.value;
              }}
              placeholder={t("data.password")}
            />
          </div>
          <p className="text-fs-11 text-ink-mute">
            账号与密码只在本次会话内保留，不会保存到磁盘；重启应用后需要重新填写。
          </p>
          <p className="text-fs-11 text-ink-mute">{t("data.webdavHint")}</p>
          <p className="text-fs-11 text-ink-mute">
            从远端恢复是「安排恢复」：下载并校验完成后写入恢复标记，下次启动应用才会真正覆盖本地数据。
          </p>
          <div className="flex flex-wrap items-center gap-sp-2">
            <Button
              variant="ghost"
              size="sm"
              loading={remoteAction === "test"}
              disabled={remoteBusy}
              onClick={() => void runRemote("test")}
              icon={<Link2 className="h-3.5 w-3.5" />}
            >
              连接测试
            </Button>
            <Button
              variant="ghost"
              size="sm"
              loading={remoteAction === "list"}
              disabled={remoteBusy}
              onClick={() => void runRemote("list")}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              刷新远端列表
            </Button>
          </div>
        </div>

        {remoteError !== null && (
          <ErrorState
            message={remoteError}
            onRetry={() => void runRemote("list")}
            retryLabel="重试"
          />
        )}

        {remoteAction === "list" && remoteItems.length === 0 && remoteError === null && (
          <LoadingState message="正在读取远端备份…" />
        )}

        {remoteItems.length > 0 && (
          <div className="flex flex-col gap-sp-1" aria-label="远端备份列表">
            {remoteItems.map((item) => (
              <div
                key={item.name}
                className="flex items-center gap-sp-2 rounded-[var(--radius-sm)] border border-line px-sp-2 py-sp-1 text-fs-12"
              >
                <span className="flex-1 truncate text-ink">{item.name}</span>
                <span className="shrink-0 text-fs-11 text-ink-mute">
                  {item.modified} · {formatRemoteSize(item.size)}
                </span>
                <Button
                  size="sm"
                  variant="accent"
                  loading={remoteAction === "download"}
                  disabled={remoteBusy}
                  onClick={() => void doRemoteRestore(item)}
                  icon={<DownloadCloud className="h-3 w-3" />}
                >
                  恢复到本地
                </Button>
              </div>
            ))}
          </div>
        )}

        {remoteItems.length === 0 &&
          remoteAction !== "list" &&
          remoteError === null &&
          backendReady === true && (
            <EmptyState
              title="远端还没有备份"
              description="先在左侧创建本地备份并上传，之后就可以在这里恢复。"
            />
          )}
      </section>
    </div>
  );
}
