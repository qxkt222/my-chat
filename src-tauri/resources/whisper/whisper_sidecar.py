#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""whisper_sidecar.py — faster-whisper 兜底 sidecar。

为什么存在：
    whisper.cpp 的 whisper-cli.exe 需要 CMake / MSVC 编译，本机没有对应
    构建链，官方 release 也不再提供 Windows 二进制。Python 侧已安装
    faster_whisper，因此 Rust 在找不到 whisper-cli 时改走本脚本。

用法（由 Rust 侧 spawn，不直接面向用户）：
    python whisper_sidecar.py --download   <tiny|base|small> --root <dir>
    python whisper_sidecar.py --transcribe <audio_path> --size <tiny|base|small> --root <dir>
    python whisper_sidecar.py --status     --size <tiny|base|small> --root <dir>

约定：
    * 模型缓存布局与 faster-whisper 一致：
      <root>/models--Systran--faster-whisper-<size>/
    * --download 期间向 stderr 输出 `PROGRESS <0-100>`，供 Rust 解析进度。
    * 转写文本写 stdout，错误写 stderr 并以非 0 退出。
    * 所有输出强制 UTF-8：Windows 下 Rust 按 UTF-8 读取管道。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ALLOWED_SIZES = ("tiny", "base", "small")
DEFAULT_HF_ENDPOINT = "https://hf-mirror.com"
CACHE_PREFIX = "models--Systran--faster-whisper-"
# 与 faster_whisper.utils.download_model 的 allow_patterns 保持一致。
ALLOW_PATTERNS = [
    "config.json",
    "preprocessor_config.json",
    "model.bin",
    "tokenizer.json",
    "vocabulary.*",
]

_last_progress = -1


class SidecarError(RuntimeError):
    """带中文说明的业务错误；main() 负责打印并以非 0 退出。"""


def _ensure_utf8_stdio() -> None:
    """把 stdout/stderr 固定成 UTF-8，避免 Windows 管道默认 GBK 导致乱码。"""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except (ValueError, OSError):
            pass


def _ensure_hf_endpoint() -> None:
    """下载前指向国内镜像；已由调用方设置的环境变量优先。"""
    if not os.environ.get("HF_ENDPOINT"):
        os.environ["HF_ENDPOINT"] = DEFAULT_HF_ENDPOINT


def _emit_progress(percent: int) -> None:
    global _last_progress
    percent = max(0, min(100, int(percent)))
    if percent == _last_progress:
        return
    _last_progress = percent
    print(f"PROGRESS {percent}", file=sys.stderr, flush=True)


def model_cache_dir(root: str, size: str) -> str:
    """faster-whisper / huggingface_hub 的缓存目录（repo 名转义后的目录名）。"""
    return os.path.join(root, f"{CACHE_PREFIX}{size}")


def _dir_size(path: str) -> int:
    """统计目录内普通文件的总字节数；不可读的文件静默跳过。"""
    total = 0
    for dirpath, _dirnames, filenames in os.walk(path):
        for name in filenames:
            file_path = os.path.join(dirpath, name)
            try:
                if os.path.isfile(file_path):
                    total += os.path.getsize(file_path)
            except OSError:
                pass
    return total


