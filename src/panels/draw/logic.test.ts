// src/panels/draw/logic.test.ts — 绘图面板纯函数与响应解析单测（W7-D；node 环境）。
import { describe, expect, it } from "vitest";
import {
  DrawPanelError,
  fallbackProviders,
  parseAsset,
  parseConfigResponse,
  parseGenerateResult,
  parseHistory,
  parseIngestResult,
  parseProbeResult,
  parseProgressEvent,
  parseProviders,
  optionsArgs,
  parseSdStatus,
  requestArgs,
  toDrawError,
  toWireValue,
  type DrawFormState,
  type DrawJob,
} from "./api";
import {
  createDrawTranslator,
  describeDrawError,
  interpolateDraw,
  lookupDrawMessage,
} from "./i18n";
import {
  applyAssetToForm,
  applyHistoryPrompt,
  applyJobToForm,
  applyQueryParams,
  buildGenerateInput,
  completeProviders,
  errorMessageKey,
  formatElapsed,
  formatTimestamp,
  formFromConfig,
  historyThumbRel,
  ingestInputFor,
  isGenericErrorKey,
  isKernelUsable,
  isValidSize,
  jobReducer,
  MCMEDIA_HTTP_ORIGIN,
  makeDefaultForm,
  makeJobId,
  mediaUrl,
  pendingIngest,
  phaseLabelKey,
  progressPercent,
  providerDescKey,
  providerLabelKey,
  resolveProvider,
  sizeOptionsFor,
  switchProvider,
  type JobAction,
} from "./logic";
import type { DrawHistoryItem, MediaConfig, MediaProviderInfo } from "./types";

const FALLBACK: MediaProviderInfo[] = fallbackProviders();

const CONFIG: MediaConfig = {
  provider: "sdwebui",
  baseUrl: "http://127.0.0.1:7860",
  model: "sdxl",
  defaults: { size: "768x768", steps: 28, cfgScale: 6.5, seed: 42, sampler: "Euler a" },
  comfyWorkflow: "",
  sd: { serverPath: "", modelPath: "", port: 0 },
};

function formOf(patch: Partial<DrawFormState> = {}): DrawFormState {
  return { ...formFromConfig(CONFIG), prompt: "a cat", ...patch };
}

describe("表单：默认值 / 服务商切换 / 深链参数", () => {
  it("formFromConfig 带入配置默认值；makeDefaultForm 与 media 默认一致", () => {
    const f = formFromConfig(CONFIG);
    expect(f).toMatchObject({
      provider: "sdwebui",
      baseUrl: "http://127.0.0.1:7860",
      model: "sdxl",
      size: "768x768",
      steps: "28",
      cfg: "6.5",
      seed: "42",
      sampler: "Euler a",
      prompt: "",
      negative: "",
      apiKey: "",
    });
    expect(makeDefaultForm()).toMatchObject({
      provider: "openai-images",
      size: "1024x1024",
      steps: "20",
      cfg: "7",
      seed: "-1",
    });
  });

  it("switchProvider：同配置服务商沿用配置 baseUrl，否则取该服务商默认地址", () => {
    const f = formOf();
    expect(switchProvider(f, "comfyui", CONFIG, FALLBACK).baseUrl).toBe("http://127.0.0.1:8188");
    expect(switchProvider(f, "sdwebui", CONFIG, FALLBACK).baseUrl).toBe("http://127.0.0.1:7860");
    const local = switchProvider(f, "sd-local", CONFIG, FALLBACK);
    expect(local.provider).toBe("sd-local");
    expect(local.baseUrl).toBe("");
    expect(switchProvider(f, "openai-images", null, FALLBACK).baseUrl).toBe(
      "https://api.openai.com"
    );
  });

  it("applyQueryParams：只接受合法值；provider 改变时重算 baseUrl", () => {
    const params = new URLSearchParams(
      "prompt=a%20cat&negative=blurry&size=512x512&steps=12&cfg=5.5&seed=7&sampler=Euler%20a&provider=comfyui&model=flux"
    );
    const next = applyQueryParams(formFromConfig(CONFIG), params, CONFIG, FALLBACK);
    expect(next).toMatchObject({
      provider: "comfyui",
      baseUrl: "http://127.0.0.1:8188",
      prompt: "a cat",
      negative: "blurry",
      size: "512x512",
      steps: "12",
      cfg: "5.5",
      seed: "7",
      sampler: "Euler a",
      model: "flux",
    });
    const bad = new URLSearchParams(
      "provider=nope&size=1x1&steps=abc&cfg=99&seed=-3&model=" + "x".repeat(201)
    );
    const kept = applyQueryParams(formFromConfig(CONFIG), bad, CONFIG, FALLBACK);
    expect(kept).toMatchObject({
      provider: "sdwebui",
      baseUrl: "http://127.0.0.1:7860",
      size: "768x768",
      steps: "28",
      cfg: "6.5",
      seed: "42",
      model: "sdxl",
    });
  });

  it("sizeOptionsFor：内置 5 档 + 当前自定义值", () => {
    expect(sizeOptionsFor("1024x1024")).toHaveLength(5);
    expect(sizeOptionsFor("640x960")).toContain("640x960");
    expect(sizeOptionsFor("")).toHaveLength(5);
  });

  it("completeProviders / resolveProvider：补全 4 项并按 id 取元数据", () => {
    const partial = FALLBACK.filter((p) => p.id === "comfyui");
    const full = completeProviders(partial);
    expect(full.map((p) => p.id)).toEqual(["sd-local", "sdwebui", "comfyui", "openai-images"]);
    expect(resolveProvider([], "sdwebui").defaultBaseUrl).toBe("http://127.0.0.1:7860");
    expect(resolveProvider(FALLBACK, "sd-local").needsBaseUrl).toBe(false);
    expect(providerLabelKey("sd-local")).toBe("panels.draw.provider.sdLocal");
    expect(providerDescKey("openai-images")).toBe("panels.draw.provider.desc.openaiImages");
    expect(isKernelUsable("ready")).toBe(true);
    expect(isKernelUsable("degraded")).toBe(true);
    expect(isKernelUsable("connecting")).toBe(false);
    expect(isKernelUsable("down")).toBe(false);
  });
});

