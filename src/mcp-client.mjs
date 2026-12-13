// Stateless Streamable HTTP MCP client talking directly to loopback hestiacp-mcp.
// Zero third-party dependencies; dynamically discovers all MCP tools and enforces
// human-only confirmation stripping on destructive/system commands.

const MAX_TOOL_OUTPUT_CHARS = 28_000;
const MCP_REQUEST_TIMEOUT_MS = 125_000;

const USER_SCOPED_TOOLS = new Set([
  'hestia_web',
  'hestia_dns',
  'hestia_mail',
  'hestia_databases',
  'hestia_backups',
  'hestia_cron',
  'hestia_users',
]);

function sanitizeSchemaForOpenAI(schema) {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} };
  }
  if (Array.isArray(schema)) {
    return schema.map((item) => sanitizeSchemaForOpenAI(item));
  }
  const out = {};
  for (const [key, val] of Object.entries(schema)) {
    if (key === '$schema' || key === 'additionalProperties' || key === '$defs' || key === 'definitions') {
      continue;
    }
    if (key === 'properties' && val && typeof val === 'object' && !Array.isArray(val)) {
      const props = {};
      for (const [pKey, pVal] of Object.entries(val)) {
        props[pKey] = sanitizeSchemaForOpenAI(pVal);
      }
      out.properties = props;
      continue;
    }
    if (key === 'items' && val && typeof val === 'object') {
      out.items = sanitizeSchemaForOpenAI(val);
      continue;
    }
    if ((key === 'anyOf' || key === 'oneOf' || key === 'allOf') && Array.isArray(val)) {
      out[key] = val.map((item) => sanitizeSchemaForOpenAI(item));
      continue;
    }
    out[key] = val;
  }
  if (!out.type && out.properties) {
    out.type = 'object';
  }
  return out;
}

async function mcpJsonRpc(mcpUrl, bearerToken, method, params, signal) {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(new Error('MCP request timed out')), MCP_REQUEST_TIMEOUT_MS);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const res = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now() + Math.floor(Math.random() * 1000),
        method,
        params,
      }),
      signal: combinedSignal,
    });

    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`MCP server returned HTTP ${res.status}: ${text.slice(0, 300)}`);
    }

    let payload;
    if (contentType.includes('text/event-stream')) {
      const dataLines = text
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .filter(Boolean);
      const lastData = dataLines[dataLines.length - 1];
      if (!lastData) {
        throw new Error('Empty SSE response from MCP server.');
      }
      payload = JSON.parse(lastData);
    } else {
      payload = JSON.parse(text);
    }

    if (payload.error) {
      throw new Error(payload.error.message || `MCP JSON-RPC error (${payload.error.code})`);
    }
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

export async function listMcpTools(mcpUrl, bearerToken, { signal } = {}) {
  const result = await mcpJsonRpc(mcpUrl, bearerToken, 'tools/list', {}, signal);
  const rawTools = Array.isArray(result?.tools) ? result.tools : [];
  // Panel chat always targets the single local HestiaCP server ("local"), so omit hestia_servers.
  const filtered = rawTools.filter((t) => t.name !== 'hestia_servers');

  return filtered.map((tool) => ({
    name: tool.name,
    description: tool.description || tool.title || tool.name,
    openaiTool: {
      type: 'function',
      function: {
        name: tool.name,
        description: String(tool.description || tool.title || tool.name).slice(0, 1024),
        parameters: sanitizeSchemaForOpenAI(tool.inputSchema),
      },
    },
  }));
}

export function prepareToolArguments(toolName, rawArgs, { user, role, allowConfirm = false }) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {};

  // Critical safety rule: LLMs can NEVER self-confirm destructive/system commands.
  // Only an explicit human click on /api/approve sets allowConfirm=true.
  if (allowConfirm) {
    args.confirm = true;
  } else if ('confirm' in args) {
    args.confirm = false;
  }

  // Convenience default for non-admin sessions (hestiacp-mcp still enforces strict
  // allowedUsers=[user] server-side regardless of what is passed).
  if (role === 'user' && USER_SCOPED_TOOLS.has(toolName) && (args.user === undefined || args.user === '')) {
    args.user = user;
  }

  return args;
}

export async function callMcpTool(
  mcpUrl,
  bearerToken,
  toolName,
  rawArgs,
  { user, role, allowConfirm = false, signal } = {},
) {
  const preparedArgs = prepareToolArguments(toolName, rawArgs, { user, role, allowConfirm });
  const result = await mcpJsonRpc(
    mcpUrl,
    bearerToken,
    'tools/call',
    { name: toolName, arguments: preparedArgs },
    signal,
  );

  const blocks = Array.isArray(result?.content) ? result.content : [];
  const rawText = blocks
    .map((b) => (b && typeof b.text === 'string' ? b.text : JSON.stringify(b)))
    .join('\n');

  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = null;
  }

  const requiresConfirm = Boolean(parsed && parsed.requiresConfirm === true);
  const isError = Boolean(result?.isError || (parsed && parsed.ok === false));

  let llmText = rawText;
  if (llmText.length > MAX_TOOL_OUTPUT_CHARS) {
    llmText =
      llmText.slice(0, MAX_TOOL_OUTPUT_CHARS) +
      `\n\n[Output truncated from ${rawText.length} to ${MAX_TOOL_OUTPUT_CHARS} characters.]`;
  }

  return {
    isError,
    requiresConfirm,
    command: parsed?.command ? String(parsed.command) : undefined,
    risk: parsed?.risk ? String(parsed.risk) : undefined,
    preview: parsed?.preview ? String(parsed.preview) : undefined,
    error: parsed?.error ? String(parsed.error) : undefined,
    parsed,
    text: llmText,
    preparedArgs,
  };
}
