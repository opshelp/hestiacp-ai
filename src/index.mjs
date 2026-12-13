#!/usr/bin/env node
// Entrypoint for hestia-ai-chat.service (loopback-only MCP chat broker for HestiaCP).

import { DEFAULT_CHAT_HOST, DEFAULT_CHAT_PORT, startChatServer } from './server.mjs';

function parseFlag(argv, name) {
  const idx = argv.indexOf(name);
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
  const prefix = `${name}=`;
  const eq = argv.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  const host = parseFlag(argv, '--host') || process.env.HESTIA_AI_CHAT_HOST || DEFAULT_CHAT_HOST;
  const rawPort = parseFlag(argv, '--port') || process.env.HESTIA_AI_CHAT_PORT;
  const port = rawPort ? Number(rawPort) : DEFAULT_CHAT_PORT;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${rawPort}".`);
  }

  const configFile =
    parseFlag(argv, '--config') ||
    process.env.HESTIA_AI_CHAT_CONFIG ||
    '/etc/hestia-ai/chat-config.json';
  const ipcKeyFile =
    parseFlag(argv, '--ipc-key') ||
    process.env.HESTIA_AI_IPC_KEY ||
    '/etc/hestia-ai/ipc.key';
  const dataDir =
    parseFlag(argv, '--data-dir') ||
    process.env.HESTIA_AI_DATA_DIR ||
    '/var/lib/hestia-ai-chat';
  const mcpUrl =
    parseFlag(argv, '--mcp-url') ||
    process.env.HESTIA_AI_MCP_URL ||
    'http://127.0.0.1:8787/mcp';

  const running = await startChatServer({
    host,
    port,
    configFile,
    ipcKeyFile,
    dataDir,
    mcpUrl,
  });

  process.stderr.write(`[hestiacp-ai] Listening on http://${running.host}:${running.port} (MCP: ${mcpUrl})\n`);

  const shutdown = () => {
    running
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  process.stderr.write(`[hestiacp-ai] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
