#!/usr/bin/env bash
# Standalone installer for hestiacp-ai on a HestiaCP server already running hestiacp-mcp (--http).
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
	echo "Run as root." >&2
	exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL_DIR="${HESTIA_AI_INSTALL_DIR:-/opt/hestia-ai}"
CONFIG_DIR="${HESTIA_AI_CONFIG_DIR:-/etc/hestia-ai}"
DATA_DIR="${HESTIA_AI_DATA_DIR:-/var/lib/hestia-ai-chat}"
MCP_CONFIG_DIR="${HESTIA_MCP_CONFIG_DIR:-/etc/hestiacp-mcp}"
HESTIA_ROOT="${HESTIA_ROOT:-/usr/local/hestia}"
CHAT_USER="${HESTIA_AI_CHAT_USER:-hestia-chat}"
CHAT_GROUP="${HESTIA_AI_CHAT_GROUP:-hestia-chat}"
MCP_GROUP="${HESTIA_AI_MCP_GROUP:-hestia-mcp}"
BRAND_NAME="${HESTIA_AI_BRAND_NAME:-HestiaCP AI}"

if [ ! -f "${HESTIA_ROOT}/conf/hestia.conf" ]; then
	echo "HestiaCP not found at ${HESTIA_ROOT}." >&2
	exit 1
fi

getent group "$CHAT_GROUP" >/dev/null || groupadd --system "$CHAT_GROUP"
id -u "$CHAT_USER" >/dev/null 2>&1 || useradd --system --gid "$CHAT_GROUP" --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$CHAT_USER"

install -d -o root -g root -m 0755 "$INSTALL_DIR/src"
install -d -o root -g root -m 0755 "$CONFIG_DIR"
install -d -o "$CHAT_USER" -g "$CHAT_GROUP" -m 0750 "$DATA_DIR"

if [ "$(realpath "$REPO_ROOT")" != "$(realpath "$INSTALL_DIR")" ]; then
	cp -a "$REPO_ROOT/src/." "$INSTALL_DIR/src/"
fi
chmod 0755 "$INSTALL_DIR/src/index.mjs" "$INSTALL_DIR/src/cli-admin.mjs"

if [ ! -f "$CONFIG_DIR/ipc.key" ]; then
	umask 027
	node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex') + '\n')" > "$CONFIG_DIR/ipc.key"
	chown "root:$CHAT_GROUP" "$CONFIG_DIR/ipc.key"
	chmod 0640 "$CONFIG_DIR/ipc.key"
fi

if [ -d "$MCP_CONFIG_DIR" ] && [ ! -f "$MCP_CONFIG_DIR/session-hmac.key" ]; then
	umask 027
	node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex') + '\n')" > "$MCP_CONFIG_DIR/session-hmac.key"
	chown "root:$MCP_GROUP" "$MCP_CONFIG_DIR/session-hmac.key"
	chmod 0640 "$MCP_CONFIG_DIR/session-hmac.key"
fi

if [ ! -f "$CONFIG_DIR/panel.json" ]; then
	cat > "$CONFIG_DIR/panel.json" <<EOF
{
  "brandName": "${BRAND_NAME}",
  "chatEnabled": true,
  "docsUrl": "https://github.com/opshelp/hestiacp-mcp#readme",
  "mcpUpstream": "http://127.0.0.1:8787/mcp",
  "chatUpstream": "http://127.0.0.1:8788"
}
EOF
	chmod 0644 "$CONFIG_DIR/panel.json"
fi

if [ ! -f "$CONFIG_DIR/chat-config.json" ]; then
	cat > "$CONFIG_DIR/chat-config.json" <<'EOF'
{
  "version": 1,
  "policy": "admins",
  "allowlist": [],
  "userMaxMode": "readonly",
  "adminMaxMode": "full",
  "defaultUserMode": "readonly",
  "defaultAdminMode": "readonly",
  "rateLimitPerHour": 40,
  "maxStepsPerTurn": 10,
  "llm": {
    "baseUrl": "https://openrouter.ai/api/v1",
    "apiKey": "",
    "model": "google/gemini-2.5-flash",
    "fallbackModel": ""
  }
}
EOF
	chown "root:$CHAT_GROUP" "$CONFIG_DIR/chat-config.json"
	chmod 0640 "$CONFIG_DIR/chat-config.json"
fi

install -d -o root -g root -m 0755 "${HESTIA_ROOT}/web/mcp" "${HESTIA_ROOT}/web/hestia-ai" "${HESTIA_ROOT}/web/js/custom_scripts"
install -o root -g root -m 0755 "$REPO_ROOT/panel/bin/v-hestia-ai-token" "${HESTIA_ROOT}/bin/v-hestia-ai-token"
install -o root -g root -m 0755 "$REPO_ROOT/panel/bin/v-hestia-ai-chat" "${HESTIA_ROOT}/bin/v-hestia-ai-chat"
install -o root -g root -m 0644 "$REPO_ROOT/panel/web/mcp/index.php" "${HESTIA_ROOT}/web/mcp/index.php"
install -o root -g root -m 0644 "$REPO_ROOT/panel/web/hestia-ai/tokens.php" "${HESTIA_ROOT}/web/hestia-ai/tokens.php"
install -o root -g root -m 0644 "$REPO_ROOT/panel/web/hestia-ai/chat.php" "${HESTIA_ROOT}/web/hestia-ai/chat.php"
install -o root -g root -m 0644 "$REPO_ROOT/panel/web/js/custom_scripts/hestia-ai.js" "${HESTIA_ROOT}/web/js/custom_scripts/hestia-ai.js"
install -o root -g root -m 0644 "$REPO_ROOT/systemd/hestia-ai-chat.service" /etc/systemd/system/hestia-ai-chat.service

systemctl daemon-reload
systemctl enable --now hestia-ai-chat.service
echo "Installed hestiacp-ai. Ensure hestiacp-mcp.service passes --session-key-file ${MCP_CONFIG_DIR}/session-hmac.key, then open the AI button in HestiaCP -> Settings."