describe("校验与请求组装：buildGenerateInput", () => {
  it("合法表单 → 组装 media/imageGenerate 请求与参数快照（openai-images 带 apiKey）", () => {
    const form = formOf({
      provider: "openai-images",
      baseUrl: "",
      model: " gpt-image-1 ",
      apiKey: " sk-test ",
      negative: " blurry ",
      sampler: " Euler a ",
      size: "1024x1024",
      steps: "20",
      cfg: "7",
      seed: "-1",
    });
    const built = buildGenerateInput("job-1", form, FALLBACK);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.request).toEqual({
      jobId: "job-1",
      provider: "openai-images",
      prompt: "a cat",
      negativePrompt: "blurry",
      size: "1024x1024",
      steps: 20,
      cfgScale: 7,
      seed: -1,
      sampler: "Euler a",
      model: "gpt-image-1",
      apiKey: "sk-test",
    });
    expect("baseUrl" in built.value.request).toBe(false);
    expect(built.value.params).toEqual({
      provider: "openai-images",
      prompt: "a cat",
      negative: "blurry",
      size: "1024x1024",
      steps: 20,
      cfgScale: 7,
      seed: -1,
      sampler: "Euler a",
      model: "gpt-image-1",
    });
  });

  it("sd-local 不发 baseUrl / apiKey；sdwebui 发 baseUrl 不发 apiKey", () => {
    const local = buildGenerateInput(
      "j",
      formOf({
        provider: "sd-local",
        baseUrl: "http://ignored",
        apiKey: "sk-x",
        negative: "",
        sampler: "",
        model: "",
      }),
      FALLBACK
    );
    expect(local.ok).toBe(true);
    if (!local.ok) return;
    expect("baseUrl" in local.value.request).toBe(false);
    expect("apiKey" in local.value.request).toBe(false);
    expect("negativePrompt" in local.value.request).toBe(false);
    expect("sampler" in local.value.request).toBe(false);
    expect("model" in local.value.request).toBe(false);

    const webui = buildGenerateInput(
      "j",
      formOf({ provider: "sdwebui", apiKey: "sk-never" }),
      FALLBACK
    );
    expect(webui.ok).toBe(true);
    if (!webui.ok) return;
    expect(webui.value.request.baseUrl).toBe("http://127.0.0.1:7860");
    expect("apiKey" in webui.value.request).toBe(false);
  });

  it("非法字段逐项报错（i18n key）；合法化后错误消失", () => {
    const bad = buildGenerateInput(
      "j",
      formOf({
        prompt: "   ",
        size: "10x10",
        steps: "0",
        cfg: "31",
        seed: "-2",
        baseUrl: "ftp://x",
      }),
      FALLBACK
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors).toEqual({
      prompt: "panels.draw.err.promptRequired",
      size: "panels.draw.err.sizeFormat",
      steps: "panels.draw.err.stepsRange",
      cfg: "panels.draw.err.cfgRange",
      seed: "panels.draw.err.seedRange",
      baseUrl: "panels.draw.err.baseUrlFormat",
    });

    const nonInt = buildGenerateInput(
      "j",
      formOf({ steps: "1.5", cfg: "abc", seed: "x" }),
      FALLBACK
    );
    expect(nonInt.ok).toBe(false);
    if (nonInt.ok) return;
    expect(nonInt.errors.steps).toBe("panels.draw.err.stepsRange");
    expect(nonInt.errors.cfg).toBe("panels.draw.err.cfgRange");
    expect(nonInt.errors.seed).toBe("panels.draw.err.seedRange");

    const noBase = buildGenerateInput("j", formOf({ baseUrl: "  " }), FALLBACK);
    expect(noBase.ok).toBe(false);
    if (noBase.ok) return;
    expect(noBase.errors.baseUrl).toBe("panels.draw.err.baseUrlRequired");

    const longModel = buildGenerateInput("j", formOf({ model: "m".repeat(201) }), FALLBACK);
    expect(longModel.ok).toBe(false);
    if (longModel.ok) return;
    expect(longModel.errors.model).toBe("panels.draw.err.modelTooLong");

    expect(
      buildGenerateInput(
        "j",
        formOf({ size: "512x512", steps: "150", cfg: "0", seed: "-1" }),
        FALLBACK
      ).ok
    ).toBe(true);
    expect(isValidSize("4096x4096")).toBe(true);
    expect(isValidSize("4097x64")).toBe(false);
    expect(isValidSize("abc")).toBe(false);
  });
});

