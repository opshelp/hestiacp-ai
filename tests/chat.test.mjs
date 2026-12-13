import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, '../src');

const {
  clampMode,
  maskApiKey,
  mintChatTicket,
  normalizeChatConfig,
  resolveUserChatAccess,
  TicketVerifier,
  validateLlmBaseUrl,
  writeChatConfigAtomic,
} = await import(pathToFileURL(path.join(SRC_DIR, 'config.mjs')).href);

const { prepareToolArguments } = await import(pathToFileURL(path.join(SRC_DIR, 'mcp-client.mjs')).href);
const { startChatServer } = await import(pathToFileURL(path.join(SRC_DIR, 'server.mjs')).href);
const { SessionStore } = await import(pathToFileURL(path.join(SRC_DIR, 'store.mjs')).href);

const cleanupFns = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop();
    await fn();
  }
});

function makeTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'hestiacp-ai-test-'));
  cleanupFns.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function parseSse(text) {
  const events = [];
  for (const block of text.split(/\n\n+/)) {
    const lines = block.split('\n').filter(Boolean);
    if (lines.length === 0) continue;
    let event = 'message';
    let data = '';
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (data) {
      try {
        events.push({ event, data: JSON.parse(data) });
      } catch {
        events.push({ event, data });
      }
    }
  }
  return events;
}

