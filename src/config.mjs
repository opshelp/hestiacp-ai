// HestiaCP AI — Config validation, access policy, and IPC ticket auth.
// Zero third-party dependencies (Node >= 22 built-ins only).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const CHAT_POLICIES = ['disabled', 'admins', 'packages', 'allowlist', 'all'];
export const CHAT_MODES = ['readonly', 'write', 'full'];
export const USERNAME_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,31}$/;
export const PACKAGE_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}$/;

const MODE_RANK = { readonly: 0, write: 1, full: 2 };
const TICKET_PREFIX = 'hct_';
const TICKET_CONTEXT = 'hestiacp-ai-chat-ticket-v1.';
const MIN_KEY_BYTES = 32;
const MAX_TICKET_TTL_SECONDS = 900;

export const DEFAULT_CHAT_CONFIG = Object.freeze({
  version: 1,
  policy: 'admins',
  allowedPackages: [],
  allowlist: [],
  userMaxMode: 'readonly',
  adminMaxMode: 'full',
  defaultUserMode: 'readonly',
  defaultAdminMode: 'readonly',
  rateLimitPerHour: 40,
  maxStepsPerTurn: 10,
  llm: {
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: '',
    model: 'google/gemini-2.5-flash',
    fallbackModel: '',
  },
});

export function clampMode(requested, ceiling) {
  const req = CHAT_MODES.includes(requested) ? requested : 'readonly';
  const cap = CHAT_MODES.includes(ceiling) ? ceiling : 'readonly';
  return MODE_RANK[req] <= MODE_RANK[cap] ? req : cap;
}

export function isValidUsername(user) {
  return typeof user === 'string' && USERNAME_REGEX.test(user) && !user.includes('..');
}

export function isValidPackageName(pkg) {
  return typeof pkg === 'string' && PACKAGE_REGEX.test(pkg) && !pkg.includes('..');
}

function isBlockedPrivateHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === '127.0.0.1' || h === 'localhost' || h === '::1') {
    return false; // Explicitly permitted for local LLM gateways (Ollama/LiteLLM)
  }
  if (h === '0.0.0.0' || h === '::') return true;
  if (h.startsWith('169.254.') || h.startsWith('fe80:')) return true; // Cloud metadata / link-local
  if (h.startsWith('10.') || h.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h.startsWith('fc') || h.startsWith('fd')) return true;
  return false;
}

