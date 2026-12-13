// Per-user isolated chat session persistence, sliding-window rate limiting,
// and one-time server-side approval store for destructive/system MCP commands.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isValidUsername } from './config.mjs';

const SESSION_ID_REGEX = /^[a-f0-9]{16}$/;
const APPROVAL_ID_REGEX = /^[a-f0-9]{20}$/;
const MAX_SESSIONS_PER_USER = 25;
const MAX_HISTORY_MESSAGES = 60;
const APPROVAL_TTL_MS = 5 * 60 * 1000;

export function isValidSessionId(id) {
  return typeof id === 'string' && SESSION_ID_REGEX.test(id);
}

export function isValidApprovalId(id) {
  return typeof id === 'string' && APPROVAL_ID_REGEX.test(id);
}

export class SessionStore {
  constructor(dataDir) {
    this.sessionsRoot = path.join(dataDir, 'sessions');
    mkdirSync(this.sessionsRoot, { recursive: true, mode: 0o750 });
  }

  userDir(user) {
    if (!isValidUsername(user)) {
      throw new Error(`Invalid username "${user}".`);
    }
    const resolved = path.resolve(this.sessionsRoot, user);
    const rootWithSep = path.resolve(this.sessionsRoot) + path.sep;
    if (!resolved.startsWith(rootWithSep)) {
      throw new Error('Path containment violation.');
    }
    mkdirSync(resolved, { recursive: true, mode: 0o700 });
    return resolved;
  }

  sessionPath(user, sessionId) {
    if (!isValidSessionId(sessionId)) {
      throw new Error('Invalid session ID.');
    }
    const dir = this.userDir(user);
    return path.join(dir, `${sessionId}.json`);
  }

  list(user, limit = MAX_SESSIONS_PER_USER) {
    const dir = this.userDir(user);
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    const items = [];
    for (const file of files) {
      try {
        const raw = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
        if (!raw || !isValidSessionId(raw.id)) continue;
        items.push({
          id: raw.id,
          title: String(raw.title || 'New chat'),
          updatedAt: String(raw.updatedAt || raw.createdAt || ''),
          createdAt: String(raw.createdAt || ''),
          messageCount: Array.isArray(raw.messages) ? raw.messages.length : 0,
        });
      } catch {
        // Ignore corrupt session files gracefully.
      }
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return Number.isFinite(limit) ? items.slice(0, limit) : items;
  }

  get(user, sessionId) {
    const filePath = this.sessionPath(user, sessionId);
    if (!existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (!parsed || parsed.user !== user || parsed.id !== sessionId) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  create(user, title = 'New chat') {
    const now = new Date().toISOString();
    const session = {
      id: randomBytes(8).toString('hex'),
      user,
      title: String(title).trim().slice(0, 80) || 'New chat',
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    this.save(session);
    this.pruneUserSessions(user);
    return session;
  }

  save(session) {
    if (!session || !isValidUsername(session.user) || !isValidSessionId(session.id)) {
      throw new Error('Invalid session object.');
    }
    const trimmed = {
      ...session,
      updatedAt: new Date().toISOString(),
      messages: Array.isArray(session.messages)
        ? session.messages.slice(-MAX_HISTORY_MESSAGES)
        : [],
    };
    const filePath = this.sessionPath(trimmed.user, trimmed.id);
    const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(trimmed, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
    return trimmed;
  }

  delete(user, sessionId) {
    const filePath = this.sessionPath(user, sessionId);
    if (!existsSync(filePath)) return false;
    rmSync(filePath, { force: true });
    return true;
  }

  pruneUserSessions(user) {
    const dir = this.userDir(user);
    const list = this.list(user, Infinity);
    if (list.length <= MAX_SESSIONS_PER_USER) return;
    const keep = new Set(list.slice(0, MAX_SESSIONS_PER_USER).map((s) => `${s.id}.json`));
    for (const file of readdirSync(dir)) {
      if (file.endsWith('.json') && !keep.has(file)) {
        rmSync(path.join(dir, file), { force: true });
      }
    }
  }
}

export class RateLimiter {
  constructor() {
    this.hits = new Map();
  }

  checkAndRecord(user, limitPerHour, nowMs = Date.now()) {
    const key = String(user).toLowerCase();
    const cutoff = nowMs - 3_600_000;
    const prev = (this.hits.get(key) || []).filter((ts) => ts > cutoff);
    if (prev.length >= limitPerHour) {
      this.hits.set(key, prev);
      const retryAfterSec = Math.max(1, Math.ceil((prev[0] + 3_600_000 - nowMs) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    prev.push(nowMs);
    this.hits.set(key, prev);
    return { allowed: true, remaining: Math.max(0, limitPerHour - prev.length), retryAfterSec: 0 };
  }
}

export class ApprovalStore {
  constructor() {
    this.pending = new Map();
  }

  gc(nowMs = Date.now()) {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.expiresAt <= nowMs) {
        this.pending.delete(id);
      }
    }
  }

  create(record, nowMs = Date.now()) {
    this.gc(nowMs);
    const id = randomBytes(10).toString('hex');
    const stored = {
      ...record,
      id,
      createdAt: nowMs,
      expiresAt: nowMs + APPROVAL_TTL_MS,
    };
    this.pending.set(id, stored);
    return stored;
  }

  consume(approvalId, user, sessionId, nowMs = Date.now()) {
    this.gc(nowMs);
    if (!isValidApprovalId(approvalId)) return null;
    const entry = this.pending.get(approvalId);
    if (!entry) return null;
    if (entry.user !== user || entry.sessionId !== sessionId) {
      return null;
    }
    this.pending.delete(approvalId);
    return entry;
  }
}
