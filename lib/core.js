import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { capturedHandles, hasAgentCapture } from './capture.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 7;
const MIN_RETENTION_DAYS = 1;
const MAX_RETENTION_DAYS = 3650;

export const DEFAULT_SETTINGS = Object.freeze({
  autoDelete: true,
  retentionDays: DEFAULT_RETENTION_DAYS,
});

export class RecycleError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'RecycleError';
    this.status = status;
    this.code = code;
  }
}

/** The desktop app and DSH NEXT (community) deliberately keep separate homes. */
export function resolveRecycleHome(explicitHome) {
  if (explicitHome) return path.resolve(explicitHome);
  const envHome = String(process.env.DSH_HOME ?? '').trim();
  if (envHome) return path.resolve(envHome);
  const invocation = `${process.execPath ?? ''} ${process.argv.slice(1).join(' ')}`;
  if (/dsh[\s_-]*next|\.dsh-next/i.test(invocation)) return path.join(os.homedir(), '.dsh-next');
  return path.join(os.homedir(), '.dsh');
}

export function editionFromHome(home) {
  if (path.basename(home).toLowerCase() === '.dsh-next') {
    return { edition: 'community', editionLabel: '社区版（DSH NEXT）' };
  }
  return { edition: 'desktop', editionLabel: '桌面版' };
}

function cleanTitle(value, fallback = '未命名会话') {
  const title = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return (title || fallback).slice(0, 240);
}

function titleText(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object' && typeof value.title === 'string') return value.title.trim();
  return '';
}

function isPlaceholderTitle(value) {
  return !value || value === '未命名会话' || value === '新会话';
}

function validSessionId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
}

function requireSessionId(value) {
  if (!validSessionId(value)) throw new RecycleError(400, 'INVALID_SESSION_ID', '会话 ID 无效');
  return value;
}

function validTrashEntry(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,220}$/.test(value);
}

function normalizeOriginalRel(value) {
  if (typeof value !== 'string') return null;
  const rel = value.replace(/\\/g, '/');
  const parts = rel.split('/');
  if (parts.length !== 3 || parts[0] !== 'sessions' || !parts[1] || !parts[2]) return null;
  if (!validSessionId(parts[2])) return null;
  return rel;
}

function cleanRetention(value) {
  return Number.isInteger(value) && value >= MIN_RETENTION_DAYS && value <= MAX_RETENTION_DAYS;
}

function cleanSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const settings = { ...DEFAULT_SETTINGS };
  if (typeof source.autoDelete === 'boolean') settings.autoDelete = source.autoDelete;
  if (cleanRetention(source.retentionDays)) settings.retentionDays = source.retentionDays;
  return settings;
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function wait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

