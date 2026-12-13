#!/usr/bin/env node
// Root-only CLI helper invoked by /usr/local/hestia/bin/v-hestia-ai-chat.
// Keeps the LLM API key, IPC signing key, and MCP session HMAC key out of PHP/hestiaweb.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  clampMode,
  isValidUsername,
  mintChatTicket,
  normalizeChatConfig,
  readChatConfig,
  resolveUserChatAccess,
  toPublicSettings,
  writeChatConfigAtomic,
} from './config.mjs';

function parseFlag(argv, name) {
  const idx = argv.indexOf(name);
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
  const prefix = `${name}=`;
  const eq = argv.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

function outJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function main() {
  const argv = process.argv.slice(2);
  const action = argv[0];
  const configFile = parseFlag(argv, '--config') || '/etc/hestia-ai/chat-config.json';
  const ipcKeyFile = parseFlag(argv, '--ipc-key') || '/etc/hestia-ai/ipc.key';
  const sessionKeyFile = parseFlag(argv, '--session-key') || '/etc/hestiacp-mcp/session-hmac.key';
  const mcpEntry = parseFlag(argv, '--mcp-entry') || '/opt/hestiacp-mcp/dist/index.js';

  if (action === 'status') {
    const user = parseFlag(argv, '--user') || '';
    const role = parseFlag(argv, '--role') === 'admin' ? 'admin' : 'user';
    if (!isValidUsername(user)) throw new Error('Invalid username.');
    const cfg = readChatConfig(configFile);
    const access = resolveUserChatAccess(cfg, user, role);
    outJson({ ok: true, user, role, ...access });
    return;
  }

  if (action === 'get-settings') {
    const cfg = readChatConfig(configFile);
    outJson({ ok: true, settings: toPublicSettings(cfg) });
    return;
  }

  if (action === 'save-settings') {
    const stdinRaw = readFileSync(0, 'utf8');
    const incoming = JSON.parse(stdinRaw);
    const current = readChatConfig(configFile);
    const next = normalizeChatConfig(incoming, current);
    writeChatConfigAtomic(configFile, next);
    outJson({ ok: true, settings: toPublicSettings(next) });
    return;
  }

  if (action === 'mint-ticket') {
    const user = parseFlag(argv, '--user') || '';
    const role = parseFlag(argv, '--role') === 'admin' ? 'admin' : 'user';
    const requestedMode = parseFlag(argv, '--mode') || 'readonly';
    const includeMcp = argv.includes('--with-mcp');
    const adminBypassPolicy = argv.includes('--admin-bypass');
    if (!isValidUsername(user)) throw new Error('Invalid username.');

    const cfg = readChatConfig(configFile);
    const access = resolveUserChatAccess(cfg, user, role);
    if (!access.allowed && !(adminBypassPolicy && role === 'admin')) {
      throw new Error('Inbuilt AI chat is not enabled for this account.');
    }

    const effectiveMode = clampMode(requestedMode, access.maxMode);
    const chatTicket = mintChatTicket({
      ipcKeyFile,
      user,
      role,
      mode: effectiveMode,
      ttlSeconds: 300,
    });

    let mcpToken;
    if (includeMcp) {
      const raw = execFileSync(
        process.execPath,
        [
          mcpEntry,
          '--mint-session-token',
          '--session-key-file',
          sessionKeyFile,
          '--user',
          user,
          '--role',
          role,
          '--mode',
          effectiveMode,
          '--ttl',
          '300',
        ],
        { encoding: 'utf8' },
      );
      const minted = JSON.parse(raw);
      if (!minted?.ok || !minted?.token) {
        throw new Error(minted?.error || 'Failed to mint MCP session token.');
      }
      mcpToken = minted.token;
    }

    outJson({
      ok: true,
      user,
      role,
      mode: effectiveMode,
      chatTicket,
      ...(mcpToken ? { mcpToken } : {}),
    });
    return;
  }

  throw new Error(`Unknown action "${action || ''}".`);
}

try {
  main();
} catch (err) {
  outJson({ ok: false, error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
}
