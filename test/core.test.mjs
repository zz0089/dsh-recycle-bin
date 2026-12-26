import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { RecycleBin, RecycleError, apiError, editionFromHome, resolveRecycleHome } from '../lib/core.js';
import { apply as applyPlugin, PLUGIN_VERSION } from '../lib/index.js';
import { installAgentCapture, capturedHandles, hasAgentCapture } from '../lib/capture.js';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

class FakeSessions {
  constructor() { this.live = new Set(); }
  get(id) { return this.live.has(id) ? { id } : undefined; }
}

class FakeAgentRegistry {
  constructor(sessions) {
    this.sessions = sessions;
    this.map = new Map();
  }
  async resume(id) {
    await Promise.resolve();
    const agent = {
      id,
      status: 'idle',
      inbox: { hasPending: false },
      async whenIdle() {},
    };
    this.map.set(id, agent);
    this.sessions.live.add(id);
    const registry = this;
    let disposed = false;
    return {
      agent,
      async dispose() {
        if (disposed) return;
        disposed = true;
        registry.map.delete(id);
        registry.sessions.live.delete(id);
      },
      get disposed() { return disposed; },
    };
  }
  get(id) { return this.map.get(id); }
}

class FakeWorkspace {
  constructor(registry, id, title, workspacePath) {
    this.reg = registry;
    this.id = id;
    this.title = title;
    this.path = workspacePath;
    this.sessionIds = [];
    this.archived = false;
    this.failDetachOnce = false;
  }
  getSessionHeaders() {
    return this.sessionIds.map((id) => this.reg.headerById.get(id)).filter(Boolean);
  }
  async detachSession(id) {
    if (this.failDetachOnce) {
      this.failDetachOnce = false;
      throw new Error('injected detach failure');
    }
    this.sessionIds = this.sessionIds.filter((entry) => entry !== id);
  }
  async attachSession(id) {
    const header = this.reg.headerById.get(id) ?? this.reg.stored.get(id);
    if (!header) throw new Error(`unknown session header ${id}`);
    if (header.cwd !== this.path) throw new Error(`cwd mismatch for ${id}`);
    if (!this.sessionIds.includes(id)) this.sessionIds.unshift(id);
  }
}

class FakeRegistry {
  constructor(home) {
    this.home = home;
    this.workspaces = new Map();
    this.headerById = new Map();
    this.stored = new Map();
    this.indexed = new Set();
    this.pinnedSessionIds = [];
    this.archivedSessionIds = [];
    this.hideStored = false;
  }
  async createWorkspace(id, title, workspacePath = `C:\\work\\${id}`) {
    const workspace = new FakeWorkspace(this, id, title, workspacePath);
    this.workspaces.set(id, workspace);
    return workspace;
  }
  list() { return this.workspaces.values(); }
  get(id) { return this.workspaces.get(id); }
  async resolveByPath(canonical) {
    for (const workspace of this.workspaces.values()) if (workspace.path === canonical) return workspace;
    return undefined;
  }
  async createCanonical(canonical, title) {
    for (const workspace of this.workspaces.values()) if (workspace.path === canonical) return workspace;
    return this.createWorkspace(title || 'recovered', title || 'recovered', canonical);
  }
  resetIndexCache() {
    this.headerById.clear();
    this.indexed.clear();
  }
  async readSessionHeader(id) {
    if (!this.indexed.has(id) || !this.headerById.has(id)) throw new Error(`cannot validate session '${id}': session persistence holds no such session`);
    return this.headerById.get(id);
  }
  async listStoredHeaders() {
    if (this.hideStored) return [];
    return [...this.stored.values()].filter((header) => existsSync(header.dir)).map(({ dir, ...header }) => ({ ...header }));
  }
  async indexHeaders(headers) {
    for (const header of headers) {
      this.headerById.set(header.id, header);
      this.indexed.add(header.id);
    }
  }
  async unpinSession(id) { this.pinnedSessionIds = this.pinnedSessionIds.filter((entry) => entry !== id); }
  async pinSession(id) {
    if (!this.headerById.has(id) && !this.stored.has(id)) throw new Error(`unknown session ${id}`);
    if (this.archivedSessionIds.includes(id)) throw new Error(`archived session ${id} cannot be pinned`);
    if (!this.pinnedSessionIds.includes(id)) this.pinnedSessionIds.unshift(id);
  }
  async unarchiveSession(id) { this.archivedSessionIds = this.archivedSessionIds.filter((entry) => entry !== id); }
}