export function validateLlmBaseUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim().replace(/\/+$/, '') : '';
  if (!trimmed) {
    throw new Error('LLM Base URL is required.');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('LLM Base URL must be a valid URL.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('LLM Base URL must use https:// (or http://localhost / http://127.0.0.1).');
  }
  if (parsed.username || parsed.password) {
    throw new Error('LLM Base URL must not include embedded credentials.');
  }
  if (isBlockedPrivateHost(host)) {
    throw new Error(`LLM Base URL host "${host}" is blocked by SSRF policy.`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function normalizeChatConfig(raw, existingConfig = DEFAULT_CHAT_CONFIG) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const prev = existingConfig && typeof existingConfig === 'object' ? existingConfig : DEFAULT_CHAT_CONFIG;
  const prevLlm = prev.llm && typeof prev.llm === 'object' ? prev.llm : DEFAULT_CHAT_CONFIG.llm;
  const srcLlm = src.llm && typeof src.llm === 'object' ? src.llm : {};

  const policy = CHAT_POLICIES.includes(src.policy) ? src.policy : prev.policy || 'admins';

  const rawPackages = Array.isArray(src.allowedPackages)
    ? src.allowedPackages
    : typeof src.allowedPackages === 'string'
      ? src.allowedPackages.split(/[\s,]+/)
      : prev.allowedPackages || [];
  const allowedPackages = [];
  const seenPackages = new Set();
  for (const item of rawPackages) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    if (!isValidPackageName(clean)) {
      throw new Error(`Invalid package name in allowedPackages: "${clean}".`);
    }
    const lower = clean.toLowerCase();
    if (!seenPackages.has(lower)) {
      seenPackages.add(lower);
      allowedPackages.push(clean);
    }
  }

  const rawAllow = Array.isArray(src.allowlist)
    ? src.allowlist
    : typeof src.allowlist === 'string'
      ? src.allowlist.split(/[\s,]+/)
      : prev.allowlist || [];
  const allowlist = [];
  const seen = new Set();
  for (const item of rawAllow) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    if (!isValidUsername(clean)) {
      throw new Error(`Invalid username in allowlist: "${clean}".`);
    }
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      allowlist.push(clean);
    }
  }

  const userMaxMode = clampMode(src.userMaxMode ?? prev.userMaxMode ?? 'readonly', 'write');
  const adminMaxMode = clampMode(src.adminMaxMode ?? prev.adminMaxMode ?? 'full', 'full');
  const defaultUserMode = clampMode(src.defaultUserMode ?? prev.defaultUserMode ?? 'readonly', userMaxMode);
  const defaultAdminMode = clampMode(src.defaultAdminMode ?? prev.defaultAdminMode ?? 'readonly', adminMaxMode);

  const rawRate = src.rateLimitPerHour ?? prev.rateLimitPerHour ?? 40;
  const rateLimitPerHour = Math.max(1, Math.min(500, Math.trunc(Number(rawRate) || 40)));

  const rawSteps = src.maxStepsPerTurn ?? prev.maxStepsPerTurn ?? 10;
  const maxStepsPerTurn = Math.max(1, Math.min(20, Math.trunc(Number(rawSteps) || 10)));

  const baseUrl = validateLlmBaseUrl(srcLlm.baseUrl ?? prevLlm.baseUrl ?? DEFAULT_CHAT_CONFIG.llm.baseUrl);
  const model = String(srcLlm.model ?? prevLlm.model ?? DEFAULT_CHAT_CONFIG.llm.model).trim();
  if (!model || model.length > 160 || /[\x00-\x1f\x7f]/.test(model)) {
    throw new Error('LLM model must be a non-empty string (max 160 chars).');
  }
  const fallbackModel = String(srcLlm.fallbackModel ?? prevLlm.fallbackModel ?? '').trim();
  if (fallbackModel.length > 160 || /[\x00-\x1f\x7f]/.test(fallbackModel)) {
    throw new Error('Fallback model is invalid (max 160 chars).');
  }

  let apiKey = String(prevLlm.apiKey ?? '');
  if (srcLlm.clearApiKey === true) {
    apiKey = '';
  } else if (typeof srcLlm.apiKey === 'string' && srcLlm.apiKey.trim() !== '') {
    const candidate = srcLlm.apiKey.trim();
    if (candidate.length > 512 || /[\x00-\x1f\x7f]/.test(candidate)) {
      throw new Error('API key contains invalid characters or exceeds 512 characters.');
    }
    apiKey = candidate;
  }

  return {
    version: 1,
    policy,
    allowedPackages,
    allowlist,
    userMaxMode,
    adminMaxMode,
    defaultUserMode,
    defaultAdminMode,
    rateLimitPerHour,
    maxStepsPerTurn,
    llm: {
      baseUrl,
      apiKey,
      model,
      fallbackModel,
    },
  };
}

