"""@mychat/sdk (Python) — standard-library client for the my-chat external API (`/ext/v1`).

Zero third-party dependencies: only ``urllib.request`` + ``json`` + a hand-written SSE line parser.

    from mychat_sdk import MychatClient, MychatError

    client = MychatClient(base_url="http://127.0.0.1:52341", token="mcx_…")
    client.health()
    conv = client.create_conversation(title="From Python")["conversationId"]
    reply = client.chat_text(conv, "Hello!")                 # waits for the turn to finish
    for ev in client.stream(conv, "Stream it"):              # SSE: delta | tool | done | error
        if ev["event"] == "delta":
            print(ev["data"]["text"], end="")
    for ev in client.events():                               # app events (SSE): task.completed, note.saved, …
        print(ev["name"], ev["payload"])

The external API is disabled by default: enable it in Settings → External API (or ``extTokens.setConfig
{"enabled": true}``), create a token with the scopes you need (``read``, ``write``, ``chat``, ``admin``)
and pass ``http://127.0.0.1:<port>`` as ``base_url``. HTTP errors raise :class:`MychatError` with
``code``, ``status``, ``request_id`` and ``details``.

CLI:  python mychat_sdk.py --base-url http://127.0.0.1:<port> --token mcx_… health
      python mychat_sdk.py --base-url … --token … ask "Hello"        (creates a conversation and chats)
      python mychat_sdk.py --base-url … --token … chat <conversationId> "Hello"
      python mychat_sdk.py --base-url … --token mcx_… stream <conversationId> "Hello"
"""
from __future__ import annotations

import argparse
import contextlib
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, Iterator, List, Optional

__all__ = ["MychatClient", "MychatError", "DEFAULT_TIMEOUT", "DEFAULT_STREAM_TIMEOUT"]

DEFAULT_TIMEOUT = 30.0
DEFAULT_STREAM_TIMEOUT = 60.0
_JSON_CT = "application/json; charset=utf-8"


class MychatError(Exception):
    """HTTP error envelope ``{error:{code,message,requestId}}`` or a transport failure."""

    def __init__(self, code: str, message: str, status: int = 0, request_id: Optional[str] = None, details: Any = None):
        super().__init__(f"{code} ({status}): {message}" if status else f"{code}: {message}")
        self.code = code
        self.message = message
        self.status = status
        self.request_id = request_id
        self.details = details


def _quote(value: Any) -> str:
    return urllib.parse.quote(str(value), safe="")


def _error_from(status: int, raw: str, headers: Any = None) -> MychatError:
    request_id = headers.get("X-Request-Id") if headers is not None else None
    try:
        parsed = json.loads(raw) if raw else None
    except ValueError:
        parsed = None
    if isinstance(parsed, dict) and isinstance(parsed.get("error"), dict):
        err = parsed["error"]
        return MychatError(
            str(err.get("code") or "http_error"),
            str(err.get("message") or f"HTTP {status}"),
            int(status),
            err.get("requestId") or request_id,
            err.get("details"),
        )
    return MychatError(f"http_{status}", (raw or "")[:300] or f"HTTP {status}", int(status), request_id)