describe("进度：progressPercent / phaseLabelKey", () => {
  it("各阶段映射到单调的百分比区间", () => {
    expect(progressPercent({ phase: "start" })).toBe(5);
    expect(progressPercent({ phase: "submitting" })).toBe(15);
    expect(progressPercent({ phase: "queued" })).toBe(25);
    expect(progressPercent({ phase: "polling", attempt: 1 })).toBe(34);
    expect(progressPercent({ phase: "polling", attempt: 20 })).toBe(60);
    expect(progressPercent({ phase: "polling" })).toBe(34);
    expect(progressPercent({ phase: "progress", percent: 55 })).toBe(55);
    expect(progressPercent({ phase: "progress", percent: 150 })).toBe(100);
    expect(progressPercent({ phase: "progress", step: 1, totalSteps: 2 })).toBe(45);
    expect(progressPercent({ phase: "progress" })).toBe(45);
    expect(progressPercent({ phase: "downloading", step: 1, totalSteps: 2 })).toBe(73);
    expect(progressPercent({ phase: "downloading" })).toBe(70);
    expect(progressPercent({ phase: "saving", step: 1, totalSteps: 1 })).toBe(97);
    expect(progressPercent({ phase: "saving" })).toBe(88);
    expect(progressPercent({ phase: "done" })).toBe(100);
    expect(progressPercent({ phase: "weird" })).toBe(0);
  });

  it("phaseLabelKey / errorMessageKey / 通用模板判定", () => {
    expect(phaseLabelKey("polling")).toBe("panels.draw.phase.polling");
    expect(phaseLabelKey("nope")).toBe("panels.draw.phase.unknown");
    expect(errorMessageKey("media/runtime-not-running")).toBe("panels.draw.err.runtimeNotRunning");
    expect(errorMessageKey("media/no-image")).toBe("panels.draw.err.noImage");
    expect(errorMessageKey("something/else")).toBe("panels.draw.err.generateFailed");
    expect(isGenericErrorKey("panels.draw.err.generateFailed")).toBe(true);
    expect(isGenericErrorKey("panels.draw.err.runtimeNotRunning")).toBe(false);
  });
});

