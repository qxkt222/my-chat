# my-chat external API SDKs (`/ext/v1`)

Zero-dependency clients for the my-chat external API (00-FREEZE FC-09; contract: [`docs/ext-api.md`](../docs/ext-api.md)).

| File | Runtime | Dependencies |
|---|---|---|
| `ts/mychat-sdk.ts` | Node ≥ 18, modern browsers, Deno, Bun | none (`fetch` + web streams + `AbortController`) |
| `python/mychat_sdk.py` | Python ≥ 3.9 | none (stdlib `urllib.request` + `json` + hand-written SSE parser) |

## Before you start

The external API is **disabled by default**. In my-chat: **Settings → External API → enable**, then create a token.
(Or over the DSH API gateway: `extTokens/setConfig {patch:{enabled:true}}`, then `extTokens/createToken {request:{label, scopes}}`.)

- Listener: `http://127.0.0.1:<port>` — loopback only, OS-assigned port (`mychat_ext.config.port`), exists only while enabled.
- Token: `mcx_<43 base64url chars>`, shown **once**; the server stores only `sha256(token)`.
- Scopes: `read` (GET models/conversations/notes/tasks/workflows/openapi/events), `write` (create/update/delete conversations/notes/tasks, run workflows), `chat` (send messages, cancel, run events), `admin` (token management + status). Health needs any valid token. Scopes are **not** implied by each other.
- Limits: request body ≤ 10 MB, 60 requests/min per token (sliding window), browser `Origin` allowed only when listed in `allowOrigins` **and** the token has `admin`.

## TypeScript / JavaScript

```ts
import { MychatClient, MychatError } from './ts/mychat-sdk'

const client = new MychatClient({ baseUrl: 'http://127.0.0.1:52341', token: 'mcx_…' })

await client.health()                                   // {status:'ok', version, dshVersion, uptimeMs}
const { conversationId } = await client.createConversation({ title: 'From SDK' })
const reply = await client.chat(conversationId, 'Hello!')     // waits for the turn → {runId, status, text, ...}
console.log(reply.text)

for await (const ev of client.stream(conversationId, 'Stream it')) {   // SSE: delta | tool | error | done
  if (ev.event === 'delta') process.stdout.write(String(ev.data.text ?? ''))
}

for await (const ev of client.events({ filter: ['task.completed'] })) { // app events (SSE)
  console.log(ev.name, ev.payload)
}

try {
  await new MychatClient({ baseUrl, token: 'wrong' }).health()
} catch (error) {
  if (error instanceof MychatError) console.error(error.code, error.status, error.requestId)
}
```

Other methods: `models()`, `openapi()`, `listConversations({limit,cursor})`, `getConversation(id)`, `sendMessage(id,{text,wait:'none'|'done',timeoutMs})`,
`runEvents(runId)`, `cancelConversation(id)`, `ask(text,{title})`, `listNotes/getNote/createNote/updateNote/deleteNote`,
`listTasks/getTask/createTask/updateTask/completeTask/deleteTask`, `listWorkflows/runWorkflow(id, payload)`,
`adminStatus()`, `listTokens()`, `createToken({label,scopes})`, `revokeToken(id)`.

## Python

```python
from mychat_sdk import MychatClient, MychatError

client = MychatClient(base_url="http://127.0.0.1:52341", token="mcx_…")
print(client.health())

conv = client.create_conversation(title="From Python")["conversationId"]
result = client.chat(conv, "Hello!")            # -> {"runId", "messageId", "status": "completed", "text": "...", ...}
print(client.chat_text(conv, "Again"))          # -> assistant text only
for ev in client.stream(conv, "Stream it"):     # SSE: {"event": "delta"|"tool"|"error"|"done", "data": {...}}
    if ev["event"] == "delta":
        print(ev["data"]["text"], end="")
for ev in client.events(filter=["task.completed"]):
    print(ev["name"], ev["payload"])

try:
    MychatClient("http://127.0.0.1:52341", "wrong").health()
except MychatError as exc:
    print(exc.code, exc.status, exc.request_id)
```

Same method set as TypeScript in snake_case (`list_conversations`, `create_conversation`, `get_conversation`, `send_message`,
`chat`, `chat_text`, `ask`, `cancel_conversation`, `stream`, `run_events`, `events`, `list_notes/get_note/create_note/update_note/delete_note`,
`list_tasks/get_task/create_task/update_task/complete_task/delete_task`, `list_workflows`, `run_workflow`, `admin_status`,
`list_tokens`, `create_token`, `revoke_token`, `openapi`).

CLI:

```bash
python mychat_sdk.py --base-url http://127.0.0.1:52341 --token mcx_… health
python mychat_sdk.py --base-url … --token … ask "Hello"
python mychat_sdk.py --base-url … --token … chat <conversationId> "Hello"
python mychat_sdk.py --base-url … --token … stream <conversationId> "Hello"   # JSON lines per SSE event
```

`--base-url` / `--token` fall back to the `MYCHAT_EXT_URL` / `MYCHAT_EXT_TOKEN` environment variables.

## curl examples

```bash
BASE=http://127.0.0.1:52341; TOKEN=mcx_…
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/ext/v1/health"
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/ext/v1/models"
curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"title":"From curl"}' "$BASE/ext/v1/conversations"
curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"text":"Hello","wait":"done","timeoutMs":60000}' \
     "$BASE/ext/v1/conversations/<conversationId>/messages"
curl -sN -H "Authorization: Bearer $TOKEN" -H 'Accept: text/event-stream' \
     -H 'Content-Type: application/json' -d '{"text":"Stream it"}' \
     "$BASE/ext/v1/conversations/<conversationId>/messages"
curl -s -H "Authorization: Bearer $TOKEN" "$BASE/ext/v1/openapi.json"
```

## Errors

HTTP errors use one envelope: `{"error":{"code":"…","message":"…","requestId":"…"}}` (also returned in `X-Request-Id`).
Both SDKs raise `MychatError { code, status, requestId, details }`; network/transport failures use
`status: 0` with `code: "network_error" | "timeout" | "cancelled"`.

Common codes: `unauthorized` (401), `forbidden_origin` / `insufficient_scope` (403), `rate_limited` (429, `Retry-After`),
`payload_too_large` (413), `invalid_argument` / `invalid_json` (400), `conversation_not_found` / `run_not_found` /
`note_not_found` / `task_not_found` / `workflow_not_found` / `token_not_found` (404), `not_available` (501, sibling kernel
service absent), `upstream_error` (502).

`POST` requests accept an `Idempotency-Key` header: the first response is replayed for 24 h per token
(`sendMessage`/`chat` accept `idempotencyKey` in the TS SDK; `send_message`/`chat` accept `idempotency_key` in Python).