export function maskApiKey(apiKey) {
  const s = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

export function toPublicSettings(config) {
  return {
    policy: config.policy,
    allowedPackages: [...(config.allowedPackages || [])],
    allowlist: [...config.allowlist],
    userMaxMode: config.userMaxMode,
    adminMaxMode: config.adminMaxMode,
    defaultUserMode: config.defaultUserMode,
    defaultAdminMode: config.defaultAdminMode,
    rateLimitPerHour: config.rateLimitPerHour,
    maxStepsPerTurn: config.maxStepsPerTurn,
    llm: {
      baseUrl: config.llm.baseUrl,
      model: config.llm.model,
      fallbackModel: config.llm.fallbackModel,
      hasApiKey: Boolean(config.llm.apiKey),
      apiKeyHint: maskApiKey(config.llm.apiKey),
    },
  };
}

export function isLlmConfigured(config) {
  if (!config?.llm?.baseUrl || !config?.llm?.model) return false;
  try {
    const parsed = new URL(config.llm.baseUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    return isLoopback || Boolean(config.llm.apiKey);
  } catch {
    return false;
  }
}

export function resolveUserChatAccess(config, user, role, userPackage = '') {
  const isAdmin = role === 'admin';
  const configured = isLlmConfigured(config);
  const policy = config.policy;
  const cleanPkg = isValidPackageName(String(userPackage || '').trim())
    ? String(userPackage).trim()
    : '';
  const inAllowlist = (config.allowlist || []).some(
    (u) => u.toLowerCase() === String(user).toLowerCase(),
  );
  const inAllowedPackages =
    Boolean(cleanPkg) &&
    (config.allowedPackages || []).some((p) => p.toLowerCase() === cleanPkg.toLowerCase());

  let allowed = false;
  if (policy === 'all') {
    allowed = true;
  } else if (policy === 'admins') {
    allowed = isAdmin;
  } else if (policy === 'packages') {
    allowed = isAdmin || inAllowedPackages || inAllowlist;
  } else if (policy === 'allowlist') {
    allowed = isAdmin || inAllowlist;
  }

  const maxMode = isAdmin ? clampMode(config.adminMaxMode, 'full') : clampMode(config.userMaxMode, 'write');
  const allowedModes = CHAT_MODES.filter((m) => MODE_RANK[m] <= MODE_RANK[maxMode]);
  const defaultMode = clampMode(isAdmin ? config.defaultAdminMode : config.defaultUserMode, maxMode);

  return {
    enabled: policy !== 'disabled',
    allowed,
    configured,
    policy,
    ...(cleanPkg ? { userPackage: cleanPkg } : {}),
    maxMode,
    allowedModes,
    defaultMode,
    model: config.llm.model,
    rateLimitPerHour: config.rateLimitPerHour,
  };
}

export function readChatConfig(configFile) {
  if (!configFile || !existsSync(configFile)) {
    return structuredClone(DEFAULT_CHAT_CONFIG);
  }
  const raw = JSON.parse(readFileSync(configFile, 'utf8'));
  return normalizeChatConfig(raw, DEFAULT_CHAT_CONFIG);
}

export function writeChatConfigAtomic(configFile, config) {
  const dir = path.dirname(configFile);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o750 });
  }
  const tmpPath = `${configFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o640 });
  renameSync(tmpPath, configFile);
}

export class ConfigLoader {
  constructor(configFile) {
    this.configFile = configFile;
    this.lastFileSig = '';
    this.cached = structuredClone(DEFAULT_CHAT_CONFIG);
  }

  load() {
    if (!this.configFile || !existsSync(this.configFile)) {
      this.cached = structuredClone(DEFAULT_CHAT_CONFIG);
      this.lastFileSig = '';
      return this.cached;
    }
    const st = statSync(this.configFile);
    const sig = `${st.ino}:${st.size}:${st.mtimeMs}`;
    if (sig !== this.lastFileSig) {
      try {
        this.cached = readChatConfig(this.configFile);
        this.lastFileSig = sig;
      } catch (err) {
        process.stderr.write(
          `[hestiacp-ai] Failed to reload chat config "${this.configFile}": ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
    }
    return this.cached;
  }
}

export function readKeyFile(keyFile) {
  if (!keyFile || !existsSync(keyFile)) {
    throw new Error(`Key file "${keyFile}" does not exist.`);
  }
  const raw = readFileSync(keyFile, 'utf8').trim();
  const buf = Buffer.from(raw, 'utf8');
  if (buf.byteLength < MIN_KEY_BYTES) {
    throw new Error(`Key file "${keyFile}" must contain at least ${MIN_KEY_BYTES} bytes.`);
  }
  return buf;
}

function signTicketPayload(keyBuf, payloadB64) {
  return createHmac('sha256', keyBuf)
    .update(`${TICKET_CONTEXT}${payloadB64}`, 'utf8')
    .digest();
}