describe("mcmedia URL / 历史辅助 / 格式化", () => {
  it("mediaUrl：只放行 media/** 与 generated/** 的安全相对路径；产出 WebView2 可达的 http://mcmedia.localhost/files/<rel>", () => {
    expect(MCMEDIA_HTTP_ORIGIN).toBe("http://mcmedia.localhost");
    expect(mediaUrl("generated/gen-1.png")).toBe(
      "http://mcmedia.localhost/files/generated/gen-1.png"
    );
    expect(mediaUrl("media/gallery/thumbs/a b.webp")).toBe(
      "http://mcmedia.localhost/files/media/gallery/thumbs/a%20b.webp"
    );
    expect(mediaUrl("media\\gallery\\orig\\x.png")).toBe(
      "http://mcmedia.localhost/files/media/gallery/orig/x.png"
    );
    // 不再产出裸 mcmedia:// scheme（WebView2 报 ERR_UNKNOWN_URL_SCHEME）；host 段固定 files、无多余斜杠
    expect(mediaUrl("generated/gen-1.png")?.startsWith("mcmedia://")).toBe(false);
    expect(mediaUrl("generated/gen-1.png")?.startsWith("http://mcmedia.localhost/files/")).toBe(
      true
    );
    expect(mediaUrl("generated/gen-1.png")).not.toContain("files//");
    // 中文/特殊字符按段百分号编码（Rust parse_custom_uri 会 percent_decode 一次）
    expect(mediaUrl("generated/图 1.png")).toBe(
      "http://mcmedia.localhost/files/generated/%E5%9B%BE%201.png"
    );
    expect(mediaUrl("")).toBeNull();
    expect(mediaUrl(null)).toBeNull();
    expect(mediaUrl(undefined)).toBeNull();
    expect(mediaUrl("gallery/orig/x.png")).toBeNull();
    expect(mediaUrl("generated/../secrets/vault.json")).toBeNull();
    expect(mediaUrl("generated//x.png")).toBeNull();
    expect(mediaUrl("generated")).toBeNull();
    expect(mediaUrl("media/./x.png")).toBeNull();
  });

  it("historyThumbRel：优先缩略图，其次原图 relPath，再空", () => {
    const base: DrawHistoryItem = {
      id: "a",
      legacyId: null,
      prompt: "p",
      image_path: "",
      relPath: "generated/x.png",
      createdAt: "",
      origin: "gallery",
      assetId: "a",
      model: null,
      favorite: false,
      thumbPath: "media/gallery/thumbs/a.webp",
    };
    expect(historyThumbRel(base)).toBe("media/gallery/thumbs/a.webp");
    expect(historyThumbRel({ ...base, thumbPath: null })).toBe("generated/x.png");
    expect(historyThumbRel({ ...base, thumbPath: null, relPath: "" })).toBeNull();
  });

  it("formatElapsed / formatTimestamp / makeJobId", () => {
    expect(formatElapsed(2500)).toBe("2.5");
    expect(formatElapsed(0)).toBe("0.0");
    expect(formatElapsed(-5)).toBe("0.0");
    expect(formatElapsed(Number.NaN)).toBe("0.0");
    expect(formatTimestamp("not-a-date")).toBe("not-a-date");
    expect(formatTimestamp("")).toBe("");
    expect(formatTimestamp("2026-01-02T03:04:05.000Z")).toMatch(/^2026-01-0[12] \d{2}:\d{2}$/);
    const id = makeJobId(1700000000000, () => 0.5);
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(id.startsWith("job-")).toBe(true);
    expect(makeJobId()).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });
});

