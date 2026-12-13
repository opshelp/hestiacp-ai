# hestiacp-ai

Upgrade-safe **inbuilt AI chat** and **self-serve MCP connect UI** for [HestiaCP](https://hestiacp.com), built cleanly on top of **[opshelp/hestiacp-mcp](https://github.com/opshelp/hestiacp-mcp)**.

Zero runtime npm dependencies (pure Node.js ≥ 22 built-ins), zero core HestiaCP template or `nginx.conf` edits, and zero duplicated Hestia CLI wrappers — every single action flows through the same `hestiacp-mcp` Streamable HTTP server.

## Architecture

```
Browser (HestiaCP :2083)
  │  panel/web/js/custom_scripts/hestia-ai.js (auto-loaded on authenticated pages only)
  │  Slide-over drawer with Chat | MCP | Settings (admin only)
  ├── MCP tab ──► /hestia-ai/tokens.php (HESTIASID + CSRF) ──► v-hestia-ai-token ──► tokens.json (SHA-256)
  │               External clients (Claude / ChatGPT / Cursor) ──► https://<host>:2083/mcp/ (hm_ tokens only)
  └── Chat tab ─► /hestia-ai/chat.php   (HESTIASID + CSRF, releases PHP session lock before SSE)
                    │  v-hestia-ai-chat mints short-lived HMAC chatTicket + hms_ MCP session token
                    ▼  127.0.0.1:8788
                  hestia-ai-chat.service (unprivileged hestia-chat user — NO sudo, NO Hestia access, NO MCP signing key)
                    │  OpenAI-compatible SSE streaming (OpenRouter / OpenAI / Gemini / Ollama)
                    │  Dynamic MCP tools/list + tools/call (strips LLM confirm=true; pauses for human Approval Card)
                    ▼  127.0.0.1:8787/mcp (Bearer hms_...)
                  hestiacp-mcp.service (hestia-mcp user + minimal /etc/sudoers.d/hestiacp-mcp)
                    ▼  sudo -n /usr/local/hestia/bin/v-*
                  Native HestiaCP CLI (strict per-user tenant isolation + secret redaction)
```

## Security Model

- **One security boundary (`hestiacp-mcp`):** Non-admin tokens (`hm_` and `hms_`) are always pinned to `allowedUsers: [user]`, `protectAdmin: true`, `allowSystemCommands: false`, and `mode <= write`.
- **Unprivileged chat broker:** `hestia-ai-chat.service` runs under `hestia-chat` with `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=true`, zero sudoers, and no read access to `/etc/hestiacp-mcp/session-hmac.key` or `/etc/hestiacp-mcp/tokens.json`.
- **No local loopback abuse:** Every request to `127.0.0.1:8788/api/*` requires a short-lived HMAC-signed `X-Chat-Ticket` minted only by root `v-hestia-ai-chat` from a verified HestiaCP session — hosted websites on the server cannot call the chat daemon or burn your LLM API key.
- **No self-confirming LLMs:** The chat broker forcibly strips `confirm: true` from model-initiated tool calls. Destructive and system commands trigger `requiresConfirm: true` from `hestiacp-mcp`, pausing the turn with a one-time server-side approval record (5-minute TTL, user+session bound) until the human clicks **Approve & Run**.
- **Shared admin key, zero setup for users:** An administrator configures one OpenAI-compatible API key in **Settings** (`/etc/hestia-ai/chat-config.json`, `0640 root:hestia-chat`). Allowed users (admins, selected HestiaCP packages, allowlisted usernames, or all users) get inbuilt AI chat immediately out of the box without ever seeing or configuring API keys.
- **Upgrade-safe HestiaCP persistence:** Zero core HestiaCP templates or `nginx.conf` files are modified, and `scripts/sync-panel.sh` hooks into HestiaCP's official `/etc/hestiacp/hooks/{post_install.sh,nginx/post_install.sh,php/post_install.sh}` triggers so every `hestia`, `hestia-nginx`, or `hestia-php` update automatically reconciles panel glue, permissions, sudoers, and daemons.
- **Secrets stay out of PHP and browsers:** The LLM API key lives in `/etc/hestia-ai/chat-config.json` (`0640 root:hestia-chat`), saved over stdin via `v-hestia-ai-chat save-settings` and returned to admins only as a masked hint.
- **SSRF protection:** Remote LLM base URLs must use `https://` and non-private hosts (loopback `http://127.0.0.1` / `http://localhost` is allowed for local gateways like Ollama/LiteLLM).

## Configuration

- `/etc/hestia-ai/panel.json` (`0644`): non-sensitive UI config (`brandName`, `chatEnabled`, `docsUrl`, loopback upstreams). Set `"chatEnabled": false` for an MCP-only panel.
- `/etc/hestia-ai/chat-config.json` (`0640 root:hestia-chat`): LLM provider (`baseUrl`, `apiKey`, `model`, `fallbackModel`), access policy (`admins`, `allowlist`, `all`, `disabled`), per-role mode ceilings, and hourly per-user rate limit. Editable live from the panel **Settings** tab (admin only) with zero service restart.

## Quick Install

Requires `hestiacp-mcp` running in `--http` mode with `--session-key-file /etc/hestiacp-mcp/session-hmac.key` and Node.js ≥ 22:

```bash
git clone https://github.com/opshelp/hestiacp-ai.git /opt/hestia-ai
sudo /opt/hestia-ai/scripts/install.sh
```

Then open the **AI & MCP** button in the HestiaCP top bar as an administrator, open the **Settings** tab, pick a provider preset (OpenRouter, OpenAI, Google Gemini, or Local Ollama), enter your API key, click **Test Connection**, and save.

## Tests

```bash
npm test
```

## License

MIT