async function createFixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dshr-test-'));
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const home = path.join(root, options.homeName || 'home');
  await fs.mkdir(home, { recursive: true });
  const sessions = new FakeSessions();
  const registry = new FakeRegistry(home);
  const clock = { now: T0 };
  const logs = [];
  const service = new RecycleBin({
    ctx: { sessions, workspaceRegistry: registry },
    home,
    now: () => clock.now,
    log: (level, message) => logs.push({ level, message }),
  });

  async function addSession(workspace, id, title, opts = {}) {
    const dir = path.join(home, 'sessions', '--C-work--', id);
    await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(dir, 'session.jsonl'), opts.content ?? `content:${id}`, 'utf8');
    await fs.writeFile(path.join(dir, 'assets', 'blob.bin'), Buffer.alloc(2048, 7));
    const header = { id, cwd: workspace.path, title };
    registry.stored.set(id, { ...header, dir });
    registry.headerById.set(id, header);
    registry.indexed.add(id);
    workspace.sessionIds.push(id);
    if (opts.live) sessions.live.add(id);
    return dir;
  }

  async function writeProjCache(id) {
    const dir = path.join(home, 'storages', 'session_projcache', 'sessions');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${id}.json`);
    await fs.writeFile(file, '{"cache":true}', 'utf8');
    return file;
  }

  async function writeSharedAttachment() {
    const dir = path.join(home, 'attachments');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'shared.bin');
    await fs.writeFile(file, 'shared-content', 'utf8');
    return file;
  }

  return { root, home, sessions, registry, clock, service, logs, addSession, writeProjCache, writeSharedAttachment };
}

const advance = (clock, ms) => { clock.now += ms; };
const isCode = (code) => (error) => error instanceof RecycleError && error.code === code;

test('edition detection, defaults, strict validation and path traversal rejection', async (t) => {
  const f = await createFixture(t, { homeName: '.dsh-next' });
  assert.deepEqual(editionFromHome(f.home), { edition: 'community', editionLabel: '社区版（DSH NEXT）' });
  assert.deepEqual(editionFromHome(path.join(f.root, '.dsh')), { edition: 'desktop', editionLabel: '桌面版' });
  assert.equal(resolveRecycleHome(f.home), path.resolve(f.home));

  const state = await f.service.getState();
  assert.equal(state.edition, 'community');
  assert.deepEqual(state.settings, { autoDelete: true, retentionDays: 7, presets: [3, 7, 30], minDays: 1, maxDays: 3650 });
  assert.equal(state.items.length, 0);
  assert.equal(state.stats.count, 0);
  assert.equal(state.storagePath, path.join(f.home, 'recycle-bin'));

  for (const bad of [0, -1, 3651, 3.5, 'abc', '3', true, null]) {
    await assert.rejects(f.service.updateConfig({ retentionDays: bad }), isCode('INVALID_RETENTION'));
  }
  await assert.rejects(f.service.updateConfig({ autoDelete: 'yes' }), isCode('INVALID_CONFIG'));
  await assert.rejects(f.service.trash({ sessionId: '../escape' }), isCode('INVALID_SESSION_ID'));
  await assert.rejects(f.service.trash({ sessionId: 'session/child' }), isCode('INVALID_SESSION_ID'));
  await assert.rejects(f.service.trash({ sessionId: 'session-missing' }), isCode('NOT_IN_WORKSPACE'));
  await assert.rejects(f.service.restore({ sessionId: 'session-missing' }), isCode('NOT_IN_TRASH'));
  await assert.rejects(f.service.deletePermanent({ sessionId: 'session-missing' }), isCode('NOT_IN_TRASH'));
});

test('desktop edition: move to trash, remember pin, restore to original workspace, already-in-trash is idempotent', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-alpha', 'Alpha 项目');
  const id = 'session-restore-1';
  const original = await f.addSession(ws, id, '  会话\u0007 标题  ', { content: 'keep-this-log' });
  await f.registry.pinSession(id);
  const attachment = await f.writeSharedAttachment();
  const cache = await f.writeProjCache(id);

  const trashed = await f.service.trash({ sessionId: id, title: 'ignored fallback' });
  assert.equal(trashed.already, false);
  assert.equal(trashed.item.kind, 'moved');
  assert.equal(trashed.item.title, '会话 标题');
  assert.equal(trashed.item.workspaceTitle, 'Alpha 项目');
  assert.equal(trashed.item.wasPinned, true);
  assert.equal(trashed.item.sizeBytes, 2048 + Buffer.byteLength('keep-this-log', 'utf8'));
  assert.equal(existsSync(original), false, 'active session directory left the sessions tree');
  assert.equal(existsSync(path.join(f.home, 'recycle-bin', 'files', trashed.item.trashEntry)), true);
  assert.equal(existsSync(cache), false, 'the session projection cache is cleared when moved');
  assert.deepEqual(ws.sessionIds, []);
  assert.deepEqual(f.registry.pinnedSessionIds, []);

  let state = await f.service.getState();
  assert.equal(state.edition, 'desktop');
  assert.equal(state.stats.count, 1);
  assert.equal(state.stats.totalBytes, trashed.item.sizeBytes);
  assert.equal(state.items[0].live, false);
  assert.equal(state.items[0].expired, false);

  const again = await f.service.trash({ sessionId: id });
  assert.equal(again.already, true);
  assert.equal((await f.service.getState()).items.length, 1);

  const restored = await f.service.restore({ sessionId: id });
  assert.equal(restored.restored, true);
  assert.deepEqual(ws.sessionIds, [id]);
  assert.deepEqual(f.registry.pinnedSessionIds, [id]);
  assert.equal(await fs.readFile(path.join(original, 'session.jsonl'), 'utf8'), 'keep-this-log');
  assert.equal((await f.service.getState()).items.length, 0);
  assert.equal(existsSync(attachment), true);
  await assert.rejects(f.service.restore({ sessionId: id }), isCode('NOT_IN_TRASH'));
});

test('archived sessions can be trashed and are restored as active sessions', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-archive', 'Archive');
  const id = 'session-archived';
  const original = await f.addSession(ws, id, 'Archived session');
  // Archiving hides a session but deliberately keeps its workspace slot
  // (the recycle bin is what detaches it from the workspace).
  f.registry.archivedSessionIds.push(id);

  await f.service.trash({ sessionId: id });
  assert.equal((await f.service.getState()).items[0].title, 'Archived session');
  await f.service.restore({ sessionId: id });
  assert.deepEqual(ws.sessionIds, [id]);
  assert.equal(f.registry.archivedSessionIds.includes(id), false);
  assert.equal(existsSync(original), true);
});

test('expiry sweep permanently removes logs and project cache but never shared attachments', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-expire', 'Expiry');
  const id = 'session-expire-1';
  const original = await f.addSession(ws, id, 'Expires soon');
  const attachment = await f.writeSharedAttachment();
  await f.registry.pinSession(id);
  const trashed = await f.service.trash({ sessionId: id });
  const stored = path.join(f.home, 'recycle-bin', 'files', trashed.item.trashEntry);
  const cache = await f.writeProjCache(id);

  advance(f.clock, 7 * DAY - 1);
  let result = await f.service.sweep('before-expiry');
  assert.equal(result.deleted, 0);
  assert.equal((await f.service.getState()).items.length, 1);

  advance(f.clock, 1);
  result = await f.service.sweep('at-expiry');
  assert.equal(result.deleted, 1);
  assert.equal(result.deferred, 0);
  assert.equal(result.errors.length, 0);
  assert.equal(result.reason, 'at-expiry');
  assert.equal(existsSync(stored), false);
  assert.equal(existsSync(cache), false);
  assert.equal(existsSync(original), false);
  assert.equal(existsSync(attachment), true, 'shared attachment is not owned by one session');
  const state = await f.service.getState();
  assert.equal(state.items.length, 0);
  assert.equal(state.scheduler.lastSweep.deleted, 1);
});

test('an attached session that cannot be released is refused without hiding it or changing its files', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-live', 'Live');
  const id = 'session-live-1';
  const original = await f.addSession(ws, id, 'Running turn', { live: true, content: 'still-running' });
  await f.registry.pinSession(id);

  await assert.rejects(f.service.trash({ sessionId: id }), isCode('SESSION_IN_USE'));
  assert.deepEqual(ws.sessionIds, [id], 'the host still owns the session, so its workspace slot is untouched');
  assert.deepEqual(f.registry.pinnedSessionIds, [id]);
  assert.equal(existsSync(original), true);
  assert.equal(await fs.readFile(path.join(original, 'session.jsonl'), 'utf8'), 'still-running');
  assert.equal((await f.service.getState()).items.length, 0);
});

test('legacy detached entries report real size and are finalized into the trash directory, then expire normally', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-legacy', 'Legacy');
  const id = 'session-legacy-detached';
  const original = await f.addSession(ws, id, 'Legacy occupied item', { content: 'legacy-log' });
  const cache = await f.writeProjCache(id);
  const first = await f.service.trash({ sessionId: id });
  const firstStored = path.join(f.home, 'recycle-bin', 'files', first.item.trashEntry);
  await fs.rename(firstStored, original);
  const stateFile = path.join(f.home, 'recycle-bin', 'state.json');
  const manifest = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  Object.assign(manifest.items[0], { kind: 'detached', trashEntry: null, sizeBytes: 0 });
  await fs.writeFile(stateFile, JSON.stringify(manifest), 'utf8');
  await f.writeProjCache(id);

  const visible = await f.service.getState();
  assert.equal(visible.items[0].kind, 'detached');
  assert.equal(visible.items[0].sizeBytes, 2048 + Buffer.byteLength('legacy-log', 'utf8'), 'the size comes from the directory on disk, not the old zero placeholder');
  assert.equal(visible.stats.totalBytes, visible.items[0].sizeBytes);

  const finalized = await f.service.sweep('finalize-legacy');
  assert.equal(finalized.moved, 1);
  assert.equal(finalized.deleted, 0);
  const item = (await f.service.getState()).items[0];
  assert.equal(item.kind, 'moved');
  assert.equal(item.sizeBytes, visible.items[0].sizeBytes);
  assert.equal(existsSync(original), false);
  assert.equal(existsSync(path.join(f.home, 'recycle-bin', 'files', item.trashEntry)), true);
  assert.equal(existsSync(cache), false);

  advance(f.clock, 8 * DAY);
  const removed = await f.service.sweep('legacy-expired');
  assert.equal(removed.deleted, 1);
  assert.equal(existsSync(path.join(f.home, 'recycle-bin', 'files', item.trashEntry)), false);
  assert.equal((await f.service.getState()).items.length, 0);
});

test('an idle agent opened through the runtime handle is released before its files move', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-agent-release', 'Agent release');
  const id = 'session-agent-release';
  const original = await f.addSession(ws, id, 'Idle but still attached', { content: 'releasable-log' });
  await f.registry.pinSession(id);
  const cache = await f.writeProjCache(id);
  const agents = new FakeAgentRegistry(f.sessions);
  const uninstallCapture = installAgentCapture(agents);
  t.after(uninstallCapture);
  f.service.ctx = { sessions: f.sessions, workspaceRegistry: f.registry, agents };

  const firstHandle = await agents.resume(id);
  assert.equal(agents.get(id), firstHandle.agent);
  assert.equal(f.sessions.get(id) !== undefined, true);
  const trashed = await f.service.trash({ sessionId: id });
  assert.equal(firstHandle.disposed, true, 'the original AgentHandle is the object that unregisters the session');
  assert.equal(agents.get(id), undefined);
  assert.equal(f.sessions.get(id), undefined);
  assert.equal(trashed.item.kind, 'moved');
  assert.equal(trashed.item.live, false);
  assert.equal(trashed.item.sizeBytes, 2048 + Buffer.byteLength('releasable-log', 'utf8'));
  assert.equal(existsSync(original), false);
  assert.equal(existsSync(path.join(f.home, 'recycle-bin', 'files', trashed.item.trashEntry)), true);
  assert.equal(existsSync(cache), false);
  assert.deepEqual(ws.sessionIds, []);
  assert.deepEqual(f.registry.pinnedSessionIds, []);
  let state = await f.service.getState();
  assert.equal(state.stats.live, 0);
  assert.equal(state.stats.totalBytes, trashed.item.sizeBytes);

  await f.service.restore({ sessionId: id });
  assert.deepEqual(ws.sessionIds, [id]);
  assert.deepEqual(f.registry.pinnedSessionIds, [id]);
  assert.equal(existsSync(original), true);

  const secondHandle = await agents.resume(id);
  secondHandle.agent.status = 'running';
  await assert.rejects(f.service.trash({ sessionId: id }), isCode('SESSION_IN_USE'));
  assert.equal(secondHandle.disposed, false, 'a running turn must never be disposed');
  assert.deepEqual(ws.sessionIds, [id]);
  assert.equal(existsSync(original), true);
  secondHandle.agent.status = 'idle';
  const again = await f.service.trash({ sessionId: id });
  assert.equal(again.item.kind, 'moved');
  assert.equal(secondHandle.disposed, true);
  assert.equal((await f.service.getState()).items.length, 1);
});

test('Cordis traceable proxies share one raw AgentRegistry, so a fresh proxy on every ctx.get still releases idle sessions', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-proxy-release', 'Traceable registry');
  const id = 'session-proxy-release';
  const original = await f.addSession(ws, id, 'Opened through traced agents', { content: 'traceable-log' });
  const raw = new FakeAgentRegistry(f.sessions);
  const ORIGINAL = Symbol.for('cordis.original');
  const traceable = () => new Proxy(raw, {
    get(target, property, receiver) {
      if (property === ORIGINAL) return target;
      return Reflect.get(target, property, receiver);
    },
  });
  const injected = traceable();
  const uninstall = installAgentCapture(injected);
  t.after(uninstall);
  assert.equal(hasAgentCapture(injected), true);
  assert.equal(hasAgentCapture(raw), true);
  assert.equal(Object.prototype.hasOwnProperty.call(raw, 'resume'), true, 'the wrapper must land on the actual service, not a transient proxy');

  // The controller resumes through one traceable proxy. Core later calls
  // ctx.get('agents') again and receives a different proxy over the same raw
  // registry. Both must resolve to the same handle map.
  const handle = await traceable().resume(id);
  assert.equal(capturedHandles(traceable()).get(id), handle);
  assert.equal(raw.get(id), handle.agent);
  const liveAgentsProxy = () => traceable();
  f.service.ctx = {
    get(name) {
      if (name === 'agents') return liveAgentsProxy();
      if (name === 'sessions') return f.sessions;
      if (name === 'workspaceRegistry') return f.registry;
      return undefined;
    },
  };

  const trashed = await f.service.trash({ sessionId: id });
  assert.equal(handle.disposed, true);
  assert.equal(raw.get(id), undefined);
  assert.equal(f.sessions.get(id), undefined);
  assert.equal(trashed.item.kind, 'moved');
  assert.equal(trashed.item.live, false);
  assert.equal(existsSync(original), false);
  assert.deepEqual(ws.sessionIds, []);

  // Uninstalling through the injected proxy must restore the raw prototype
  // method, not leave an own wrapped property behind.
  uninstall();
  assert.equal(Object.prototype.hasOwnProperty.call(raw, 'resume'), false);
  assert.equal(typeof raw.resume, 'function');
  assert.equal(hasAgentCapture(raw), false);
});

test('trash resolves the real log-backed title when the workspace header only has the native placeholder', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-title', '标题测试');
  const id = 'session-title-lookup';
  await f.addSession(ws, id, '未命名会话');
  f.service.ctx = {
    sessions: f.sessions,
    workspaceRegistry: f.registry,
    sessionQuery: {
      async readTitle(requested) {
        assert.equal(requested, id);
        return { title: '真正的会话标题', source: { kind: 'provider' } };
      },
    },
  };
  const trashed = await f.service.trash({ sessionId: id, title: '未命名会话' });
  assert.equal(trashed.item.title, '真正的会话标题');
  const state = await f.service.getState();
  assert.equal(state.items[0].title, '真正的会话标题');
});

test('changing retention recalculates existing deadlines and removing auto-delete pauses expiry', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-config', 'Config');
  const first = 'session-config-1';
  await f.addSession(ws, first, 'First');
  await f.service.trash({ sessionId: first });
  advance(f.clock, 2 * DAY);

  const shortened = await f.service.updateConfig({ retentionDays: 1 });
  assert.equal(shortened.settings.retentionDays, 1);
  assert.equal(shortened.sweep.deleted, 1, 'shortening the deadline cleans the expired item immediately');
  assert.equal(shortened.items.length, 0);
  assert.deepEqual(ws.sessionIds, []);

  const second = 'session-config-2';
  await f.addSession(ws, second, 'Second');
  await f.service.trash({ sessionId: second });
  const disabled = await f.service.updateConfig({ retentionDays: 45, autoDelete: false });
  assert.equal(disabled.settings.retentionDays, 45);
  assert.equal(disabled.settings.autoDelete, false);
  assert.equal(disabled.items.length, 1);

  advance(f.clock, 50 * DAY);
  let result = await f.service.sweep('paused');
  assert.equal(result.deleted, 0, 'paused auto-delete leaves expired sessions in place');
  assert.equal((await f.service.getState()).items.length, 1);

  const enabled = await f.service.updateConfig({ autoDelete: true });
  assert.equal(enabled.sweep.deleted, 1, 're-enabling auto-delete triggers an immediate sweep');
  assert.equal(enabled.items.length, 0);
});

test('empty trash and permanent delete handle mixed live/non-live items; raw UUID ids are accepted', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-empty', 'Empty');
  const a = '877bf185-1111-4222-8333-444455556666';
  const b = 'session-empty-2';
  const c = 'session-live-3';
  const da = await f.addSession(ws, a, 'Raw UUID');
  const db = await f.addSession(ws, b, 'Normal');
  const dc = await f.addSession(ws, c, 'Running', { live: true });
  await f.service.trash({ sessionId: a });
  await f.service.trash({ sessionId: b });
  await assert.rejects(f.service.trash({ sessionId: c }), isCode('SESSION_IN_USE'));
  await assert.rejects(f.service.deletePermanent({ sessionId: c }), isCode('NOT_IN_TRASH'));
  let state = await f.service.getState();
  assert.equal(state.items.find((item) => item.sessionId === a).title, 'Raw UUID');
  assert.equal(state.items.length, 2);

  const emptied = await f.service.emptyTrash();
  assert.equal(emptied.deleted, 2);
  assert.equal(emptied.deferred, 0);
  assert.equal(emptied.remaining, 0);
  assert.equal(emptied.errors.length, 0);
  assert.equal(existsSync(da), false);
  assert.equal(existsSync(db), false);
  assert.equal(existsSync(dc), true, 'the refused live session was never moved or deleted');
  state = await f.service.getState();
  assert.equal(state.items.length, 0);

  f.sessions.live.delete(c);
  await assert.rejects(f.service.deletePermanent({ sessionId: c }), isCode('NOT_IN_TRASH'));
  await f.service.trash({ sessionId: c });
  const permanently = await f.service.deletePermanent({ sessionId: c });
  assert.equal(permanently.deleted, true);
  assert.equal(existsSync(dc), false);
  assert.equal((await f.service.getState()).items.length, 0);
});

test('a trashed session survives a registry cache reset and restores with a reindexed header', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-restart', 'Restart');
  const raw = '0d7d77a8-2222-4333-8444-555566667777';
  const rawDir = await f.addSession(ws, raw, 'Raw UUID session', { content: 'raw-log' });
  const normal = 'session-restart-2';
  const normalDir = await f.addSession(ws, normal, 'Normal session', { content: 'normal-log' });
  for (const id of [raw, normal]) {
    await f.registry.pinSession(id);
    await f.service.trash({ sessionId: id });
  }

  // Simulate closing/restarting DSH: the in-memory header index is gone and the
  // app's persisted listing cannot see trashed directories.
  f.registry.resetIndexCache();
  f.registry.hideStored = true;
  await assert.rejects(f.registry.readSessionHeader(raw));
  await f.service.restore({ sessionId: raw });
  assert.equal(await fs.readFile(path.join(rawDir, 'session.jsonl'), 'utf8'), 'raw-log');
  assert.deepEqual(ws.sessionIds, [raw]);
  assert.deepEqual(f.registry.pinnedSessionIds, [raw]);

  // A normal persisted header can also be re-read and indexed after restart.
  f.registry.hideStored = false;
  await f.service.restore({ sessionId: normal });
  assert.equal(await fs.readFile(path.join(normalDir, 'session.jsonl'), 'utf8'), 'normal-log');
  assert.deepEqual(ws.sessionIds, [normal, raw]);
  assert.deepEqual(f.registry.pinnedSessionIds, [normal, raw]);
  assert.equal((await f.service.getState()).items.length, 0);
});

test('a failed detach rolls back without hiding the session or writing a manifest entry', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-failure', 'Failure');
  const id = 'session-failure-1';
  const dir = await f.addSession(ws, id, 'Detach fails');
  ws.failDetachOnce = true;
  await assert.rejects(f.service.trash({ sessionId: id }), (error) => error instanceof RecycleError && /移入回收站失败/.test(error.message));
  assert.deepEqual(ws.sessionIds, [id]);
  assert.equal(existsSync(dir), true);
  assert.equal((await f.service.getState()).items.length, 0);

  await f.service.trash({ sessionId: id });
  assert.deepEqual(ws.sessionIds, []);
  assert.equal((await f.service.getState()).items.length, 1);
});

test('corrupt metadata is quarantined instead of silently overwritten', async (t) => {
  const f = await createFixture(t);
  await f.service.getState();
  const statePath = path.join(f.home, 'recycle-bin', 'state.json');
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, '{ definitely-not-json', 'utf8');
  const state = await f.service.getState();
  assert.equal(state.items.length, 0);
  const files = await fs.readdir(path.dirname(statePath));
  assert.ok(files.some((name) => name.startsWith('state.json.corrupt-')));
  assert.equal(files.includes('state.json'), false);
});

test('built-in scheduler sweeps shortly after startup and stops cleanly', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-timer', 'Timer');
  const id = 'session-timer-1';
  await f.addSession(ws, id, 'Should auto delete');
  await f.service.trash({ sessionId: id });
  advance(f.clock, 8 * DAY);
  const clockService = new RecycleBin({
    ctx: { sessions: f.sessions, workspaceRegistry: f.registry },
    home: f.home,
    now: () => f.clock.now,
    log: (level, message) => f.logs.push({ level, message }),
    startupDelayMs: 10,
    sweepIntervalMs: 5000,
  });
  clockService.start();
  for (let i = 0; i < 40 && !clockService.lastSweepAt; i += 1) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.ok(clockService.lastSweepAt, 'startup sweep ran');
  assert.equal(clockService.lastSweepResult.deleted, 1);
  assert.equal((await clockService.getState()).items.length, 0);
  await clockService.stop();
  assert.equal(clockService._timer, null);
  assert.equal(clockService._startupTimer, null);
});

test('host adapter takes the active profile home from ProfileContext, not environment or argv', async (t) => {
  const f = await createFixture(t, { homeName: '.dsh-next' });
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = path.join(f.root, 'wrong-home-from-env');
  t.after(() => {
    if (oldHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = oldHome;
  });
  const registered = [];
  const ctx = {
    profileContext: { home: f.home, dir: path.dirname(f.home) },
    get(name) {
      if (name === 'profileContext') return { home: f.home, dir: path.dirname(f.home) };
      if (name === 'workspaceRegistry') return f.registry;
      if (name === 'sessions') return f.sessions;
      return undefined;
    },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') t.after(dispose); },
    inject(names, callback) {
      const child = {
        get(name) { return name === 'agents' ? undefined : undefined; },
        effect(fn) { const dispose = fn(); if (typeof dispose === 'function') t.after(dispose); },
      };
      if (names.includes('webServer')) child.webServer = { register(route) { registered.push(route); return () => {}; } };
      callback(child);
    },
  };
  const plugin = applyPlugin(ctx);
  assert.equal(plugin.service.home, path.resolve(f.home));
  assert.equal(plugin.service.version, PLUGIN_VERSION);
  const manifest = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(PLUGIN_VERSION, manifest.version, 'startup log version must match the package manifest');
  assert.equal((await plugin.service.getState()).edition, 'community');
  assert.deepEqual(registered.map((route) => route.path), [
    '/api/dsh-recycle-bin/state', '/api/dsh-recycle-bin/config',
    '/api/dsh-recycle-bin/trash', '/api/dsh-recycle-bin/restore',
    '/api/dsh-recycle-bin/delete', '/api/dsh-recycle-bin/delete-now', '/api/dsh-recycle-bin/empty',
    '/api/dsh-recycle-bin/sweep',
  ]);
  await plugin.service.stop();
});

test('a session held only by the agent registry without a captured handle is refused', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-agent', 'Agent');
  const id = 'session-agent-only';
  const original = await f.addSession(ws, id, 'Agent still alive');
  const agents = new FakeSessions();
  agents.live.add(id);
  f.service.ctx = { ...f.service.ctx, agents };
  await assert.rejects(f.service.trash({ sessionId: id }), isCode('SESSION_IN_USE'));
  await assert.rejects(f.service.deletePermanent({ sessionId: id }), isCode('NOT_IN_TRASH'));
  assert.equal(existsSync(original), true);
  assert.deepEqual(ws.sessionIds, [id]);
  assert.equal((await f.service.getState()).items.length, 0);
});

test('unexpected host errors are logged but not leaked to the renderer toast', () => {
  const thrown = new Error('cannot get property "workspaceRegistry" without inject');
  const info = apiError(thrown);
  assert.equal(info.status, 500);
  assert.equal(info.code, 'INTERNAL_ERROR');
  assert.equal(info.error, '回收站操作失败，请稍后重试');
  assert.doesNotMatch(info.error, /workspaceRegistry|inject/);
  const expected = apiError(new RecycleError(409, 'SESSION_IN_USE', '会话仍在使用中'));
  assert.deepEqual(expected, { status: 409, code: 'SESSION_IN_USE', error: '会话仍在使用中' });
});

test('real Cordis-style contexts can be read through ctx.get without undeclared property access', async (t) => {
  const f = await createFixture(t);
  const ws = await f.registry.createWorkspace('ws-cordis', 'Cordis');
  const id = 'session-cordis-1';
  const original = await f.addSession(ws, id, 'Cordis service lookup');
  const services = new Map([
    ['workspaceRegistry', f.registry],
    ['sessions', f.sessions],
    ['agents', new FakeSessions()],
  ]);
  const strictCordisContext = new Proxy({}, {
    get(_target, property) {
      if (property === 'get') return (serviceName) => services.get(serviceName);
      throw new Error(`cannot get property "${String(property)}" without inject`);
    },
  });
  f.service.ctx = strictCordisContext;
  const trashed = await f.service.trash({ sessionId: id });
  assert.equal(trashed.item.live, false);
  assert.equal(existsSync(original), false);
  await f.service.restore({ sessionId: id });
  assert.deepEqual(ws.sessionIds, [id]);
  assert.equal(existsSync(original), true);
});

test('toast text and background use fixed pale-blue/high-contrast colors instead of theme tokens', async () => {
  const source = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  const baseRule = source.match(/['"]\.dsrb-toast\{([^'"]+)/)?.[1] ?? '';
  const errorRule = source.match(/['"]\.dsrb-toast\[data-kind="error"\]\{([^'"]+)/)?.[1] ?? '';
  assert.ok(baseRule.length > 0 && errorRule.length > 0);
  assert.doesNotMatch(baseRule, /var\(/);
  assert.doesNotMatch(errorRule, /var\(/);
  assert.match(baseRule, /background:#dbeafe !important/);
  assert.match(baseRule, /color:#1e3a8a !important/);
  assert.match(errorRule, /background:#fee2e2 !important/);
  assert.match(errorRule, /color:#7f1d1d !important/);
  assert.match(source, /toast\.style\.setProperty\('background-color', kind === 'error' \? '#fee2e2' : '#dbeafe', 'important'\)/);
  assert.match(source, /toast\.style\.setProperty\('color', kind === 'error' \? '#7f1d1d' : '#1e3a8a', 'important'\)/);
});