describe("任务 reducer：jobReducer", () => {
  const params = {
    provider: "sdwebui" as const,
    prompt: "a cat",
    negative: "",
    size: "512x512",
    steps: 20,
    cfgScale: 7,
    seed: -1,
    sampler: "",
    model: "",
  };
  const started = (id: string): DrawJob => ({
    id,
    params,
    status: "running",
    progress: 0,
    phase: "start",
    images: [],
    seed: null,
    elapsedMs: null,
    error: null,
    startedAt: 1,
  });

  it("start → progress（单调）→ done（结果图带 pending 入库态）→ ingest 逐张更新", () => {
    let job: DrawJob | null = jobReducer(null, { type: "start", job: started("j1") });
    expect(job?.status).toBe("running");

    job = jobReducer(job, { type: "progress", id: "j1", progress: 40, phase: "polling" });
    expect(job).toMatchObject({ progress: 40, phase: "polling" });
    // 回退的进度被忽略，只前进
    job = jobReducer(job, { type: "progress", id: "j1", progress: 10, phase: "submitting" });
    expect(job?.progress).toBe(40);
    expect(job?.phase).toBe("submitting");
    // 同进度同阶段 → 原对象
    const same = jobReducer(job, { type: "progress", id: "j1", progress: 40, phase: "submitting" });
    expect(same).toBe(job);

    job = jobReducer(job, {
      type: "done",
      id: "j1",
      seed: 777,
      elapsedMs: 1200,
      images: [
        { path: "C:/a.png", relPath: "generated/a.png", mime: "image/png", bytes: 10 },
        { path: "C:/b.png", relPath: "generated/b.png", mime: "image/png", bytes: 20 },
      ],
    });
    expect(job?.status).toBe("done");
    expect(job?.progress).toBe(100);
    expect(job?.seed).toBe(777);
    expect(job?.images.map((i) => i.ingest.state)).toEqual(["pending", "pending"]);

    job = jobReducer(job, {
      type: "ingest",
      id: "j1",
      index: 1,
      ingest: { state: "done", assetId: "drw-2", deduped: false, error: null },
    });
    expect(job?.images[0]?.ingest.state).toBe("pending");
    expect(job?.images[1]?.ingest.assetId).toBe("drw-2");
    // 越界索引 / 其他任务 id 均不改动
    const before = job;
    expect(jobReducer(job, { type: "ingest", id: "j1", index: 5, ingest: pendingIngest() })).toBe(
      before
    );
    expect(jobReducer(job, { type: "ingest", id: "j2", index: 0, ingest: pendingIngest() })).toBe(
      before
    );
    expect(jobReducer(job, { type: "progress", id: "j2", progress: 99, phase: "x" })).toBe(before);
  });

  it("error / cancel 只作用于 running 的当前任务；终态后 done/error 被忽略", () => {
    const running: DrawJob | null = started("j1");
    const canceled = jobReducer(running, { type: "cancel", id: "j1" });
    expect(canceled?.status).toBe("canceled");
    const late: JobAction = {
      type: "done",
      id: "j1",
      seed: 1,
      elapsedMs: 1,
      images: [{ path: "p", relPath: "generated/p.png", mime: "image/png", bytes: 1 }],
    };
    expect(jobReducer(canceled, late)).toBe(canceled);
    expect(
      jobReducer(canceled, { type: "error", id: "j1", error: { code: "x", message: "y" } })
    ).toBe(canceled);
    expect(jobReducer(canceled, { type: "cancel", id: "j1" })).toBe(canceled);

    const errored = jobReducer(running, {
      type: "error",
      id: "j1",
      error: { code: "media/generate-failed", message: "boom" },
    });
    expect(errored?.status).toBe("error");
    expect(errored?.error?.code).toBe("media/generate-failed");
    expect(jobReducer(errored, late)).toBe(errored);
    expect(jobReducer(null, { type: "cancel", id: "j1" })).toBeNull();
    expect(
      jobReducer(null, { type: "error", id: "j1", error: { code: "", message: "" } })
    ).toBeNull();
    expect(jobReducer(null, { type: "progress", id: "j1", progress: 1, phase: "x" })).toBeNull();
    expect(
      jobReducer(null, { type: "ingest", id: "j1", index: 0, ingest: pendingIngest() })
    ).toBeNull();
  });
});