async function within(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function publicMessage(error, fallback) {
  if (error instanceof RecycleError) return error;
  const text = errorText(error);
  if (error && (error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES')) {
    return new RecycleError(409, 'SESSION_IN_USE', '会话文件仍被占用，请关闭该会话后重试');
  }
  return new RecycleError(500, 'RECYCLE_OPERATION_FAILED', `${fallback}：${text}`);
}

function apiError(error) {
  if (error instanceof RecycleError) return { status: error.status, code: error.code, error: error.message };
  // Unexpected exceptions can mention private host internals. Keep the
  // actionable detail in the host log (see index.js), not in the UI toast.
  return { status: 500, code: 'INTERNAL_ERROR', error: '回收站操作失败，请稍后重试' };
}

export { apiError };

/**
 * Storage engine shared by the host adapter and the tests. It uses only Node
 * built-ins and treats the workspace registry as an injected, replaceable
 * dependency, so the same code runs against desktop and DSH NEXT.
 */
export class RecycleBin {
  constructor(options = {}) {
    this.ctx = options.ctx ?? null;
    this.home = resolveRecycleHome(options.home);
    this.root = path.join(this.home, 'recycle-bin');
    this.filesRoot = path.join(this.root, 'files');
    this.statePath = path.join(this.root, 'state.json');
    this.settingsPath = path.join(this.root, 'settings.json');
    this.sessionsRoot = path.join(this.home, 'sessions');
    this.projCacheRoot = path.join(this.home, 'storages', 'session_projcache', 'sessions');
    this.now = typeof options.now === 'function' ? options.now : () => new Date();
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.version = typeof options.version === 'string' ? options.version : '';
    this.sweepIntervalMs = options.sweepIntervalMs ?? 60 * 60 * 1000;
    this.startupDelayMs = options.startupDelayMs ?? 10 * 1000;
    this._queue = Promise.resolve();
    this._timer = null;
    this._startupTimer = null;
    this._nextSweepAt = null;
    this.lastSweepAt = null;
    this.lastSweepResult = null;
    this._started = false;
  }

  _serialize(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(() => undefined, () => undefined);
    return run;
  }

  _now() {
    const value = this.now();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error('RecycleBin: invalid clock value');
    return date;
  }

  async _ensureRoots() {
    await fs.mkdir(this.filesRoot, { recursive: true });
  }

  async _readJson(file, fallback) {
    let raw;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return fallback;
      throw error;
    }
    try {
      return JSON.parse(raw);
    } catch {
      // Never silently destroy a damaged manifest: keep a recovery copy.
      const backup = `${file}.corrupt-${Date.now()}`;
      try { await fs.rename(file, backup); } catch {}
      this.log('warn', `回收站数据文件损坏，已另存为 ${backup}`);
      return fallback;
    }
  }

  async _writeJson(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    try {
      await fs.rename(temp, file);
    } catch (error) {
      // Windows can refuse to replace an existing file opened by an indexer.
      if (!['EPERM', 'EEXIST', 'EACCES'].includes(error?.code)) throw error;
      await fs.rm(file, { force: true });
      await fs.rename(temp, file);
    }
  }

  async _loadSettings() {
    const raw = await this._readJson(this.settingsPath, null);
    const settings = cleanSettings(raw);
    return settings;
  }

  _cleanItem(raw) {
    if (!raw || typeof raw !== 'object' || !validSessionId(raw.sessionId)) return null;
    const deletedMs = Date.parse(raw.deletedAt);
    if (!Number.isFinite(deletedMs)) return null;
    const kind = raw.kind === 'moved' ? 'moved' : raw.kind === 'detached' ? 'detached' : null;
    if (!kind) return null;
    const originalRel = normalizeOriginalRel(raw.originalRel);
    if (kind === 'moved' && (!originalRel || !validTrashEntry(raw.trashEntry))) return null;
    const workspaceId = typeof raw.workspaceId === 'string' ? raw.workspaceId : '';
    const workspacePath = typeof raw.workspacePath === 'string' ? raw.workspacePath : '';
    const cwd = typeof raw.cwd === 'string' && raw.cwd ? raw.cwd : workspacePath;
    const sizeBytes = Number.isFinite(raw.sizeBytes) && raw.sizeBytes >= 0 ? raw.sizeBytes : 0;
    return {
      sessionId: raw.sessionId,
      title: cleanTitle(raw.title),
      workspaceId,
      workspaceTitle: cleanTitle(raw.workspaceTitle, '未知工作区'),
      workspacePath,
      cwd,
      deletedAt: new Date(deletedMs).toISOString(),
      kind,
      originalRel,
      trashEntry: validTrashEntry(raw.trashEntry) ? raw.trashEntry : null,
      sizeBytes,
      wasPinned: raw.wasPinned === true,
    };
  }

  async _loadState() {
    const raw = await this._readJson(this.statePath, null);
    const items = [];
    const seen = new Set();
    if (raw && Array.isArray(raw.items)) {
      for (const candidate of raw.items) {
        const item = this._cleanItem(candidate);
        if (!item || seen.has(item.sessionId)) continue;
        seen.add(item.sessionId);
        items.push(item);
      }
    }
    return { version: 1, items };
  }

  async _saveState(state) {
    await this._writeJson(this.statePath, { version: 1, items: state.items });
  }

  _registry() {
    return this._service('workspaceRegistry');
  }

  _sessions() {
    return this._service('sessions');
  }

  _service(serviceName) {
    const ctx = this.ctx;
    if (!ctx) return null;
    // Cordis guards property access on a context with an undeclared service.
    // Resolve through ctx.get() first so optional integrations never throw.
    try {
      if (typeof ctx.get === 'function') {
        const service = ctx.get(serviceName);
        if (service != null) return service;
      }
    } catch {}
    try {
      return ctx[serviceName] ?? null;
    } catch {
      return null;
    }
  }

  isLive(sessionId) {
    const ctx = this.ctx;
    if (!ctx) return false;
    // A session is occupied when either its session handle or its agent is
    // still in memory. Checking both avoids deleting a running conversation
    // during the brief window where one registry has released it and the other
    // has not. Both registries expose synchronous Map-like get() methods.
    for (const key of ['sessions', 'agents']) {
      try {
        const registry = this._service(key);
        if (registry && typeof registry.get === 'function' && registry.get(sessionId) != null) return true;
      } catch {}
    }
    return false;
  }

  _agentHandles() {
    return capturedHandles(this._service('agents'));
  }

  _busyReason(sessionId) {
    let agent = null;
    try { agent = this._service('agents')?.get?.(sessionId) ?? null; } catch {}
    if (!agent) return '会话仍被当前 DSH 进程占用，请稍后重试或重启 DSH 后再试';
    let status = '';
    try { status = String(agent.status ?? ''); } catch {}
    if (status !== 'idle') return '会话正在运行。请先停止当前回复，等它空闲后再移入回收站或彻底删除';
    let pending = false;
    try { pending = Boolean(agent.inbox?.hasPending); } catch {}
    if (pending) return '会话里还有待处理的对话。请等待处理完成后再试';
    const agents = this._service('agents');
    if (!hasAgentCapture(agents) || !this._agentHandles().has(sessionId)) {
      return '该会话是在旧版插件启用前打开的，当前无法安全释放。请重启 DSH 后再试；本次未删除任何内容';
    }
    return '会话暂时无法释放，可能刚收到新消息或释放超时。请稍后重试；本次未删除任何内容';
  }

  /**
   * Release an idle, attached agent through the real AgentHandle, then verify
   * that both host registries have actually unregistered it. This is the
   * difference between "not generating right now" and "safe to move files".
   * Never call bare agent.scope.dispose(): it does not unregister the session.
   */
  async _releaseIdle(sessionId) {
    const agents = this._service('agents');
    if (!agents || typeof agents.get !== 'function') return !this.isLive(sessionId);
    let agent;
    try { agent = agents.get(sessionId); } catch { return false; }
    if (!agent) return !this._service('sessions')?.get?.(sessionId);
    if (!hasAgentCapture(agents)) return false;
    try {
      if (agent.status !== 'idle') return false;
      if (agent.inbox?.hasPending) return false;
    } catch { return false; }
    const handle = this._agentHandles().get(sessionId);
    if (!handle || typeof handle.dispose !== 'function') return false;

    try {
      if (typeof agent.whenIdle === 'function') {
        await within(agent.whenIdle(), 2000, '会话未在等待时间内进入空闲状态');
      }
      if (agents.get(sessionId) !== agent || agent.status !== 'idle' || agent.inbox?.hasPending) return false;
      await within(handle.dispose(), 5000, '释放会话句柄超时');
    } catch (error) {
      this.log('warn', `释放空闲会话 ${sessionId} 失败：${errorText(error)}`);
      return false;
    }
    this._agentHandles().delete(sessionId);
    // dispose() resolves after unregistering in the host. Recheck briefly so a
    // misbehaving/older host can never cause us to move a directory in use.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (!this.isLive(sessionId)) return true;
      await wait(50);
    }
    return !this.isLive(sessionId);
  }

  async _findWorkspace(sessionId) {
    const registry = this._registry();
    if (!registry || typeof registry.list !== 'function') return null;
    let rows = [];
    try { rows = Array.from(registry.list() ?? []); } catch { return null; }
    for (const workspace of rows) {
      let ids = [];
      try { ids = workspace?.sessionIds ?? []; } catch { ids = []; }
      if (Array.isArray(ids) && ids.includes(sessionId)) return workspace;
    }
    return null;
  }

  _workspaceInfo(sessionId, workspace) {
    const workspaceId = String(workspace?.id ?? '');
    let workspaceTitle = '';
    let workspacePath = '';
    let cwd = '';
    let sessionTitle = '';
    try { workspaceTitle = String(workspace?.title ?? ''); } catch {}
    try { workspacePath = String(workspace?.path ?? ''); } catch {}
    try {
      const headers = workspace?.getSessionHeaders?.();
      if (Array.isArray(headers)) {
        const header = headers.find((entry) => entry?.id === sessionId);
        if (header) {
          sessionTitle = String(header.title ?? header.displayTitle ?? header.name ?? '');
          cwd = String(header.cwd ?? '');
        }
      }
    } catch {}
    return {
      workspaceId,
      workspaceTitle: cleanTitle(workspaceTitle, '未知工作区'),
      workspacePath,
      cwd: cwd || workspacePath,
      sessionTitle,
    };
  }

  /**
   * A workspace header does not necessarily carry the current title. Read the
   * log-backed title (and finally the native row label) before detaching, so a
   * moved conversation keeps its real name in the recycle bin.
   */
  async _resolveSessionTitle(sessionId, infoTitle, fallbackTitle) {
    let title = titleText(infoTitle);
    if (isPlaceholderTitle(title)) title = titleText(fallbackTitle);
    if (isPlaceholderTitle(title)) {
      try {
        const query = this._service('sessionQuery');
        if (query && typeof query.readTitle === 'function') {
          const snapshot = await query.readTitle(sessionId);
          const candidate = titleText(snapshot);
          if (candidate) title = candidate;
        }
      } catch (error) {
        this.log('debug', `读取会话标题失败 ${sessionId}：${this._errorText(error)}`);
      }
    }
    return cleanTitle(title, cleanTitle(fallbackTitle));
  }

  _insideSessions(rel) {
    const normalized = normalizeOriginalRel(rel);
    if (!normalized) throw new RecycleError(409, 'INVALID_STATE', '回收站记录中的会话路径无效');
    const root = path.resolve(this.sessionsRoot);
    const abs = path.resolve(this.home, ...normalized.split('/'));
    const relative = path.relative(root, abs);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new RecycleError(409, 'INVALID_STATE', '回收站记录中的会话路径无效');
    }
    return abs;
  }

  _trashPath(entry) {
    if (!validTrashEntry(entry)) throw new RecycleError(409, 'INVALID_STATE', '回收站记录中的文件路径无效');
    const root = path.resolve(this.filesRoot);
    const abs = path.resolve(root, entry);
    const relative = path.relative(root, abs);
    if (!relative || relative.includes(path.sep) || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new RecycleError(409, 'INVALID_STATE', '回收站记录中的文件路径无效');
    }
    return abs;
  }

  async _findSessionDir(sessionId) {
    let buckets = [];
    try {
      buckets = await fs.readdir(this.sessionsRoot, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
    for (const bucket of buckets) {
      if (!bucket.isDirectory()) continue;
      const absolute = path.join(this.sessionsRoot, bucket.name, sessionId);
      try {
        const stat = await fs.stat(absolute);
        if (stat.isDirectory()) return { abs: absolute, rel: `sessions/${bucket.name}/${sessionId}` };
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
    return null;
  }

  async _locateOriginal(item) {
    if (item.originalRel) {
      const abs = this._insideSessions(item.originalRel);
      try {
        const stat = await fs.stat(abs);
        if (stat.isDirectory()) return { abs, rel: item.originalRel };
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
    const found = await this._findSessionDir(item.sessionId);
    if (!found) return null;
    item.originalRel = found.rel;
    return found;
  }

  async _sizeOf(target) {
    let total = 0;
    const walk = async (current) => {
      let entries = [];
      try { entries = await fs.readdir(current, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const child = path.join(current, entry.name);
        if (entry.isDirectory()) await walk(child);
        else if (entry.isFile()) {
          try { total += (await fs.stat(child)).size; } catch {}
        }
      }
    };
    let stat = null;
    try { stat = await fs.stat(target); } catch { return 0; }
    if (stat.isDirectory()) await walk(target);
    else total = stat.size;
    return total;
  }

  async _removeProjCache(sessionId) {
    try { await fs.rm(path.join(this.projCacheRoot, `${sessionId}.json`), { force: true }); } catch {}
  }

  async _currentSize(item) {
    try {
      if (item.kind === 'moved') return await this._sizeOf(this._trashPath(item.trashEntry));
      if (item.originalRel) return await this._sizeOf(this._insideSessions(item.originalRel));
      const located = await this._findSessionDir(item.sessionId);
      return located ? await this._sizeOf(located.abs) : 0;
    } catch {
      return item.sizeBytes || 0;
    }
  }

  async _present(item, settings, now) {
    const createdAt = Date.parse(item.deletedAt);
    const expiresAt = createdAt + settings.retentionDays * DAY_MS;
    return {
      ...item,
      expiresAt: new Date(expiresAt).toISOString(),
      expired: now.getTime() >= expiresAt,
      live: this.isLive(item.sessionId),
    };
  }

  async _snapshot() {
    const settings = await this._loadSettings();
    const state = await this._loadState();
    const now = this._now();
    const items = [];
    let totalBytes = 0;
    for (const item of state.items) {
      const present = await this._present(item, settings, now);
      // Legacy v1.2 entries could have been parked without moving their files
      // (the old code reported 0 B). Always show what is actually on disk.
      present.sizeBytes = await this._currentSize(present);
      totalBytes += present.sizeBytes;
      items.push(present);
    }
    items.sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
    return {
      ...editionFromHome(this.home),
      storagePath: this.root,
      settings: {
        ...settings,
        presets: [3, 7, 30],
        minDays: MIN_RETENTION_DAYS,
        maxDays: MAX_RETENTION_DAYS,
      },
      items,
      stats: {
        count: items.length,
        totalBytes,
        expired: items.filter((item) => item.expired).length,
        live: items.filter((item) => item.live).length,
      },
      scheduler: {
        intervalMinutes: Math.max(1, Math.round(this.sweepIntervalMs / 60000)),
        nextSweepAt: this._nextSweepAt ? this._nextSweepAt.toISOString() : null,
        lastSweepAt: this.lastSweepAt,
        lastSweep: this.lastSweepResult,
      },
    };
  }

  async getState() {
    return this._serialize(() => this._snapshot());
  }

  async updateConfig(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new RecycleError(400, 'INVALID_CONFIG', '配置内容无效');
    }
    return this._serialize(async () => {
      await this._ensureRoots();
      const current = await this._loadSettings();
      const next = { ...current };
      if (Object.prototype.hasOwnProperty.call(patch, 'autoDelete')) {
        if (typeof patch.autoDelete !== 'boolean') throw new RecycleError(400, 'INVALID_CONFIG', '自动清理开关必须是布尔值');
        next.autoDelete = patch.autoDelete;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'retentionDays')) {
        const days = patch.retentionDays;
        if (!cleanRetention(days)) {
          throw new RecycleError(400, 'INVALID_RETENTION', `保留天数必须是 ${MIN_RETENTION_DAYS}–${MAX_RETENTION_DAYS} 之间的整数`);
        }
        next.retentionDays = days;
      }
      await this._writeJson(this.settingsPath, next);
      const sweep = await this._sweepUnlocked('config');
      const snapshot = await this._snapshot();
      return { ...snapshot, sweep };
    });
  }

  async trash(input) {
    const sessionId = requireSessionId(input?.sessionId);
    const fallbackTitle = input?.title;
    return this._serialize(async () => {
      await this._ensureRoots();
      const state = await this._loadState();
      const settings = await this._loadSettings();
      const existing = state.items.find((item) => item.sessionId === sessionId);
      if (existing) {
        if (this.isLive(sessionId) && !(await this._releaseIdle(sessionId))) {
          throw new RecycleError(409, 'SESSION_IN_USE', this._busyReason(sessionId));
        }
        return { already: true, item: await this._present(existing, settings, this._now()) };
      }

      const registry = this._registry();
      const workspace = await this._findWorkspace(sessionId);
      if (!workspace || typeof workspace.detachSession !== 'function') {
        throw new RecycleError(404, 'NOT_IN_WORKSPACE', '该会话不在任何工作区中，可能已被删除或移出');
      }
      // "Idle" only means not generating at this instant. An AgentHandle may
      // still be attached to the old workspace. Release that handle first so
      // the host cannot create a fresh "未分组" workspace behind our back.
      if (this.isLive(sessionId) && !(await this._releaseIdle(sessionId))) {
        throw new RecycleError(409, 'SESSION_IN_USE', this._busyReason(sessionId));
      }
      const info = this._workspaceInfo(sessionId, workspace);
      const resolvedTitle = await this._resolveSessionTitle(sessionId, info.sessionTitle, fallbackTitle);
      const now = this._now();
      const live = this.isLive(sessionId);
      if (live) throw new RecycleError(409, 'SESSION_IN_USE', this._busyReason(sessionId));
      const wasPinned = Boolean(registry?.pinnedSessionIds?.includes?.(sessionId));
      const base = {
        sessionId,
        title: resolvedTitle,
        workspaceId: info.workspaceId,
        workspaceTitle: info.workspaceTitle,
        workspacePath: info.workspacePath,
        cwd: info.cwd,
        deletedAt: now.toISOString(),
        kind: live ? 'detached' : 'moved',
        originalRel: null,
        trashEntry: null,
        sizeBytes: 0,
        wasPinned,
      };

      let found = null;
      if (!live) {
        found = await this._findSessionDir(sessionId);
        if (!found) {
          throw new RecycleError(404, 'SESSION_FILES_MISSING', '未找到该会话的日志目录，未做任何更改');
        }
        base.sizeBytes = await this._sizeOf(found.abs);
      }

      let detached = false;
      let unpinned = false;
      let moved = false;
      let dest = null;
      try {
        await workspace.detachSession(sessionId);
        detached = true;
        if (wasPinned && typeof registry?.unpinSession === 'function') {
          await registry.unpinSession(sessionId);
          unpinned = true;
        }
        if (!live) {
          const entry = `${sessionId}-${now.getTime().toString(36)}-${randomUUID().slice(0, 8)}`;
          dest = this._trashPath(entry);
          base.originalRel = found.rel;
          base.trashEntry = entry;
          await fs.rename(found.abs, dest);
          moved = true;
        }
        state.items.unshift(base);
        await this._saveState(state);
        if (moved) await this._removeProjCache(sessionId);
      } catch (error) {
        if (moved && dest) {
          try { await fs.rename(dest, found.abs); } catch {}
        }
        if (detached) {
          try { await workspace.attachSession?.(sessionId); } catch {}
        }
        if (unpinned) {
          try { await registry.pinSession?.(sessionId); } catch {}
        }
        throw publicMessage(error, '移入回收站失败');
      }
      return { already: false, item: await this._present(base, settings, now) };
    });
  }

  async _deleteFiles(item) {
    if (item.kind === 'moved') {
      const stored = this._trashPath(item.trashEntry);
      await fs.rm(stored, { recursive: true, force: true });
    } else {
      const located = await this._locateOriginal(item);
      if (located) await fs.rm(located.abs, { recursive: true, force: true });
    }
    await this._removeProjCache(item.sessionId);
    // These are in-memory workspace sets that also persist as generated state.
    // Leaving an id behind would merely be stale metadata, so clear it while
    // the session is already detached (both methods are no-ops if absent).
    const registry = this._registry();
    try { await registry?.unpinSession?.(item.sessionId); } catch {}
    try { await registry?.unarchiveSession?.(item.sessionId); } catch {}
  }

  async _workspaceForRestore(item) {
    const registry = this._registry();
    if (!registry) throw new RecycleError(503, 'WORKSPACE_REGISTRY_UNAVAILABLE', '工作区服务尚未就绪，请稍后重试');
    let workspace = null;
    try { workspace = typeof registry.get === 'function' ? registry.get(item.workspaceId) : null; } catch {}
    if (!workspace && item.workspacePath) {
      try {
        const resolved = await fs.realpath(item.workspacePath);
        if (typeof registry.resolveByPath === 'function') workspace = await registry.resolveByPath(resolved);
        if (!workspace && typeof registry.createCanonical === 'function') {
          workspace = await registry.createCanonical(resolved, item.workspaceTitle || undefined, false);
        }
      } catch {}
    }
    if (!workspace || typeof workspace.attachSession !== 'function') {
      throw new RecycleError(409, 'WORKSPACE_MISSING', '原工作区不存在或目录已被移除，无法恢复该会话');
    }
    return { registry, workspace };
  }

  async _ensureIndexedHeader(registry, item) {
    let known = false;
    try {
      if (typeof registry.readSessionHeader === 'function') {
        known = Boolean(await registry.readSessionHeader(item.sessionId));
      }
    } catch { known = false; }
    if (known) return;

    let header = null;
    try {
      if (typeof registry.listStoredHeaders === 'function') {
        const stored = await registry.listStoredHeaders();
        if (Array.isArray(stored)) header = stored.find((entry) => entry?.id === item.sessionId) ?? null;
      }
    } catch {}
    if (!header) header = { id: item.sessionId, cwd: item.cwd || item.workspacePath, title: item.title };
    if (typeof registry.indexHeaders === 'function') {
      await registry.indexHeaders([header]);
    }
  }

  async restore(input) {
    const sessionId = requireSessionId(input?.sessionId);
    return this._serialize(async () => {
      await this._ensureRoots();
      const state = await this._loadState();
      const settings = await this._loadSettings();
      const index = state.items.findIndex((entry) => entry.sessionId === sessionId);
      if (index < 0) throw new RecycleError(404, 'NOT_IN_TRASH', '回收站中找不到该会话');
      const item = state.items[index];
      const { registry, workspace } = await this._workspaceForRestore(item);
      const live = this.isLive(sessionId);

      let restoredPath = false;
      let originalAbs = null;
      let storedAbs = null;
      if (item.kind === 'moved' && !live) {
        storedAbs = this._trashPath(item.trashEntry);
        originalAbs = this._insideSessions(item.originalRel);
        try { await fs.access(storedAbs); } catch {
          throw new RecycleError(409, 'TRASH_FILES_MISSING', '回收站中的会话文件已缺失，无法恢复');
        }
        try {
          await fs.access(originalAbs);
          throw new RecycleError(409, 'DESTINATION_EXISTS', '原位置已存在同名会话目录，无法恢复');
        } catch (error) {
          if (error instanceof RecycleError) throw error;
          if (error?.code !== 'ENOENT') throw publicMessage(error, '无法检查会话恢复位置');
        }
        try {
          await fs.mkdir(path.dirname(originalAbs), { recursive: true });
          await fs.rename(storedAbs, originalAbs);
          restoredPath = true;
          await this._ensureIndexedHeader(registry, item);
          await workspace.attachSession(sessionId);
        } catch (error) {
          if (restoredPath) {
            try { await fs.rename(originalAbs, storedAbs); } catch {}
          }
          throw publicMessage(error, '恢复会话失败');
        }
      } else {
        // A detached (still live) session never left its original directory.
        if (live) {
          try { await workspace.attachSession(sessionId); } catch (error) {
            throw publicMessage(error, '恢复会话失败');
          }
        } else {
          // A previous shutdown may have removed the live handle before our sweep
          // noticed it. If the logs are still at the original place, attach them.
          const located = await this._locateOriginal(item);
          if (!located) throw new RecycleError(409, 'SESSION_FILES_MISSING', '会话文件已缺失，无法恢复');
          try {
            await this._ensureIndexedHeader(registry, item);
            await workspace.attachSession(sessionId);
          } catch (error) {
            throw publicMessage(error, '恢复会话失败');
          }
        }
      }

      try {
        if (typeof registry.unarchiveSession === 'function') await registry.unarchiveSession(sessionId);
        if (item.wasPinned && typeof registry.pinSession === 'function') await registry.pinSession(sessionId);
        state.items.splice(index, 1);
        await this._saveState(state);
      } catch (error) {
        // Best-effort rollback: return a moved directory to quarantine, and hide
        // the session again if it was already attached to the workspace.
        try { await workspace.detachSession?.(sessionId); } catch {}
        if (restoredPath && originalAbs && storedAbs) {
          try { await fs.rename(originalAbs, storedAbs); } catch {}
        }
        throw publicMessage(error, '写入恢复状态失败');
      }

      return {
        restored: true,
        sessionId,
        item: { ...item, kind: live ? 'live' : 'moved', expiresAt: null, live: this.isLive(sessionId) },
      };
    });
  }

  async deletePermanent(input) {
    const sessionId = requireSessionId(input?.sessionId);
    return this._serialize(async () => {
      const state = await this._loadState();
      const index = state.items.findIndex((entry) => entry.sessionId === sessionId);
      if (index < 0) throw new RecycleError(404, 'NOT_IN_TRASH', '回收站中找不到该会话');
      const item = state.items[index];
      if (this.isLive(sessionId) && !(await this._releaseIdle(sessionId))) {
        throw new RecycleError(409, 'SESSION_IN_USE', this._busyReason(sessionId));
      }
      try {
        await this._deleteFiles(item);
        state.items.splice(index, 1);
        await this._saveState(state);
      } catch (error) {
        throw publicMessage(error, '彻底删除失败');
      }
      return { deleted: true, sessionId };
    });
  }

  async emptyTrash() {
    return this._serialize(async () => {
      const state = await this._loadState();
      let deleted = 0;
      let deferred = 0;
      const errors = [];
      for (const item of [...state.items]) {
        if (this.isLive(item.sessionId) && !(await this._releaseIdle(item.sessionId))) {
          deferred += 1;
          continue;
        }
        try {
          await this._deleteFiles(item);
          state.items = state.items.filter((entry) => entry.sessionId !== item.sessionId);
          await this._saveState(state);
          deleted += 1;
        } catch (error) {
          errors.push({ sessionId: item.sessionId, error: publicMessage(error, '彻底删除失败').message });
        }
      }
      return { deleted, deferred, errors, remaining: state.items.length };
    });
  }

  async _sweepUnlocked(reason = 'manual') {
    const settings = await this._loadSettings();
    const state = await this._loadState();
    const now = this._now();
    const result = {
      reason,
      at: now.toISOString(),
      deleted: 0,
      moved: 0,
      deferred: 0,
      errors: [],
    };

    for (const item of [...state.items]) {
      const expiresAt = Date.parse(item.deletedAt) + settings.retentionDays * DAY_MS;
      const expired = now.getTime() >= expiresAt;
      let live = this.isLive(item.sessionId);

      if (live) {
        // Sweep normally only sees moved items. A legacy detached item may
        // still be attached; release it when idle so it can be finalized or
        // deleted. Running sessions are strictly left alone.
        if ((expired && settings.autoDelete) || item.kind === 'detached') {
          if (await this._releaseIdle(item.sessionId)) live = this.isLive(item.sessionId);
        }
        if (live) {
          if (expired && settings.autoDelete) result.deferred += 1;
          continue;
        }
      }

      if (expired && settings.autoDelete) {
        try {
          await this._deleteFiles(item);
          state.items = state.items.filter((entry) => entry.sessionId !== item.sessionId);
          await this._saveState(state);
          result.deleted += 1;
        } catch (error) {
          result.errors.push({ sessionId: item.sessionId, error: errorText(error) });
        }
        continue;
      }

      if (item.kind === 'detached') {
        try {
          const located = await this._locateOriginal(item);
          if (!located) {
            // The app may have purged its logs already; drop only the stale entry.
            state.items = state.items.filter((entry) => entry.sessionId !== item.sessionId);
            await this._saveState(state);
            await this._removeProjCache(item.sessionId);
            try { await this._registry()?.unpinSession?.(item.sessionId); } catch {}
            try { await this._registry()?.unarchiveSession?.(item.sessionId); } catch {}
            continue;
          }
          const entry = item.trashEntry && validTrashEntry(item.trashEntry)
            ? item.trashEntry
            : `${item.sessionId}-${now.getTime().toString(36)}-${randomUUID().slice(0, 8)}`;
          const dest = this._trashPath(entry);
          await fs.mkdir(this.filesRoot, { recursive: true });
          await fs.rename(located.abs, dest);
          const previous = { ...item };
          item.kind = 'moved';
          item.originalRel = located.rel;
          item.trashEntry = entry;
          item.sizeBytes = await this._sizeOf(dest);
          try {
            await this._saveState(state);
          } catch (error) {
            Object.assign(item, previous);
            try { await fs.rename(dest, located.abs); } catch {}
            throw error;
          }
          await this._removeProjCache(item.sessionId);
          result.moved += 1;
        } catch (error) {
          result.errors.push({ sessionId: item.sessionId, error: errorText(error) });
        }
      }
    }

    this.lastSweepAt = result.at;
    this.lastSweepResult = result;
    if (result.deleted || result.errors.length) {
      this.log(result.errors.length ? 'warn' : 'info', `自动清理完成：删除 ${result.deleted}，延后 ${result.deferred}，异常 ${result.errors.length}`);
    }
    return result;
  }

  async sweep(reason = 'manual') {
    return this._serialize(() => this._sweepUnlocked(reason));
  }

  async _tick(reason) {
    try {
      await this.sweep(reason);
    } catch (error) {
      this.log('error', `回收站自动清理检查失败：${errorText(error)}`);
    } finally {
      this._nextSweepAt = new Date(Date.now() + this.sweepIntervalMs);
    }
  }

  start() {
    if (this._started) return;
    this._started = true;
    this._nextSweepAt = new Date(Date.now() + this.startupDelayMs);
    this._startupTimer = setTimeout(() => {
      this._startupTimer = null;
      void this._tick('startup');
    }, this.startupDelayMs);
    this._startupTimer.unref?.();
    this._timer = setInterval(() => { void this._tick('interval'); }, this.sweepIntervalMs);
    this._timer.unref?.();
    const release = this.version ? `v${this.version} · ` : '';
    this.log('info', `回收站已启用 · ${release}${editionFromHome(this.home).editionLabel} · 数据目录 ${this.root} · 每小时检查一次`);
  }

  async stop() {
    if (this._startupTimer) clearTimeout(this._startupTimer);
    if (this._timer) clearInterval(this._timer);
    this._startupTimer = null;
    this._timer = null;
    this._nextSweepAt = null;
    this._started = false;
    try { await this._queue; } catch {}
  }
}

export const constants = Object.freeze({
  DAY_MS,
  DEFAULT_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
});