export function mintChatTicket({ ipcKeyFile, user, role, mode, pkg = '', ttlSeconds = 300, nowMs = Date.now() }) {
  if (!isValidUsername(user)) {
    throw new Error(`Invalid username "${user}".`);
  }
  if (role !== 'user' && role !== 'admin') {
    throw new Error(`Invalid role "${role}".`);
  }
  const cleanPkg = String(pkg || '').trim();
  if (cleanPkg && !isValidPackageName(cleanPkg)) {
    throw new Error(`Invalid package name "${cleanPkg}".`);
  }
  const clampedMode = role === 'user' ? clampMode(mode, 'write') : clampMode(mode, 'full');
  const ttl = Math.max(10, Math.min(MAX_TICKET_TTL_SECONDS, Math.trunc(ttlSeconds)));
  const nowSec = Math.floor(nowMs / 1000);
  const payload = {
    v: 1,
    u: user,
    r: role,
    m: clampedMode,
    ...(cleanPkg ? { p: cleanPkg } : {}),
    iat: nowSec,
    exp: nowSec + ttl,
    jti: randomBytes(8).toString('hex'),
  };
  const keyBuf = readKeyFile(ipcKeyFile);
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = signTicketPayload(keyBuf, payloadB64).toString('base64url');
  return `${TICKET_PREFIX}${payloadB64}.${sigB64}`;
}

export class TicketVerifier {
  constructor(ipcKeyFile) {
    this.ipcKeyFile = ipcKeyFile;
    this.lastFileSig = '';
    this.cachedKey = undefined;
  }

  getKey() {
    if (!this.ipcKeyFile || !existsSync(this.ipcKeyFile)) {
      this.cachedKey = undefined;
      this.lastFileSig = '';
      return undefined;
    }
    const st = statSync(this.ipcKeyFile);
    const sig = `${st.ino}:${st.size}:${st.mtimeMs}`;
    if (sig !== this.lastFileSig || !this.cachedKey) {
      try {
        this.cachedKey = readKeyFile(this.ipcKeyFile);
        this.lastFileSig = sig;
      } catch {
        this.cachedKey = undefined;
        this.lastFileSig = '';
      }
    }
    return this.cachedKey;
  }

  verify(rawTicket, nowMs = Date.now()) {
    if (typeof rawTicket !== 'string') return undefined;
    const trimmed = rawTicket.trim();
    if (!trimmed.startsWith(TICKET_PREFIX)) return undefined;
    const body = trimmed.slice(TICKET_PREFIX.length);
    const dot = body.indexOf('.');
    if (dot <= 0 || dot !== body.lastIndexOf('.')) return undefined;
    const payloadB64 = body.slice(0, dot);
    const sigB64 = body.slice(dot + 1);
    const keyBuf = this.getKey();
    if (!keyBuf) return undefined;

    let providedSig;
    try {
      providedSig = Buffer.from(sigB64, 'base64url');
    } catch {
      return undefined;
    }
    const expectedSig = signTicketPayload(keyBuf, payloadB64);
    if (providedSig.byteLength !== expectedSig.byteLength || !timingSafeEqual(providedSig, expectedSig)) {
      return undefined;
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      return undefined;
    }
    if (!payload || payload.v !== 1) return undefined;
    if (!isValidUsername(payload.u)) return undefined;
    if (payload.r !== 'user' && payload.r !== 'admin') return undefined;
    if (!CHAT_MODES.includes(payload.m)) return undefined;
    if (payload.p !== undefined && !isValidPackageName(payload.p)) return undefined;
    const nowSec = Math.floor(nowMs / 1000);
    if (
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec ||
      payload.iat > nowSec + 30 ||
      payload.exp - payload.iat > MAX_TICKET_TTL_SECONDS
    ) {
      return undefined;
    }
    return {
      user: payload.u,
      role: payload.r,
      mode: payload.r === 'user' ? clampMode(payload.m, 'write') : payload.m,
      pkg: typeof payload.p === 'string' ? payload.p : '',
      jti: String(payload.jti || ''),
    };
  }
}