describe("回填（继续编辑）与入库参数", () => {
  const finishedJob: DrawJob = {
    id: "j1",
    params: {
      provider: "sdwebui",
      prompt: "a cat",
      negative: "blurry",
      size: "512x512",
      steps: 24,
      cfgScale: 6.5,
      seed: -1,
      sampler: "Euler a",
      model: "sdxl",
    },
    status: "done",
    progress: 100,
    phase: "done",
    images: [],
    seed: 777,
    elapsedMs: 100,
    error: null,
    startedAt: 1,
  };

  it("applyJobToForm：回填提示词/负向/尺寸/步数/CFG/采样器/模型与实际种子（保留 provider 与 apiKey）", () => {
    const form = formOf({
      provider: "openai-images",
      apiKey: "sk-keep",
      prompt: "changed",
      steps: "99",
    });
    const next = applyJobToForm(form, finishedJob);
    expect(next).toMatchObject({
      provider: "openai-images",
      apiKey: "sk-keep",
      prompt: "a cat",
      negative: "blurry",
      size: "512x512",
      steps: "24",
      cfg: "6.5",
      seed: "777",
      sampler: "Euler a",
      model: "sdxl",
    });
    // 无解析种子时回退到请求里的种子
    expect(applyJobToForm(form, { ...finishedJob, seed: null }).seed).toBe("-1");
  });

  it("applyHistoryPrompt / applyAssetToForm：先回填提示词与模型，再按 sourceRef 补齐完整参数", () => {
    const base = makeDefaultForm();
    const item: DrawHistoryItem = {
      id: "draw-1",
      legacyId: "1",
      prompt: "old cat",
      image_path: "",
      relPath: "generated/old.png",
      createdAt: "",
      origin: "legacy",
      assetId: "draw-1",
      model: "sd15",
      favorite: false,
      thumbPath: null,
    };
    const withPrompt = applyHistoryPrompt(base, item);
    expect(withPrompt.prompt).toBe("old cat");
    expect(withPrompt.model).toBe("sd15");
    // 空提示词不改动
    const blank = applyHistoryPrompt(base, { ...item, prompt: "   ", model: null });
    expect(blank).toBe(base);

    const patched = applyAssetToForm(withPrompt, {
      id: "draw-1",
      relPath: "generated/old.png",
      thumbPath: "generated/old.png",
      prompt: "asset prompt",
      sourceRef: {
        prompt: "old cat",
        negative: "blurry",
        model: "sd15",
        steps: 30,
        cfg: 6.5,
        seed: 123,
        sampler: "Euler a",
        size: "768x768",
      },
    });
    expect(patched).toMatchObject({
      prompt: "old cat",
      negative: "blurry",
      model: "sd15",
      steps: "30",
      cfg: "6.5",
      seed: "123",
      sampler: "Euler a",
      size: "768x768",
    });

    // 无 sourceRef：仅用资产 prompt；非法尺寸不覆盖
    const onlyPrompt = applyAssetToForm(base, {
      id: "x",
      relPath: "",
      thumbPath: "",
      prompt: "from asset",
      sourceRef: null,
    });
    expect(onlyPrompt.prompt).toBe("from asset");
    const badSize = applyAssetToForm(base, {
      id: "x",
      relPath: "",
      thumbPath: "",
      prompt: null,
      sourceRef: { size: "nope" },
    });
    expect(badSize.size).toBe("1024x1024");
    expect(badSize.prompt).toBe("");
  });

  it("ingestInputFor：带解析种子与实际请求参数", () => {
    const input = ingestInputFor(finishedJob, {
      path: "C:/x.png",
      relPath: "generated/x.png",
      mime: "image/png",
      bytes: 10,
    });
    expect(input).toEqual({
      relPath: "generated/x.png",
      prompt: "a cat",
      negative: "blurry",
      model: "sdxl",
      steps: 24,
      cfg: 6.5,
      seed: 777,
      sampler: "Euler a",
      size: "512x512",
    });
    // 无解析种子且请求种子为随机(-1) → 不发送 seed；空字符串字段不发送
    const minimal = ingestInputFor(
      {
        params: { ...finishedJob.params, negative: "", model: "", sampler: "", seed: -1 },
        seed: null,
      },
      { path: "p", relPath: "generated/y.png", mime: "image/png", bytes: 1 }
    );
    expect(minimal).toEqual({
      relPath: "generated/y.png",
      prompt: "a cat",
      steps: 24,
      cfg: 6.5,
      size: "512x512",
    });
    // 请求种子为非负数值时使用它
    expect(
      ingestInputFor(
        { params: { ...finishedJob.params, seed: 99 }, seed: null },
        {
          path: "p",
          relPath: "generated/z.png",
          mime: "image/png",
          bytes: 1,
        }
      ).seed
    ).toBe(99);
  });
});