class MychatClient:
    """Synchronous client for one my-chat external API base URL + bearer token."""

    def __init__(self, base_url: str, token: str, timeout: float = DEFAULT_TIMEOUT, stream_timeout: float = DEFAULT_STREAM_TIMEOUT, headers: Optional[Dict[str, str]] = None):
        if not base_url:
            raise MychatError("invalid_argument", "base_url is required")
        if not token:
            raise MychatError("invalid_argument", "token is required")
        base = base_url.strip().rstrip("/")
        if not base.endswith("/ext/v1"):
            base += "/ext/v1"
        self.base_url = base
        self.token = token.strip()
        self.timeout = float(timeout)
        self.stream_timeout = float(stream_timeout)
        self.headers: Dict[str, str] = dict(headers or {})

    # ── low-level plumbing ──────────────────────────────────────────────────────────────────────

    def _url(self, path: str, query: Optional[Dict[str, Any]] = None) -> str:
        url = self.base_url + (path if path.startswith("/") else "/" + path)
        if query:
            pairs = [(k, v) for k, v in query.items() if v is not None]
            if pairs:
                url += ("&" if "?" in url else "?") + urllib.parse.urlencode(pairs)
        return url

    def _auth_headers(self, accept: str = "application/json", extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        headers = {"Authorization": f"Bearer {self.token}", "Accept": accept}
        headers.update(self.headers)
        if extra:
            headers.update(extra)
        return headers

    def request(self, method: str, path: str, query: Optional[Dict[str, Any]] = None, body: Any = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None, accept: str = "application/json") -> Any:
        url = self._url(path, query)
        data = None
        headers = self._auth_headers(accept)
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = _JSON_CT
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(req, timeout=self.timeout if timeout is None else float(timeout)) as resp:
                raw = resp.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            try:
                raw = exc.read().decode("utf-8", "replace")
            except Exception:  # pragma: no cover - defensive
                raw = ""
            raise _error_from(exc.code, raw, exc.headers) from None
        except urllib.error.URLError as exc:
            reason = getattr(exc, "reason", exc)
            code = "timeout" if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower() else "network_error"
            raise MychatError(code, str(reason), 0) from None
        except (TimeoutError, OSError) as exc:
            raise MychatError("timeout" if isinstance(exc, TimeoutError) else "network_error", str(exc), 0) from None
        if raw == "":
            return None
        try:
            return json.loads(raw)
        except ValueError:
            return raw

    @contextlib.contextmanager
    def _sse(self, method: str, path: str, body: Any = None, timeout: Optional[float] = None) -> Iterator[Any]:
        url = self._url(path)
        data = None
        headers = self._auth_headers("text/event-stream")
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = _JSON_CT
        req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        try:
            resp = urllib.request.urlopen(req, timeout=self.stream_timeout if timeout is None else float(timeout))
        except urllib.error.HTTPError as exc:
            try:
                raw = exc.read().decode("utf-8", "replace")
            except Exception:  # pragma: no cover
                raw = ""
            raise _error_from(exc.code, raw, exc.headers) from None
        except urllib.error.URLError as exc:
            reason = getattr(exc, "reason", exc)
            code = "timeout" if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower() else "network_error"
            raise MychatError(code, str(reason), 0) from None
        except (TimeoutError, OSError) as exc:
            raise MychatError("timeout" if isinstance(exc, TimeoutError) else "network_error", str(exc), 0) from None
        try:
            yield resp
        finally:
            with contextlib.suppress(Exception):
                resp.close()

    @staticmethod
    def _iter_sse(resp: Any) -> Iterator[Dict[str, Any]]:
        """Parse an HTTP response line stream into SSE frames ``{event, data, id}``."""
        event = "message"
        data_lines: List[str] = []
        msg_id: Optional[str] = None
        try:
            for raw_line in resp:
                if isinstance(raw_line, bytes):
                    line = raw_line.decode("utf-8", "replace")
                else:
                    line = str(raw_line)
                line = line.rstrip("\r\n")
                if line == "":
                    if data_lines:
                        yield {"event": event, "data": "\n".join(data_lines), "id": msg_id}
                    event = "message"
                    data_lines = []
                    msg_id = None
                    continue
                if line.startswith(":"):
                    continue
                field, _, value = line.partition(":")
                if value.startswith(" "):
                    value = value[1:]
                if field == "event":
                    event = value
                elif field == "data":
                    data_lines.append(value)
                elif field == "id":
                    msg_id = value
            if data_lines:  # stream ended without a trailing blank line
                yield {"event": event, "data": "\n".join(data_lines), "id": msg_id}
        except (TimeoutError, OSError) as exc:
            raise MychatError("timeout" if isinstance(exc, TimeoutError) else "network_error", str(exc), 0) from None

    @staticmethod
    def _decode_frame(frame: Dict[str, Any]) -> Dict[str, Any]:
        data: Any = {}
        try:
            data = json.loads(frame["data"])
        except (ValueError, TypeError):
            data = {"raw": frame["data"]}
        if not isinstance(data, dict):
            data = {"value": data}
        out: Dict[str, Any] = {"event": frame["event"], "data": data}
        if frame.get("id") is not None:
            with contextlib.suppress(ValueError, TypeError):
                out["id"] = int(frame["id"])
        return out

    # ── system / models ─────────────────────────────────────────────────────────────────────────

    def health(self) -> Dict[str, Any]:
        return self.request("GET", "/health")

    def models(self) -> Dict[str, Any]:
        return self.request("GET", "/models")

    def openapi(self) -> Dict[str, Any]:
        return self.request("GET", "/openapi.json")

    # ── conversations ───────────────────────────────────────────────────────────────────────────

    def list_conversations(self, limit: Optional[int] = None, cursor: Optional[str] = None) -> Dict[str, Any]:
        return self.request("GET", "/conversations", query={"limit": limit, "cursor": cursor})

    def create_conversation(self, title: Optional[str] = None, preset: Optional[str] = None, model: Optional[Dict[str, str]] = None, cwd: Optional[str] = None, metadata: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {}
        if title is not None:
            body["title"] = title
        if preset is not None:
            body["preset"] = preset
        if model is not None:
            body["model"] = model
        if cwd is not None:
            body["cwd"] = cwd
        if metadata is not None:
            body["metadata"] = metadata
        return self.request("POST", "/conversations", body=body)

    def get_conversation(self, conversation_id: str) -> Dict[str, Any]:
        return self.request("GET", f"/conversations/{_quote(conversation_id)}")

    def send_message(self, conversation_id: str, text: str, wait: str = "done", timeout_ms: Optional[int] = None, idempotency_key: Optional[str] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"text": text, "wait": wait}
        if timeout_ms is not None:
            body["timeoutMs"] = int(timeout_ms)
        timeout = ((timeout_ms or 60000) / 1000.0) + 15.0
        return self.request("POST", f"/conversations/{_quote(conversation_id)}/messages", body=body, timeout=timeout, idempotency_key=idempotency_key)

    def chat(self, conversation_id: str, text: str, timeout_ms: Optional[int] = None, idempotency_key: Optional[str] = None) -> Dict[str, Any]:
        """Send ``text`` and wait for the turn: ``{runId, messageId, status, text, replyMessageId?}``."""
        return self.send_message(conversation_id, text, wait="done", timeout_ms=timeout_ms, idempotency_key=idempotency_key)

    def chat_text(self, conversation_id: str, text: str, timeout_ms: Optional[int] = None) -> str:
        """Like :meth:`chat` but returns only the assistant text."""
        result = self.chat(conversation_id, text, timeout_ms=timeout_ms)
        return str(result.get("text") or "")

    def ask(self, text: str, title: Optional[str] = None, preset: Optional[str] = None, timeout_ms: Optional[int] = None) -> Dict[str, Any]:
        """Create a conversation, send ``text`` and wait: ``{conversationId, conversation, result, text}``."""
        created = self.create_conversation(title=title, preset=preset)
        conversation_id = created["conversationId"]
        result = self.chat(conversation_id, text, timeout_ms=timeout_ms)
        return {"conversationId": conversation_id, "conversation": created.get("conversation"), "result": result, "text": str(result.get("text") or "")}

    def cancel_conversation(self, conversation_id: str) -> Dict[str, Any]:
        return self.request("POST", f"/conversations/{_quote(conversation_id)}/cancel", body={})

    def stream(self, conversation_id: str, text: str, timeout: Optional[float] = None) -> Iterator[Dict[str, Any]]:
        """Stream one turn over SSE: yields ``{event: 'delta'|'tool'|'error'|'done', data: {...}, id?}``."""
        with self._sse("POST", f"/conversations/{_quote(conversation_id)}/messages", body={"text": text, "wait": "done"}, timeout=timeout) as resp:
            for frame in self._iter_sse(resp):
                yield self._decode_frame(frame)

    def run_events(self, run_id: str, timeout: Optional[float] = None) -> Iterator[Dict[str, Any]]:
        """Replay/follow a run's buffered events (10 minutes) over SSE."""
        with self._sse("GET", f"/runs/{_quote(run_id)}/events", timeout=timeout) as resp:
            for frame in self._iter_sse(resp):
                yield self._decode_frame(frame)

    def events(self, filter: Optional[List[str]] = None, timeout: Optional[float] = None) -> Iterator[Dict[str, Any]]:
        """Subscribe to app events over SSE (``GET /events``): yields ``{name, payload, ts, seq}``."""
        wanted = set(filter) if filter else None
        with self._sse("GET", "/events", timeout=timeout) as resp:
            for frame in self._iter_sse(resp):
                if frame["event"] == "ready":
                    continue
                try:
                    payload = json.loads(frame["data"])
                except (ValueError, TypeError):
                    payload = {}
                if not isinstance(payload, dict):
                    payload = {}
                name = str(payload.get("name") or frame["event"])
                if wanted is not None and name not in wanted:
                    continue
                yield {"name": name, "payload": payload.get("payload") or {}, "ts": payload.get("ts") or 0, "seq": payload.get("seq") or 0}

    # ── notes / tasks / workflows ──────────────────────────────────────────────────────────────

    def list_notes(self, q: Optional[str] = None, folder: Optional[str] = None, limit: Optional[int] = None, cursor: Optional[str] = None) -> Dict[str, Any]:
        return self.request("GET", "/notes", query={"q": q, "folder": folder, "limit": limit, "cursor": cursor})

    def get_note(self, note_id: str) -> Any:
        return self.request("GET", f"/notes/{_quote(note_id)}")

    def create_note(self, note: Dict[str, Any]) -> Any:
        return self.request("POST", "/notes", body=note)

    def update_note(self, note_id: str, patch: Dict[str, Any]) -> Any:
        return self.request("PATCH", f"/notes/{_quote(note_id)}", body=patch)

    def delete_note(self, note_id: str) -> Dict[str, Any]:
        return self.request("DELETE", f"/notes/{_quote(note_id)}")

    def list_tasks(self, status: Optional[str] = None, project: Optional[str] = None, limit: Optional[int] = None, cursor: Optional[str] = None) -> Dict[str, Any]:
        return self.request("GET", "/tasks", query={"status": status, "project": project, "limit": limit, "cursor": cursor})

    def get_task(self, task_id: str) -> Any:
        return self.request("GET", f"/tasks/{_quote(task_id)}")

    def create_task(self, task: Dict[str, Any]) -> Any:
        return self.request("POST", "/tasks", body=task)

    def update_task(self, task_id: str, patch: Dict[str, Any]) -> Any:
        return self.request("PATCH", f"/tasks/{_quote(task_id)}", body=patch)

    def complete_task(self, task_id: str, body: Optional[Dict[str, Any]] = None) -> Any:
        return self.request("POST", f"/tasks/{_quote(task_id)}/complete", body=body or {})

    def delete_task(self, task_id: str) -> Dict[str, Any]:
        return self.request("DELETE", f"/tasks/{_quote(task_id)}")

    def list_workflows(self) -> Dict[str, Any]:
        return self.request("GET", "/workflows")

    def run_workflow(self, workflow_id: str, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {} if payload is None else {"payload": payload}
        return self.request("POST", f"/workflows/{_quote(workflow_id)}/run", body=body)

    # ── admin (token must carry the ``admin`` scope) ────────────────────────────────────────────

    def admin_status(self) -> Dict[str, Any]:
        return self.request("GET", "/admin/status")

    def list_tokens(self) -> Dict[str, Any]:
        return self.request("GET", "/admin/tokens")

    def create_token(self, label: Optional[str] = None, scopes: Optional[List[str]] = None) -> Dict[str, Any]:
        body: Dict[str, Any] = {"scopes": list(scopes or [])}
        if label is not None:
            body["label"] = label
        return self.request("POST", "/admin/tokens", body=body)

    def revoke_token(self, token_id: str) -> Dict[str, Any]:
        return self.request("DELETE", f"/admin/tokens/{_quote(token_id)}")


def _print_json(value: Any) -> None:
    print(json.dumps(value, ensure_ascii=False, indent=2))


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="mychat_sdk", description="my-chat external API CLI (stdlib only)")
    parser.add_argument("--base-url", default=os.environ.get("MYCHAT_EXT_URL", ""), help="e.g. http://127.0.0.1:<port> (env MYCHAT_EXT_URL)")
    parser.add_argument("--token", default=os.environ.get("MYCHAT_EXT_TOKEN", ""), help="Bearer token mcx_… (env MYCHAT_EXT_TOKEN)")
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("health", help="GET /ext/v1/health")
    sub.add_parser("models", help="GET /ext/v1/models")
    p_chat = sub.add_parser("chat", help="send a message to an existing conversation and wait")
    p_chat.add_argument("conversation_id")
    p_chat.add_argument("text")
    p_ask = sub.add_parser("ask", help="create a conversation and chat")
    p_ask.add_argument("text")
    p_ask.add_argument("--title", default=None)
    p_stream = sub.add_parser("stream", help="stream a turn as JSON lines")
    p_stream.add_argument("conversation_id")
    p_stream.add_argument("text")
    args = parser.parse_args(argv)
    if not args.base_url or not args.token:
        parser.error("--base-url and --token are required (or set MYCHAT_EXT_URL / MYCHAT_EXT_TOKEN)")
    client = MychatClient(args.base_url, args.token, timeout=args.timeout)
    try:
        if args.command == "health":
            _print_json(client.health())
        elif args.command == "models":
            _print_json(client.models())
        elif args.command == "chat":
            _print_json(client.chat(args.conversation_id, args.text))
        elif args.command == "ask":
            _print_json(client.ask(args.text, title=args.title))
        elif args.command == "stream":
            with contextlib.suppress(KeyboardInterrupt):
                for ev in client.stream(args.conversation_id, args.text):
                    print(json.dumps(ev, ensure_ascii=False), flush=True)
                    if ev.get("event") == "done":
                        break
        return 0
    except MychatError as exc:
        print(json.dumps({"error": {"code": exc.code, "message": exc.message, "status": exc.status, "requestId": exc.request_id}}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
