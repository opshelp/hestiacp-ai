#!/usr/bin/env bash
# Idempotent reconciler for hestiacp-ai panel files, permissions, sudoers, and services.
# Safe to run standalone or automatically from HestiaCP's official post-upgrade hooks
# (/etc/hestiacp/hooks/post_install.sh, nginx/post_install.sh, php/post_install.sh).
# Never overwrites /etc/hestia-ai/chat-config.json, /etc/hestia-ai/panel.json,
# /etc/hestia-ai/ipc.key, or /etc/hestiacp-mcp/{servers.json,tokens.json,session-hmac.key}.
set -euo pipefail

if [ -r /etc/hestia-ai/env ]; then
	# shellcheck disable=SC1091
	source /etc/hestia-ai/env
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AI_DIR="${HESTIA_AI_INSTALL_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
HESTIA_ROOT="${HESTIA_ROOT:-/usr/local/hestia}"
AI_CONFIG_DIR="${HESTIA_AI_CONFIG_DIR:-/etc/hestia-ai}"
MCP_CONFIG_DIR="${HESTIA_MCP_CONFIG_DIR:-/etc/hestiacp-mcp}"
MCP_ENTRY="${HESTIA_AI_MCP_ENTRY:-/opt/hestiacp-mcp/dist/index.js}"
NODE_BIN="${HESTIA_AI_NODE_BIN:-/usr/bin/node}"
MCP_USER="${HESTIA_AI_MCP_USER:-hestia-mcp}"
MCP_GROUP="${HESTIA_AI_MCP_GROUP:-hestia-mcp}"
MCP_MODE="${HESTIA_AI_MCP_MODE:-full}"
CHAT_GROUP="${HESTIA_AI_CHAT_GROUP:-hestia-chat}"

if [ ! -f "${HESTIA_ROOT}/conf/hestia.conf" ]; then
	exit 0
fi

sync_file() {
	local src="$1"
	local dest="$2"
	local mode="$3"
	if [ ! -f "$src" ]; then
		return 0
	fi
	mkdir -p "$(dirname "$dest")"
	if [ ! -f "$dest" ] || ! cmp -s "$src" "$dest"; then
		if [ "$(id -u)" -eq 0 ]; then
			install -o root -g root -m "$mode" "$src" "$dest"
		else
			install -m "$mode" "$src" "$dest"
		fi
	else
		chmod "$mode" "$dest"
		if [ "$(id -u)" -eq 0 ]; then
			chown root:root "$dest"
		fi
	fi
}

mkdir -p \
	"${HESTIA_ROOT}/bin" \
	"${HESTIA_ROOT}/web/mcp" \
	"${HESTIA_ROOT}/web/hestia-ai" \
	"${HESTIA_ROOT}/web/js/custom_scripts"

sync_file "${AI_DIR}/panel/bin/v-hestia-ai-token" "${HESTIA_ROOT}/bin/v-hestia-ai-token" 0755
sync_file "${AI_DIR}/panel/bin/v-hestia-ai-chat" "${HESTIA_ROOT}/bin/v-hestia-ai-chat" 0755
sync_file "${AI_DIR}/panel/web/mcp/index.php" "${HESTIA_ROOT}/web/mcp/index.php" 0644
sync_file "${AI_DIR}/panel/web/hestia-ai/tokens.php" "${HESTIA_ROOT}/web/hestia-ai/tokens.php" 0644
sync_file "${AI_DIR}/panel/web/hestia-ai/chat.php" "${HESTIA_ROOT}/web/hestia-ai/chat.php" 0644
sync_file "${AI_DIR}/panel/web/js/custom_scripts/hestia-ai.js" "${HESTIA_ROOT}/web/js/custom_scripts/hestia-ai.js" 0644

if [ "$(id -u)" -eq 0 ]; then
	if [ -d "$MCP_CONFIG_DIR" ] && getent group "$MCP_GROUP" >/dev/null 2>&1; then
		chown "root:${MCP_GROUP}" "$MCP_CONFIG_DIR"
		chmod 2750 "$MCP_CONFIG_DIR"
		for f in servers.json tokens.json session-hmac.key; do
			if [ -f "${MCP_CONFIG_DIR}/${f}" ]; then
				chown "root:${MCP_GROUP}" "${MCP_CONFIG_DIR}/${f}"
				chmod 0640 "${MCP_CONFIG_DIR}/${f}"
			fi
		done
	fi

	if [ -d "$AI_CONFIG_DIR" ]; then
		chown root:root "$AI_CONFIG_DIR"
		chmod 0755 "$AI_CONFIG_DIR"
		[ -f "${AI_CONFIG_DIR}/panel.json" ] && chown root:root "${AI_CONFIG_DIR}/panel.json" && chmod 0644 "${AI_CONFIG_DIR}/panel.json"
		[ -f "${AI_CONFIG_DIR}/env" ] && chown root:root "${AI_CONFIG_DIR}/env" && chmod 0640 "${AI_CONFIG_DIR}/env"
		if getent group "$CHAT_GROUP" >/dev/null 2>&1; then
			for f in chat-config.json ipc.key; do
				if [ -f "${AI_CONFIG_DIR}/${f}" ]; then
					chown "root:${CHAT_GROUP}" "${AI_CONFIG_DIR}/${f}"
					chmod 0640 "${AI_CONFIG_DIR}/${f}"
				fi
			done
		fi
	fi

	if [ "${HESTIA_AI_SYNC_SKIP_SYSTEMD:-0}" != "1" ]; then
		if [ ! -f /etc/sudoers.d/hestiacp-mcp ] && [ -f "$MCP_ENTRY" ] && [ -x "$NODE_BIN" ] && [ -x /usr/sbin/visudo ]; then
			tmpfile=$(mktemp /tmp/hestiacp-mcp-sudoers.XXXXXX)
			trap 'rm -f "$tmpfile"' EXIT
			"$NODE_BIN" "$MCP_ENTRY" --print-sudoers --user "$MCP_USER" --mode "$MCP_MODE" > "$tmpfile"
			/usr/sbin/visudo -cf "$tmpfile" >/dev/null
			install -o root -g root -m 0440 "$tmpfile" /etc/sudoers.d/hestiacp-mcp
		fi

		if command -v systemctl >/dev/null 2>&1; then
			for svc in hestiacp-mcp.service hestia-ai-chat.service; do
				if systemctl is-enabled "$svc" >/dev/null 2>&1 && ! systemctl is-active "$svc" >/dev/null 2>&1; then
					systemctl start "$svc" || true
				fi
			done
		fi
	fi
fi