describe("响应解析（api.ts 防御式归一）", () => {
  it("parseProviders：过滤未知 id、按枚举排序、缺项不补（由 completeProviders 补）；无有效项抛错", () => {
    const parsed = parseProviders({
      providers: [
        {
          id: "comfyui",
          name: "Comfy",
          needsBaseUrl: true,
          needsKey: false,
          defaultBaseUrl: "http://c",
        },
        { id: "bogus", name: "x" },
        "str",
      ],
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: "comfyui", name: "Comfy", defaultBaseUrl: "http://c" });
    expect(() => parseProviders({ providers: [] })).toThrow(DrawPanelError);
    expect(() => parseProviders(null)).toThrow(/listProviders/);
    const full = parseProviders({ providers: [{ id: "sd-local" }, { id: "openai-images" }] });
    expect(full.map((p) => p.id)).toEqual(["sd-local", "openai-images"]);
    expect(full[0]).toMatchObject({ needsBaseUrl: false, needsKey: false });
    expect(full[1]).toMatchObject({ needsBaseUrl: true, needsKey: true });
  });

  it("parseConfigResponse：容错归一（非法 provider 回退 openai-images；缺省字段用默认值）", () => {
    const res = parseConfigResponse({
      config: { provider: "weird", baseUrl: 5, defaults: { steps: "x" }, sd: { port: "8" } },
      keys: { draw_api_key: { configured: true, masked: "sk-…1234" } },
    });
    expect(res.config).toMatchObject({
      provider: "openai-images",
      baseUrl: "",
      model: "",
      defaults: { size: "1024x1024", steps: 20, cfgScale: 7, seed: -1, sampler: "" },
      sd: { serverPath: "", modelPath: "", port: 0 },
    });
    expect(res.keys.draw_api_key).toEqual({ configured: true, masked: "sk-…1234" });
    const empty = parseConfigResponse("garbage");
    expect(empty.keys.draw_api_key.configured).toBe(false);
    expect("masked" in empty.keys.draw_api_key).toBe(false);
  });

  it("parseGenerateResult：images 非数组抛 bad-response；跳过坏图；seed 取整", () => {
    expect(() => parseGenerateResult({ images: "no" })).toThrow(DrawPanelError);
    expect(() => parseGenerateResult(null)).toThrow(/images/);
    const ok = parseGenerateResult({
      provider: "sdwebui",
      jobId: "j1",
      seed: 12.9,
      elapsedMs: 1500,
      images: [
        { path: "C:/a.png", relPath: "generated\\a.png", mime: "image/png", bytes: 2048 },
        { path: "C:/bad.png" },
        null,
      ],
    });
    expect(ok.seed).toBe(12);
    expect(ok.elapsedMs).toBe(1500);
    expect(ok.images).toEqual([
      { path: "C:/a.png", relPath: "generated/a.png", mime: "image/png", bytes: 2048 },
    ]);
    const empty = parseGenerateResult({ images: [] });
    expect(empty.images).toEqual([]);
    expect(empty.seed).toBeNull();
    expect(empty.elapsedMs).toBe(0);
  });

  it("parseProbeResult / parseSdStatus / parseProgressEvent", () => {
    const probe = parseProbeResult({
      provider: "sdwebui",
      online: true,
      models: ["m1", 2, ""],
      samplers: ["Euler a"],
      port: 7861.4,
      error: "",
    });
    expect(probe).toEqual({
      provider: "sdwebui",
      online: true,
      models: ["m1"],
      samplers: ["Euler a"],
      port: 7861,
      error: null,
    });
    expect(() => parseProbeResult(1)).toThrow(DrawPanelError);
    expect(parseProbeResult({ online: false, error: "boom" })).toMatchObject({
      online: false,
      error: "boom",
      port: null,
    });

    expect(parseSdStatus({ running: true, port: 7861, pid: 42.7, error: null })).toEqual({
      running: true,
      port: 7861,
      pid: 42,
      error: null,
    });
    expect(parseSdStatus(null)).toEqual({ running: false, port: null, pid: null, error: null });

    expect(parseProgressEvent({ jobId: "j", phase: "progress", percent: 50, ts: 1 })).toEqual({
      jobId: "j",
      provider: "",
      phase: "progress",
      ts: 1,
      percent: 50,
    });
    expect(
      parseProgressEvent({
        jobId: "j",
        phase: "saving",
        step: 1,
        totalSteps: 2,
        attempt: 3,
        images: 1,
        message: "m",
        ts: 2,
      })
    ).toEqual({
      jobId: "j",
      provider: "",
      phase: "saving",
      ts: 2,
      step: 1,
      totalSteps: 2,
      attempt: 3,
      images: 1,
      message: "m",
    });
    expect(parseProgressEvent({ phase: "x" })).toBeNull();
    expect(parseProgressEvent(null)).toBeNull();
  });

  it("parseHistory：合并视图条目归一（legacy/gallery、缩略图、跳过坏条目）", () => {
    const hist = parseHistory({
      total: 9,
      items: [
        {
          id: "draw-1",
          legacyId: "1",
          prompt: "old",
          image_path: "C:/old.png",
          relPath: "generated\\old.png",
          createdAt: "2025-01-01",
          origin: "legacy",
          assetId: "draw-1",
          favorite: false,
          asset: {
            id: "draw-1",
            relPath: "generated/old.png",
            thumbPath: "generated/thumbs/old.webp",
          },
        },
        { id: "drw-2", prompt: "new", origin: "gallery", model: "sdxl", assetId: "" },
        { prompt: "no id" },
        42,
      ],
    });
    expect(hist.total).toBe(9);
    expect(hist.items).toHaveLength(2);
    expect(hist.items[0]).toMatchObject({
      id: "draw-1",
      legacyId: "1",
      relPath: "generated/old.png",
      thumbPath: "generated/thumbs/old.webp",
      origin: "legacy",
      model: null,
    });
    expect(hist.items[1]).toMatchObject({
      id: "drw-2",
      legacyId: null,
      origin: "gallery",
      assetId: "drw-2",
      thumbPath: null,
      model: "sdxl",
    });
    expect(parseHistory({ items: [] })).toEqual({ items: [], total: 0 });
    expect(() => parseHistory({})).toThrow(DrawPanelError);
  });

  it("parseAsset / parseIngestResult / toDrawError / toWireValue 与 wire 包裹", () => {
    expect(parseAsset(null)).toBeNull();
    expect(parseAsset({ relPath: "x" })).toBeNull();
    expect(
      parseAsset({
        id: "a1",
        relPath: "generated\\a.png",
        thumbPath: "",
        prompt: "p",
        sourceRef: {
          prompt: "p",
          steps: 20.5,
          cfg: 6,
          seed: 3,
          sampler: "e",
          size: "512x512",
          negative: "",
        },
      })
    ).toEqual({
      id: "a1",
      relPath: "generated/a.png",
      thumbPath: "",
      prompt: "p",
      sourceRef: { prompt: "p", steps: 20.5, cfg: 6, seed: 3, sampler: "e", size: "512x512" },
    });

    expect(parseIngestResult({ asset: { id: "drw-1" }, deduped: true })).toEqual({
      assetId: "drw-1",
      deduped: true,
    });
    expect(() => parseIngestResult({ asset: {} })).toThrow(DrawPanelError);
    expect(() => parseIngestResult(null)).toThrow(/ingestDraw/);

    expect(toDrawError(Object.assign(new Error("boom"), { code: "media/x" }))).toEqual({
      code: "media/x",
      message: "boom",
    });
    expect(toDrawError("plain")).toEqual({ code: "", message: "plain" });
    expect(toDrawError(undefined)).toEqual({ code: "", message: "" });
    expect(toDrawError({ message: "" })).toEqual({ code: "", message: "[object Object]" });

    // wire 实参包装（W7-fix）：单参方法必须 `{ request: … }` / `{ options: … }`，不是展平对象
    expect(toWireValue({ a: 1, b: undefined, c: null })).toEqual({ a: 1, c: null });
    expect(requestArgs({ a: 1, b: undefined })).toEqual({ request: { a: 1 } });
    expect(optionsArgs({ limit: 100, offset: undefined })).toEqual({ options: { limit: 100 } });
  });
});