async function startMockServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  cleanupFns.push(() => new Promise((resolve) => server.close(resolve)));
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('config validation, SSRF protection, and access policy', () => {
  it('blocks SSRF private/metadata URLs and non-HTTPS remote URLs, permits HTTPS and loopback', () => {
    assert.equal(validateLlmBaseUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
    assert.equal(validateLlmBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
    assert.equal(validateLlmBaseUrl('http://localhost:4000/v1'), 'http://localhost:4000/v1');

    assert.throws(() => validateLlmBaseUrl('http://api.openai.com/v1'), /https/);
    assert.throws(() => validateLlmBaseUrl('https://169.254.169.254/latest'), /SSRF/);
    assert.throws(() => validateLlmBaseUrl('https://10.0.0.1/v1'), /SSRF/);
    assert.throws(() => validateLlmBaseUrl('https://192.168.1.5/v1'), /SSRF/);
    assert.throws(() => validateLlmBaseUrl('file:///etc/passwd'), /https/);
    assert.throws(() => validateLlmBaseUrl('https://user:pass@openrouter.ai/api/v1'), /credentials/);
  });

  it('preserves existing API key when omitted, masks previews, and clamps non-admin user modes', () => {
    const initial = normalizeChatConfig({
      policy: 'allowlist',
      allowlist: ['alice', 'bob', 'ALICE'],
      userMaxMode: 'full',
      defaultUserMode: 'full',
      llm: {
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-v1-secretkey9999',
        model: 'google/gemini-2.5-flash',
      },
    });
    assert.equal(initial.userMaxMode, 'write');
    assert.equal(initial.defaultUserMode, 'write');
    assert.deepEqual(initial.allowlist, ['alice', 'bob']);
    assert.equal(maskApiKey(initial.llm.apiKey), 'sk-or-...9999');

    const updated = normalizeChatConfig({ policy: 'all', llm: { apiKey: '' } }, initial);
    assert.equal(updated.llm.apiKey, 'sk-or-v1-secretkey9999');

    const cleared = normalizeChatConfig({ llm: { clearApiKey: true } }, initial);
    assert.equal(cleared.llm.apiKey, '');

    assert.equal(resolveUserChatAccess(initial, 'alice', 'user').allowed, true);
    assert.equal(resolveUserChatAccess(initial, 'charlie', 'user').allowed, false);
    assert.equal(resolveUserChatAccess(initial, 'admin', 'admin').allowed, true);
    assert.deepEqual(resolveUserChatAccess(initial, 'alice', 'user').allowedModes, ['readonly', 'write']);
    assert.deepEqual(resolveUserChatAccess(initial, 'admin', 'admin').allowedModes, ['readonly', 'write', 'full']);
    assert.equal(clampMode('full', 'readonly'), 'readonly');
  });

  it('supports package-based access control (with optional extra allowlist usernames) and rejects invalid package names', () => {
    const pkgCfg = normalizeChatConfig({
      policy: 'packages',
      allowedPackages: ['pro-plan', 'agency-plan', 'AGENCY-PLAN'],
      allowlist: ['vipuser'],
      userMaxMode: 'write',
      defaultUserMode: 'write',
      llm: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-v1-key123456', model: 'google/gemini-2.5-flash' },
    });
    assert.deepEqual(pkgCfg.allowedPackages, ['pro-plan', 'agency-plan']);
    assert.equal(resolveUserChatAccess(pkgCfg, 'alice', 'user', 'agency-plan').allowed, true);
    assert.equal(resolveUserChatAccess(pkgCfg, 'alice', 'user', 'PRO-PLAN').allowed, true);
    assert.equal(resolveUserChatAccess(pkgCfg, 'bob', 'user', 'default').allowed, false);
    assert.equal(resolveUserChatAccess(pkgCfg, 'bob', 'user', '').allowed, false);
    assert.equal(resolveUserChatAccess(pkgCfg, 'vipuser', 'user', 'default').allowed, true);
    assert.equal(resolveUserChatAccess(pkgCfg, 'admin', 'admin', 'system').allowed, true);
    assert.equal(resolveUserChatAccess(pkgCfg, 'alice', 'user', 'agency-plan').defaultMode, 'write');

    assert.throws(
      () => normalizeChatConfig({ policy: 'packages', allowedPackages: ['bad/../pkg'] }),
      /Invalid package name/,
    );
  });

  it('strips LLM confirm=true unless allowConfirm=true and defaults user for non-admin tools', () => {
    const stripped = prepareToolArguments(
      'hestia_web',
      { action: 'delete', domain: 'alice.example', confirm: true },
      { user: 'alice', role: 'user', allowConfirm: false },
    );
    assert.equal(stripped.confirm, false);
    assert.equal(stripped.user, 'alice');

    const approved = prepareToolArguments(
      'hestia_web',
      { action: 'delete', domain: 'alice.example', user: 'alice' },
      { user: 'alice', role: 'user', allowConfirm: true },
    );
    assert.equal(approved.confirm, true);
  });
});

describe('IPC tickets and cli-admin helper', () => {
  it('mints/verifies tickets, rejects tampering/expiry, and supports save/get settings via stdin', () => {
    const dir = makeTempDir();
    const ipcKeyFile = path.join(dir, 'ipc.key');
    const configFile = path.join(dir, 'chat-config.json');
    writeFileSync(ipcKeyFile, 'k'.repeat(64) + '\n', { mode: 0o600 });

    const nowMs = 1_800_000_000_000;
    const ticket = mintChatTicket({
      ipcKeyFile,
      user: 'alice',
      role: 'user',
      mode: 'full',
      pkg: 'agency-plan',
      ttlSeconds: 60,
      nowMs,
    });
    const verifier = new TicketVerifier(ipcKeyFile);
    const verified = verifier.verify(ticket, nowMs + 5_000);
    assert.equal(verified?.user, 'alice');
    assert.equal(verified?.role, 'user');
    assert.equal(verified?.mode, 'write');
    assert.equal(verified?.pkg, 'agency-plan');
    assert.equal(verifier.verify(ticket, nowMs + 65_000), undefined);
    assert.equal(verifier.verify(`${ticket.slice(0, -3)}ZZZ`, nowMs + 5_000), undefined);

    const packagesDir = path.join(dir, 'packages');
    mkdirSync(packagesDir, { recursive: true });
    writeFileSync(path.join(packagesDir, 'agency-plan.pkg'), '');
    writeFileSync(path.join(packagesDir, 'default.pkg'), '');
    writeFileSync(path.join(packagesDir, 'starter-plan.pkg'), '');
    writeFileSync(path.join(packagesDir, 'system.pkg'), '');

    const cliPath = path.join(SRC_DIR, 'cli-admin.mjs');
    const saveOut = JSON.parse(
      execFileSync(process.execPath, [cliPath, 'save-settings', '--config', configFile, '--packages-dir', packagesDir], {
        input: JSON.stringify({
          policy: 'packages',
          allowedPackages: ['agency-plan'],
          userMaxMode: 'write',
          defaultUserMode: 'write',
          llm: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-test-12345678', model: 'openai/gpt-4o-mini' },
        }),
        encoding: 'utf8',
      }),
    );
    assert.equal(saveOut.ok, true);
    assert.equal(saveOut.settings.policy, 'packages');
    assert.deepEqual(saveOut.settings.allowedPackages, ['agency-plan']);
    assert.deepEqual(saveOut.availablePackages, ['agency-plan', 'default', 'starter-plan']);
    assert.equal(saveOut.settings.llm.hasApiKey, true);
    assert.equal(saveOut.settings.llm.apiKeyHint, 'sk-or-...5678');
    assert.equal('apiKey' in saveOut.settings.llm, false);

    const allowedStatus = JSON.parse(
      execFileSync(
        process.execPath,
        [cliPath, 'status', '--config', configFile, '--user', 'alice', '--role', 'user', '--package', 'agency-plan'],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(allowedStatus.allowed, true);
    assert.equal(allowedStatus.userPackage, 'agency-plan');
    assert.equal(allowedStatus.defaultMode, 'write');

    const deniedStatus = JSON.parse(
      execFileSync(
        process.execPath,
        [cliPath, 'status', '--config', configFile, '--user', 'bob', '--role', 'user', '--package', 'default'],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(deniedStatus.allowed, false);

    const minted = JSON.parse(
      execFileSync(
        process.execPath,
        [
          cliPath,
          'mint-ticket',
          '--config',
          configFile,
          '--ipc-key',
          ipcKeyFile,
          '--user',
          'alice',
          '--role',
          'user',
          '--package',
          'agency-plan',
          '--mode',
          'write',
        ],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(minted.ok, true);
    assert.equal(verifier.verify(minted.chatTicket)?.pkg, 'agency-plan');
  });

  it('sync-panel.sh restores wiped panel glue inside HESTIA_ROOT without touching config', () => {
    const dir = makeTempDir();
    const fakeHestia = path.join(dir, 'hestia');
    mkdirSync(path.join(fakeHestia, 'conf'), { recursive: true });
    writeFileSync(path.join(fakeHestia, 'conf', 'hestia.conf'), "THEME='default'\n");

    const syncScript = path.resolve(__dirname, '../scripts/sync-panel.sh');
    const env = {
      ...process.env,
      HESTIA_ROOT: fakeHestia,
      HESTIA_AI_INSTALL_DIR: path.resolve(__dirname, '..'),
      HESTIA_AI_CONFIG_DIR: path.join(dir, 'etc-ai'),
      HESTIA_MCP_CONFIG_DIR: path.join(dir, 'etc-mcp'),
      HESTIA_AI_SYNC_SKIP_SYSTEMD: '1',
    };

    execFileSync('bash', ['-n', syncScript], { env });
    execFileSync('bash', [syncScript], { env });
    assert.equal(existsSync(path.join(fakeHestia, 'bin', 'v-hestia-ai-chat')), true);
    assert.equal(existsSync(path.join(fakeHestia, 'web', 'js', 'custom_scripts', 'hestia-ai.js')), true);
    assert.equal(existsSync(path.join(fakeHestia, 'web', 'mcp', 'index.php')), true);

    // Simulate a HestiaCP upgrade wiping or clobbering panel glue, then run sync-panel.sh
    rmSync(path.join(fakeHestia, 'web', 'js', 'custom_scripts', 'hestia-ai.js'));
    writeFileSync(path.join(fakeHestia, 'bin', 'v-hestia-ai-chat'), 'corrupted');
    execFileSync('bash', [syncScript], { env });
    assert.equal(existsSync(path.join(fakeHestia, 'web', 'js', 'custom_scripts', 'hestia-ai.js')), true);
    assert.ok(readFileSync(path.join(fakeHestia, 'bin', 'v-hestia-ai-chat'), 'utf8').includes('USER_PACKAGE'));
  });
});

describe('End-to-end MCP chat broker', () => {
  it('streams tool calls, blocks self-confirm, gates destructive commands behind approval, and isolates users', async () => {
    const dir = makeTempDir();
    const ipcKeyFile = path.join(dir, 'ipc.key');
    const configFile = path.join(dir, 'chat-config.json');
    const dataDir = path.join(dir, 'data');
    writeFileSync(ipcKeyFile, 'z'.repeat(64) + '\n', { mode: 0o600 });

    const executedMcpCalls = [];
    const mockMcp = await startMockServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const rpc = JSON.parse(body);
      const auth = req.headers.authorization || '';
      if (!auth.startsWith('Bearer hms_')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: -32001, message: 'Unauthorized' } }));
        return;
      }

      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'hestia_web',
                  description: 'Manage HestiaCP Web Domains',
                  inputSchema: {
                    $schema: 'https://json-schema.org/draft/2020-12/schema',
                    type: 'object',
                    properties: {
                      action: { type: 'string' },
                      user: { type: 'string' },
                      domain: { type: 'string' },
                      confirm: { type: 'boolean' },
                    },
                    required: ['action'],
                  },
                },
              ],
            },
          }),
        );
        return;
      }

      if (rpc.method === 'tools/call') {
        const { name, arguments: args } = rpc.params;
        executedMcpCalls.push({ name, args });

        if (args.action === 'list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      ok: true,
                      command: 'v-list-web-domains',
                      data: { 'alice.example': { SSL: 'yes' } },
                    }),
                  },
                ],
                isError: false,
              },
            }),
          );
          return;
        }

        if (args.action === 'delete') {
          if (args.confirm !== true) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: rpc.id,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        ok: false,
                        command: 'v-delete-web-domain',
                        risk: 'destructive',
                        requiresConfirm: true,
                        preview: 'sudo -n /usr/local/hestia/bin/v-delete-web-domain admin old.example',
                        error: 'Confirmation required.',
                      }),
                    },
                  ],
                  isError: true,
                },
              }),
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ ok: true, command: 'v-delete-web-domain', output: 'OK' }),
                  },
                ],
                isError: false,
              },
            }),
          );
          return;
        }
      }
      res.writeHead(400);
      res.end('{}');
    });

    const mockLlm = await startMockServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);

      if (payload.stream === false) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
        return;
      }

      const lastUser = [...payload.messages].reverse().find((m) => m.role === 'user')?.content || '';
      if (lastUser.includes('TRIGGER_FALLBACK') && payload.model === 'primary-model') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Primary overloaded' } }));
        return;
      }

      const lastMsg = payload.messages[payload.messages.length - 1];
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });

      if (lastUser.includes('TRIGGER_FALLBACK')) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Served by fallback!' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (lastUser.includes('Delete old.example') && lastMsg.role === 'user') {
        const args = JSON.stringify({ action: 'delete', user: 'admin', domain: 'old.example', confirm: true });
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: 'call_del_1', type: 'function', function: { name: 'hestia_web', arguments: args } }],
                },
              },
            ],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (lastMsg.role === 'user') {
        const args = JSON.stringify({ action: 'list' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Checking your domains:' } }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: 'call_list_1', type: 'function', function: { name: 'hestia_web', arguments: args } }],
                },
              },
            ],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      const replyText = lastMsg.content.includes('v-delete-web-domain')
        ? 'Deleted old.example cleanly.'
        : 'Found alice.example with SSL enabled.';
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: replyText } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });

    writeChatConfigAtomic(
      configFile,
      normalizeChatConfig({
        policy: 'allowlist',
        allowlist: ['alice'],
        userMaxMode: 'write',
        adminMaxMode: 'full',
        rateLimitPerHour: 3,
        llm: {
          baseUrl: mockLlm.url,
          apiKey: '',
          model: 'primary-model',
          fallbackModel: 'backup-model',
        },
      }),
    );

    const chatServer = await startChatServer({
      host: '127.0.0.1',
      port: 0,
      configFile,
      ipcKeyFile,
      dataDir,
      mcpUrl: `${mockMcp.url}/mcp`,
    });
    cleanupFns.push(() => chatServer.close());

    const base = `http://127.0.0.1:${chatServer.port}`;
    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal((await healthRes.json()).service, 'hestiacp-ai');

    const adminTicket = mintChatTicket({ ipcKeyFile, user: 'admin', role: 'admin', mode: 'full' });
    const aliceTicket = mintChatTicket({ ipcKeyFile, user: 'alice', role: 'user', mode: 'write' });
    const bobTicket = mintChatTicket({ ipcKeyFile, user: 'bob', role: 'user', mode: 'readonly' });

    assert.equal((await fetch(`${base}/api/sessions`)).status, 401);
    assert.equal((await fetch(`${base}/api/sessions`, { headers: { 'X-Chat-Ticket': bobTicket } })).status, 403);

    const aliceTest = await fetch(`${base}/api/test-llm`, {
      method: 'POST',
      headers: { 'X-Chat-Ticket': aliceTicket, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(aliceTest.status, 403);

    const adminTest = await fetch(`${base}/api/test-llm`, {
      method: 'POST',
      headers: { 'X-Chat-Ticket': adminTicket, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(adminTest.status, 200);

    const chatRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Chat-Ticket': aliceTicket,
        'X-MCP-Token': 'hms_dummy_session_token',
      },
      body: JSON.stringify({ message: 'List my domains' }),
    });
    assert.equal(chatRes.status, 200);
    const events = parseSse(await chatRes.text());
    const sid = events.find((e) => e.event === 'session')?.data?.sessionId;
    assert.ok(sid);
    // Intermediate narration on the tool-calling step must emit step_reset so UI & saved history keep only the clean final answer.
    const resetIdx = events.findIndex((e) => e.event === 'step_reset');
    assert.ok(resetIdx >= 0, 'expected step_reset event after tool-call step narration');
    const finalVisibleText = events
      .slice(resetIdx + 1)
      .filter((e) => e.event === 'delta')
      .map((e) => e.data.content)
      .join('');
    assert.equal(finalVisibleText, 'Found alice.example with SSL enabled.');
    const savedSessionRes = await fetch(`${base}/api/sessions/${sid}`, {
      headers: { 'X-Chat-Ticket': aliceTicket },
    });
    assert.equal(savedSessionRes.status, 200);
    const savedSession = (await savedSessionRes.json()).session;
    assert.equal(savedSession.messages[1].content, 'Found alice.example with SSL enabled.');
    assert.equal(executedMcpCalls[0].args.user, 'alice');

    assert.equal(
      (await fetch(`${base}/api/sessions/${sid}`, { headers: { 'X-Chat-Ticket': adminTicket } })).status,
      404,
    );

    const delRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Chat-Ticket': adminTicket,
        'X-MCP-Token': 'hms_dummy_admin_token',
      },
      body: JSON.stringify({ message: 'Delete old.example' }),
    });
    const delEvents = parseSse(await delRes.text());
    const confirmEv = delEvents.find((e) => e.event === 'confirm_required');
    assert.ok(confirmEv);
    assert.equal(executedMcpCalls[executedMcpCalls.length - 1].args.confirm, false);

    // Cross-user theft refused
    const steal = await fetch(`${base}/api/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Chat-Ticket': aliceTicket, 'X-MCP-Token': 'hms_a' },
      body: JSON.stringify({ approvalId: confirmEv.data.approvalId, sessionId: confirmEv.data.sessionId, approve: true }),
    });
    assert.equal(steal.status, 404);

    // Legitimate approve executes once
    const approveRes = await fetch(`${base}/api/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Chat-Ticket': adminTicket, 'X-MCP-Token': 'hms_admin' },
      body: JSON.stringify({ approvalId: confirmEv.data.approvalId, sessionId: confirmEv.data.sessionId, approve: true }),
    });
    assert.equal(approveRes.status, 200);
    const approveEvents = parseSse(await approveRes.text());
    assert.equal(executedMcpCalls[executedMcpCalls.length - 1].args.confirm, true);
    assert.equal(
      approveEvents.filter((e) => e.event === 'delta').map((e) => e.data.content).join(''),
      'Deleted old.example cleanly.',
    );

    // Replay rejected
    const replay = await fetch(`${base}/api/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Chat-Ticket': adminTicket, 'X-MCP-Token': 'hms_admin' },
      body: JSON.stringify({ approvalId: confirmEv.data.approvalId, sessionId: confirmEv.data.sessionId, approve: true }),
    });
    assert.equal(replay.status, 404);

    // Fallback model on 503
    const fbRes = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Chat-Ticket': aliceTicket, 'X-MCP-Token': 'hms_a' },
      body: JSON.stringify({ message: 'TRIGGER_FALLBACK test' }),
    });
    assert.equal(
      parseSse(await fbRes.text()).filter((e) => e.event === 'delta').map((e) => e.data.content).join(''),
      'Served by fallback!',
    );

    // Rate limit (3/hr)
    const third = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Chat-Ticket': aliceTicket, 'X-MCP-Token': 'hms_a' },
      body: JSON.stringify({ message: 'TRIGGER_FALLBACK third' }),
    });
    assert.equal(third.status, 200);
    await third.text();

    const fourth = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Chat-Ticket': aliceTicket, 'X-MCP-Token': 'hms_a' },
      body: JSON.stringify({ message: 'TRIGGER_FALLBACK fourth' }),
    });
    // Verify live broker honors package-based policy using HMAC-signed ticket.pkg
    writeChatConfigAtomic(
      configFile,
      normalizeChatConfig({
        policy: 'packages',
        allowedPackages: ['agency-plan'],
        userMaxMode: 'write',
        defaultUserMode: 'write',
        rateLimitPerHour: 10,
        llm: { baseUrl: mockLlm.url, model: 'primary-model' },
      }),
    );
    const pkgAllowedTicket = mintChatTicket({
      ipcKeyFile,
      user: 'charlie',
      role: 'user',
      mode: 'write',
      pkg: 'agency-plan',
    });
    const pkgDeniedTicket = mintChatTicket({
      ipcKeyFile,
      user: 'dave',
      role: 'user',
      mode: 'readonly',
      pkg: 'default',
    });
    assert.equal(
      (await fetch(`${base}/api/sessions`, { headers: { 'X-Chat-Ticket': pkgAllowedTicket } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${base}/api/sessions`, { headers: { 'X-Chat-Ticket': pkgDeniedTicket } })).status,
      403,
    );
  });

  it('prunes per-user sessions cleanly beyond the 25-session cap', () => {
    const dir = makeTempDir();
    const store = new SessionStore(dir);
    for (let i = 0; i < 28; i += 1) {
      store.create('alice', `Session ${i}`);
    }
    assert.equal(store.list('alice', Infinity).length, 25);
  });

  it('refuses to bind to non-loopback address', async () => {
    const dir = makeTempDir();
    await assert.rejects(
      () =>
        startChatServer({
          host: '0.0.0.0',
          port: 0,
          configFile: path.join(dir, 'chat-config.json'),
          ipcKeyFile: path.join(dir, 'ipc.key'),
          dataDir: path.join(dir, 'data'),
        }),
      /non-loopback/,
    );
  });

  const siblingMcpDist = path.resolve(__dirname, '../../hestiacp-mcp/dist/http.js');
  if (existsSync(siblingMcpDist)) {
    it('wires end-to-end against real sibling hestiacp-mcp Streamable HTTP server with hms_ tokens', async () => {
      const { startHttpMcpServer } = await import(pathToFileURL(siblingMcpDist).href);
      const { mintSessionToken } = await import(
        pathToFileURL(path.resolve(__dirname, '../../hestiacp-mcp/dist/tokens.js')).href
      );

      const dir = makeTempDir();
      const tokensFile = path.join(dir, 'tokens.json');
      const sessionKeyFile = path.join(dir, 'session-hmac.key');
      const ipcKeyFile = path.join(dir, 'ipc.key');
      const configFile = path.join(dir, 'chat-config.json');
      const dataDir = path.join(dir, 'data');
      writeFileSync(tokensFile, JSON.stringify({ version: 1, tokens: [] }));
      writeFileSync(sessionKeyFile, 's'.repeat(64) + '\n', { mode: 0o600 });
      writeFileSync(ipcKeyFile, 'i'.repeat(64) + '\n', { mode: 0o600 });

      const mcpCfg = {
        source: 'real-wire-test',
        defaultServer: 'local',
        servers: new Map([
          [
            'local',
            {
              id: 'local',
              transport: 'local',
              useSudo: true,
              binDir: '/usr/local/hestia/bin',
              mode: 'full',
              protectAdmin: true,
              allowSystemCommands: true,
              timeoutMs: 30_000,
              longRunningTimeoutMs: 120_000,
              maxOutputBytes: 1_048_576,
            },
          ],
        ]),
      };

      const mcpServer = await startHttpMcpServer(mcpCfg, {
        host: '127.0.0.1',
        port: 0,
        endpointPath: '/mcp',
        tokensFile,
        sessionKeyFile,
        transportExecutor: async () => ({
          exitCode: 0,
          stdout: JSON.stringify({ 'real.example.org': { IP: '203.0.113.5' } }),
          stderr: '',
          truncated: false,
          durationMs: 1,
        }),
      });
      cleanupFns.push(() => mcpServer.close());

      const mockLlm = await startMockServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        const payload = JSON.parse(body);
        const lastMsg = payload.messages[payload.messages.length - 1];
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        if (lastMsg.role === 'user') {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_real_1',
                        type: 'function',
                        function: { name: 'hestia_web', arguments: JSON.stringify({ action: 'list' }) },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        const ok = lastMsg.content.includes('real.example.org');
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: ok ? 'REAL_MCP_OK' : 'FAIL' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });

      writeChatConfigAtomic(
        configFile,
        normalizeChatConfig({
          policy: 'all',
          userMaxMode: 'readonly',
          llm: { baseUrl: mockLlm.url, model: 'test-model' },
        }),
      );

      const chatServer = await startChatServer({
        host: '127.0.0.1',
        port: 0,
        configFile,
        ipcKeyFile,
        dataDir,
        mcpUrl: `http://127.0.0.1:${mcpServer.port}/mcp`,
      });
      cleanupFns.push(() => chatServer.close());

      const ticket = mintChatTicket({ ipcKeyFile, user: 'alice', role: 'user', mode: 'readonly' });
      const { token: mcpToken } = mintSessionToken({
        sessionKeyFile,
        user: 'alice',
        role: 'user',
        mode: 'readonly',
      });

      const res = await fetch(`http://127.0.0.1:${chatServer.port}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Chat-Ticket': ticket,
          'X-MCP-Token': mcpToken,
        },
        body: JSON.stringify({ message: 'Check my web domains' }),
      });
      assert.equal(res.status, 200);
      assert.equal(
        parseSse(await res.text()).filter((e) => e.event === 'delta').map((e) => e.data.content).join(''),
        'REAL_MCP_OK',
      );
    });
  }
});