def _progress_tqdm_class():
    """返回一个继承自 huggingface_hub tqdm 的进度条类。

    snapshot_download 内部维护一条 ``unit == "B"`` 的聚合字节进度条，
    每次 update 都汇总所有文件的下载字节。我们只旁听这条 bar，不改行为。
    """
    try:
        from huggingface_hub.utils.tqdm import tqdm as base_tqdm
    except Exception:  # pragma: no cover - 旧版 huggingface_hub 的退路
        from tqdm.auto import tqdm as base_tqdm

    class ProgressTqdm(base_tqdm):
        def __init__(self, *args, **kwargs):
            self._is_bytes_bar = kwargs.get("unit") == "B"
            self._bytes_done = 0
            super().__init__(*args, **kwargs)

        def update(self, n=1):
            if self._is_bytes_bar and n:
                self._bytes_done += int(n)
                total = getattr(self, "total", 0) or 0
                if total > 0:
                    # 留 1% 给最后的模型加载/校验。
                    _emit_progress(min(99, self._bytes_done * 100 // total))
            try:
                super().update(n)
            except Exception:
                pass

    return ProgressTqdm


def load_model(size: str, root: str):
    """按任务书固定的 CPU / int8 配置加载模型（缓存命中时不会重复下载）。"""
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise SidecarError(
            "未安装 faster-whisper：请先执行 pip install faster-whisper"
        ) from exc

    os.makedirs(root, exist_ok=True)
    try:
        return WhisperModel(
            size,
            device="cpu",
            compute_type="int8",
            download_root=root,
        )
    except Exception as exc:
        raise SidecarError(f"加载 faster-whisper 模型 {size} 失败：{exc}") from exc


def download(size: str, root: str) -> None:
    """下载模型并加载一次校验；成功返回 None。"""
    os.makedirs(root, exist_ok=True)
    try:
        from huggingface_hub import snapshot_download
    except ImportError as exc:
        raise SidecarError(
            "未安装 huggingface_hub：请先执行 pip install huggingface_hub"
        ) from exc

    repo_id = f"Systran/faster-whisper-{size}"
    try:
        snapshot_download(
            repo_id,
            cache_dir=root,
            allow_patterns=ALLOW_PATTERNS,
            tqdm_class=_progress_tqdm_class(),
        )
    except Exception as exc:
        raise SidecarError(f"下载 faster-whisper 模型 {size} 失败：{exc}") from exc

    # 下载完成后真正加载一次，确认缓存可用（命中缓存，不会重复拉取）。
    load_model(size, root)
    _emit_progress(100)


def transcribe(audio: str, size: str, root: str) -> None:
    """转写音频，把纯文本打到 stdout。"""
    if not os.path.isfile(audio):
        raise SidecarError(f"音频文件不存在：{audio}")
    model = load_model(size, root)
    try:
        segments, _info = model.transcribe(audio, vad_filter=True)
        # 不逐段 strip：whisper 的英文分段自带前导空格，直接拼接最自然。
        text = "".join(segment.text for segment in segments).strip()
    except Exception as exc:
        raise SidecarError(f"转写失败：{exc}") from exc
    print(text)


def status(size: str, root: str) -> None:
    """输出 JSON：{"present": bool, "size": 目录总字节数}。"""
    directory = model_cache_dir(root, size)
    present = os.path.isdir(directory)
    payload = {
        "present": present,
        "size": _dir_size(directory) if present else 0,
    }
    print(json.dumps(payload, ensure_ascii=False))


class _ArgumentParser(argparse.ArgumentParser):
    """argparse 默认报英文；这里统一加中文前缀（仍以 2 退出）。"""

    def error(self, message):
        self.print_usage(sys.stderr)
        print(f"错误：参数错误：{message}", file=sys.stderr)
        raise SystemExit(2)


def build_parser() -> _ArgumentParser:
    parser = _ArgumentParser(
        prog="whisper_sidecar.py",
        description="faster-whisper 兜底 sidecar（下载 / 转写 / 状态）",
    )
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--download",
        metavar="SIZE",
        choices=ALLOWED_SIZES,
        help="下载指定档位模型",
    )
    mode.add_argument(
        "--transcribe",
        metavar="AUDIO",
        help="转写音频文件",
    )
    mode.add_argument(
        "--status",
        action="store_true",
        help="查询模型是否已下载",
    )
    parser.add_argument("--size", choices=ALLOWED_SIZES, help="模型档位")
    parser.add_argument("--root", required=True, help="模型缓存目录")
    return parser


def main(argv=None) -> int:
    _ensure_utf8_stdio()
    _ensure_hf_endpoint()

    parser = build_parser()
    args = parser.parse_args(argv)
    root = os.path.abspath(os.path.expanduser(args.root))

    try:
        if args.download:
            download(args.download, root)
        elif args.transcribe:
            if not args.size:
                raise SidecarError("--transcribe 需要同时提供 --size")
            transcribe(args.transcribe, args.size, root)
        elif args.status:
            if not args.size:
                raise SidecarError("--status 需要同时提供 --size")
            status(args.size, root)
        else:  # pragma: no cover - 互斥组已保证三选一
            raise SidecarError("必须指定 --download / --transcribe / --status 之一")
    except SidecarError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("错误：操作已取消", file=sys.stderr)
        return 130
    except Exception as exc:  # 兜底：任何未预期异常都转成中文一行
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
