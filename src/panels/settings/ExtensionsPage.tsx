// panels/settings/ExtensionsPage.tsx — 外部接口页：对外 REST API（/ext/v1，仅 127.0.0.1，默认关闭）的
// 开关 / 允许来源 / 限流与访问令牌管理。数据面：extTokens ns（docs/ext-api.md §3）：
// getState / setConfig {patch} / createToken {request} / listTokens / revokeToken {id}。
// 令牌明文只在 createToken 返回时显示一次（契约要求，不落盘、不写日志）；失焦/关闭后即从状态清除。
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button, Checkbox, Input, Switch } from "@/ui/primitives";
import type { KernelClient } from "@/kernel/types";
import { extCreateToken, extGetState, extListTokens, extRevokeToken, extSetConfig } from "./api";
import {
  classifyError,
  EXT_SCOPES,
  normalizeCreatedToken,
  normalizeExtState,
  normalizeTokens,
  parseOrigins,
  type ClassifiedError,
  type ExtScope,
  type ExtState,
  type KnownErrorCode,
  type TokenRecord,
} from "./logic";
import { ErrorBanner, LoadingBlock, useLoader } from "./shared";
import type { SettingsT } from "./i18n";
import css from "./settings.module.css";

export interface ExtensionsPageProps {
  kernel: KernelClient;
  t: SettingsT;
}

interface ExtData {
  state: ExtState;
  tokens: TokenRecord[];
}