describe("i18n 回退与错误文案", () => {
  it("lookupDrawMessage：zh 默认、en、缺 key 返回 key；插值为字面替换", () => {
    expect(lookupDrawMessage("panels.draw.title", "zh-CN")).toBe("绘图");
    expect(lookupDrawMessage("panels.draw.title", "en")).toBe("Draw");
    expect(lookupDrawMessage("panels.draw.nope", "zh-CN")).toBe("panels.draw.nope");
    expect(lookupDrawMessage("panels.draw.result.seed", "zh-CN", { seed: 42 })).toBe("种子 42");
    expect(interpolateDraw("a {x} b {x}", { x: "$& $'" })).toBe("a $& $' b $& $'");
  });

  it("createDrawTranslator：壳 i18n 已给译文时优先采用；返回 key 时回退本分片", () => {
    const fromHost = createDrawTranslator({
      t: (key) => (key === "panels.draw.title" ? "HOST-TITLE" : key),
      locale: "zh-CN",
    });
    expect(fromHost("panels.draw.title")).toBe("HOST-TITLE");
    expect(fromHost("panels.draw.generate")).toBe("生成图片");
    const en = createDrawTranslator({ t: (key) => key, locale: "en" });
    expect(en("panels.draw.generate")).toBe("Generate");
    expect(en("unknown.key")).toBe("unknown.key");
  });

  it("describeDrawError：已知错误码给具体提示 + 原始消息；未知错误码走通用模板", () => {
    const t = createDrawTranslator({ t: (key) => key, locale: "zh-CN" });
    const known = describeDrawError(t, {
      code: "media/runtime-not-running",
      message: "sd-server 未运行",
    });
    expect(known.title).toBe("本地 sd-server 未运行，请先启动（或在「模型 → 本地运行时」启动）");
    expect(known.code).toBe("media/runtime-not-running");
    expect(known.detail).toBe("sd-server 未运行");

    const generic = describeDrawError(t, { code: "weird/code", message: "kaboom" });
    expect(generic.title).toBe("生成失败：kaboom");
    expect(generic.code).toBe("weird/code");
    expect(generic.detail).toBe("");

    const none = describeDrawError(t, null);
    expect(none.title).toBe("生成失败：");
    expect(none.code).toBe("");
    expect(none.detail).toBe("");
  });
});