export function ExtensionsPage({ kernel, t }: ExtensionsPageProps): ReactNode {
  const load = useCallback(async (): Promise<ExtData> => {
    const [stateRaw, tokensRaw] = await Promise.all([extGetState(kernel), extListTokens(kernel)]);
    return { state: normalizeExtState(stateRaw), tokens: normalizeTokens(tokensRaw) };
  }, [kernel]);
  const loader = useLoader(load);
  const reload = loader.reload;
  const data = loader.data;

  const [stateOverride, setStateOverride] = useState<ExtState | null>(null);
  const [tokensOverride, setTokensOverride] = useState<TokenRecord[] | null>(null);
  const [originsEdit, setOriginsEdit] = useState<string | null>(null);
  const [rateEdit, setRateEdit] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<ExtScope[]>(["read"]);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<ClassifiedError | null>(null);
  const [message, setMessage] = useState("");

  const state: ExtState | null = stateOverride ?? data?.state ?? null;
  const tokens: TokenRecord[] = tokensOverride ?? data?.tokens ?? [];
  const originsText = originsEdit ?? (state !== null ? state.allowOrigins.join("\n") : "");
  const rateInput = rateEdit ?? (state !== null ? String(state.rateLimitPerMin) : "60");

  const isReadonly = loader.error?.known === "SCHEMA_TOO_NEW" || error?.known === "SCHEMA_TOO_NEW";

  const refreshTokens = useCallback(async (): Promise<void> => {
    try {
      setTokensOverride(normalizeTokens(await extListTokens(kernel)));
    } catch (err) {
      setError(classifyError(err));
    }
  }, [kernel]);

  const handleToggle = useCallback(
    (next: boolean): void => {
      if (isReadonly || busy !== "") return;
      setError(null);
      setMessage("");
      setBusy("toggle");
      void (async () => {
        try {
          const updated = normalizeExtState(await extSetConfig(kernel, { enabled: next }));
          setStateOverride(updated);
          setMessage(t("panel.settings.extensions.configSaved"));
        } catch (err) {
          setError(classifyError(err));
        } finally {
          setBusy("");
        }
      })();
    },
    [busy, isReadonly, kernel, t]
  );

  const handleSaveConfig = useCallback((): void => {
    if (isReadonly || busy !== "") return;
    setError(null);
    setMessage("");
    const rate = Number(rateInput.trim());
    if (!Number.isSafeInteger(rate) || rate < 1 || rate > 6000) {
      setError({
        code: "extTokens/invalid-argument",
        message: t("panel.settings.extensions.rateLimit"),
        known: null,
      });
      return;
    }
    const patch = { allowOrigins: parseOrigins(originsText), rateLimitPerMin: rate };
    setBusy("config");
    void (async () => {
      try {
        const updated = normalizeExtState(await extSetConfig(kernel, patch));
        setStateOverride(updated);
        setOriginsEdit(null);
        setRateEdit(null);
        setMessage(t("panel.settings.extensions.configSaved"));
      } catch (err) {
        setError(classifyError(err));
      } finally {
        setBusy("");
      }
    })();
  }, [busy, isReadonly, kernel, originsText, rateInput, t]);

  const handleCreate = useCallback((): void => {
    if (isReadonly || busy !== "") return;
    setError(null);
    setMessage("");
    if (scopes.length === 0) {
      setError({
        code: "extTokens/invalid-argument",
        message: t("panel.settings.extensions.needScope"),
        known: null,
      });
      return;
    }
    const request = { label: label.trim(), scopes: [...scopes] };
    setBusy("create");
    void (async () => {
      try {
        const created = normalizeCreatedToken(await extCreateToken(kernel, request));
        setCreatedToken(created.token === "" ? null : created.token);
        setLabel("");
        await refreshTokens();
      } catch (err) {
        setError(classifyError(err));
      } finally {
        setBusy("");
      }
    })();
  }, [busy, isReadonly, kernel, label, refreshTokens, scopes, t]);

  const handleRevoke = useCallback(
    (id: string): void => {
      if (isReadonly || busy !== "") return;
      setError(null);
      setMessage("");
      setBusy(`revoke-${id}`);
      void (async () => {
        try {
          await extRevokeToken(kernel, id);
          setMessage(`${t("panel.settings.extensions.revoked")}：${id}`);
          await refreshTokens();
        } catch (err) {
          setError(classifyError(err));
        } finally {
          setBusy("");
        }
      })();
    },
    [busy, isReadonly, kernel, refreshTokens, t]
  );

  const toggleScope = useCallback((scope: ExtScope, next: boolean): void => {
    setScopes((prev) => {
      if (next) return prev.includes(scope) ? prev : [...prev, scope];
      return prev.filter((s) => s !== scope);
    });
  }, []);

  const handleFix = useCallback((_known: KnownErrorCode): void => undefined, []);

  const sortedScopes = useMemo(() => [...scopes].sort(), [scopes]);

  if (loader.loading && data === null) {
    return (
      <div className={css.body} data-testid="settings-page-extensions">
        <LoadingBlock t={t} />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="settings-page-extensions">
      <p className={css.hint}>{t("panel.settings.extensions.desc")}</p>
      {loader.error !== null && (
        <ErrorBanner error={loader.error} t={t} onRetry={reload} onFix={handleFix} />
      )}
      {error !== null && <ErrorBanner error={error} t={t} onFix={handleFix} />}
      {message !== "" && (
        <div className={css.notice} data-kind="ok" role="status" data-testid="settings-ext-message">
          <span>{message}</span>
        </div>
      )}

      {state !== null && (
        <section className={css.section} data-testid="settings-ext-config">
          <h3 className={css.sectionTitle}>{t("panel.settings.extensions.title")}</h3>
          <div className={css.row}>
            <Switch
              checked={state.enabled}
              disabled={isReadonly || busy !== ""}
              label={t("panel.settings.extensions.apiEnabled")}
              onChange={handleToggle}
            />
            <span className={css.text}>{t("panel.settings.extensions.apiEnabled")}</span>
            <span
              className={css.badge}
              data-tone={state.listening ? "ok" : undefined}
              data-testid="settings-ext-api-state"
              data-enabled={state.enabled ? "true" : "false"}
            >
              {state.listening
                ? t("panel.settings.extensions.listening", { url: state.baseUrl ?? "" })
                : t("panel.settings.extensions.notListening")}
            </span>
            {state.port !== null && (
              <span className={css.hint} data-testid="settings-ext-port">
                {t("panel.settings.extensions.port", { port: state.port })}
              </span>
            )}
          </div>
          <div className={css.formGrid}>
            <div className={css.field}>
              <label className={css.label} htmlFor="settings-ext-rate">
                {t("panel.settings.extensions.rateLimit")}
              </label>
              <Input
                id="settings-ext-rate"
                data-testid="settings-ext-rate"
                inputMode="numeric"
                value={rateInput}
                disabled={isReadonly}
                onChange={(e) => {
                  setRateEdit(e.target.value);
                }}
              />
            </div>
            <div className={css.fieldWide}>
              <label className={css.label} htmlFor="settings-ext-origins">
                {t("panel.settings.extensions.allowOrigins")}
              </label>
              <textarea
                id="settings-ext-origins"
                className={css.textarea}
                data-testid="settings-ext-origins"
                value={originsText}
                disabled={isReadonly}
                onChange={(e) => {
                  setOriginsEdit(e.target.value);
                }}
              />
            </div>
          </div>
          <div className={css.actions}>
            <Button
              size="sm"
              variant="primary"
              data-testid="settings-ext-save-config"
              disabled={isReadonly || busy !== ""}
              onClick={handleSaveConfig}
            >
              {t("panel.settings.extensions.saveConfig")}
            </Button>
          </div>
        </section>
      )}

      <section className={css.section} data-testid="settings-ext-tokens">
        <h3 className={css.sectionTitle}>{t("panel.settings.extensions.tokenTitle")}</h3>
        {createdToken !== null && (
          <div className={css.tokenBanner} data-testid="settings-ext-created-banner">
            <span className={css.text}>{t("panel.settings.extensions.tokenCreated")}</span>
            <span className={`${css.tokenValue} ${css.mono}`} data-testid="ext-created-token">
              {createdToken}
            </span>
            <div className={css.actions}>
              <Button
                size="sm"
                variant="outline"
                data-testid="settings-ext-dismiss-token"
                onClick={() => {
                  setCreatedToken(null);
                }}
              >
                {t("panel.settings.extensions.dismissToken")}
              </Button>
            </div>
          </div>
        )}
        <div className={css.formGrid}>
          <div className={css.field}>
            <label className={css.label} htmlFor="settings-ext-label">
              {t("panel.settings.extensions.tokenLabel")}
            </label>
            <Input
              id="settings-ext-label"
              data-testid="settings-ext-label"
              value={label}
              disabled={isReadonly}
              onChange={(e) => {
                setLabel(e.target.value);
              }}
            />
          </div>
          <div className={css.field}>
            <span className={css.label}>{t("panel.settings.extensions.scopes")}</span>
            <div className={css.scopeRow} data-testid="settings-ext-scopes">
              {EXT_SCOPES.map((scope) => (
                <span key={scope} data-testid={`ext-scope-${scope}`}>
                  <Checkbox
                    checked={scopes.includes(scope)}
                    disabled={isReadonly}
                    label={t(`panel.settings.extensions.scope.${scope}`)}
                    onChange={(next) => {
                      toggleScope(scope, next);
                    }}
                  />
                </span>
              ))}
            </div>
          </div>
        </div>
        <div className={css.actions}>
          <Button
            size="sm"
            variant="primary"
            data-testid="settings-ext-create-token"
            disabled={isReadonly || busy !== ""}
            onClick={handleCreate}
          >
            {busy === "create"
              ? t("panel.settings.extensions.creating")
              : t("panel.settings.extensions.createToken")}
          </Button>
          <span className={css.hint} data-testid="settings-ext-selected-scopes">
            {sortedScopes.join(", ")}
          </span>
        </div>

        <h4 className={css.sectionTitle}>
          {t("panel.settings.extensions.tokens", { n: tokens.length })}
        </h4>
        {tokens.length === 0 ? (
          <p className={css.hint} data-testid="settings-ext-tokens-empty">
            {t("panel.settings.extensions.tokensEmpty")}
          </p>
        ) : (
          <table className={css.table} data-testid="settings-ext-token-table">
            <thead>
              <tr>
                <th>{t("panel.settings.extensions.col.label")}</th>
                <th>{t("panel.settings.extensions.col.scopes")}</th>
                <th>{t("panel.settings.extensions.col.prefix")}</th>
                <th>{t("panel.settings.extensions.col.requests")}</th>
                <th>{t("panel.settings.extensions.col.status")}</th>
                <th>{t("panel.settings.extensions.col.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((token) => (
                <tr key={token.id} data-testid={`ext-token-${token.id}`}>
                  <td>{token.label === "" ? token.id : token.label}</td>
                  <td>{token.scopes.join(", ")}</td>
                  <td className={css.mono}>{token.prefix}</td>
                  <td>{token.requestCount}</td>
                  <td>
                    <span className={css.badge} data-tone={token.revoked ? "error" : "ok"}>
                      {t(
                        token.revoked
                          ? "panel.settings.extensions.status.revoked"
                          : "panel.settings.extensions.status.active"
                      )}
                    </span>
                  </td>
                  <td>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`ext-revoke-${token.id}`}
                      disabled={isReadonly || busy !== "" || token.revoked}
                      onClick={() => {
                        handleRevoke(token.id);
                      }}
                    >
                      {t("panel.settings.extensions.revoke")}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
