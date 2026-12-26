/**
 * Retain the AgentHandle returned by the host while a conversation is open.
 *
 * DSH's public API deliberately returns a bare Agent from agents.get(id); that
 * object cannot unregister the session. Only the AgentHandle originally
 * returned to the creator can do that. Wrapping the three creating methods is
 * therefore the smallest integration that lets the recycle bin release an
 * idle conversation without restarting DSH. The wrapper is transparent: it
 * returns the exact same handle to the caller and never delays the call.
 *
 * The state is process-wide and shared across hot reloads of this plugin.
 */
const CAPTURE_KEY = Symbol.for('dsh-recycle-bin.agent-capture.v1');
const HANDLE_METHODS = ['resume', 'create', 'createFromData'];
const ORIGINAL = Symbol.for('cordis.original');

/**
 * Cordis returns a fresh traceable Proxy on every `ctx.get(name)` call. Its
 * methods still work through the Proxy, but a WeakMap keyed by that Proxy
 * loses the registration as soon as the next lookup returns another wrapper.
 * Always key/install on the real service object behind `cordis.original`.
 */
export function canonicalService(service) {
  let current = service;
  for (let depth = 0; depth < 8 && current && (typeof current === 'object' || typeof current === 'function'); depth += 1) {
    let original;
    try { original = current[ORIGINAL]; } catch { break; }
    if (!original || original === current) break;
    current = original;
  }
  return current;
}

function captureState() {
  if (!globalThis[CAPTURE_KEY]) {
    globalThis[CAPTURE_KEY] = { services: new WeakMap() };
  }
  return globalThis[CAPTURE_KEY];
}

/** The live handle map for one AgentRegistry instance (never a serialized value). */
export function capturedHandles(agents) {
  agents = canonicalService(agents);
  if (!agents || (typeof agents !== 'object' && typeof agents !== 'function')) return new Map();
  const state = captureState();
  let service = state.services.get(agents);
  if (!service) {
    service = { refs: 0, handles: new Map(), saved: [] };
    state.services.set(agents, service);
  }
  return service.handles;
}

/** Whether this process has actually intercepted an AgentRegistry. */
export function hasAgentCapture(agents) {
  agents = canonicalService(agents);
  if (!agents) return false;
  const service = captureState().services.get(agents);
  return Boolean(service && service.refs > 0);
}

/**
 * @param {object} agents the host's agents service
 * @param {(level: string, message: string) => void} [logger]
 * @returns {() => void} idempotent disposer restoring the original methods
 */
export function installAgentCapture(agents, logger = () => {}) {
  agents = canonicalService(agents);
  if (!agents || (typeof agents !== 'object' && typeof agents !== 'function')) return () => {};
  const state = captureState();
  let service = state.services.get(agents);
  if (!service) {
    service = { refs: 0, handles: new Map(), saved: [] };
    state.services.set(agents, service);
  }
  service.refs += 1;
  if (service.refs > 1) {
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      releaseService(agents, service, logger);
    };
  }

  for (const kind of HANDLE_METHODS) {
    let original;
    try { original = agents[kind]; } catch { continue; }
    if (typeof original !== 'function') continue;
    let hadOwn = false;
    try { hadOwn = Object.prototype.hasOwnProperty.call(agents, kind); } catch {}
    const wrapped = async function (...args) {
      const handle = await original.apply(this, args);
      try {
        const id = handle?.agent?.id ?? handle?.sessionId ?? handle?.id;
        if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id)) {
          service.handles.set(id, handle);
        }
      } catch {}
      return handle;
    };
    try {
      agents[kind] = wrapped;
      service.saved.push({ kind, original, wrapped, hadOwn });
    } catch (error) {
      try { logger('warn', `无法拦截 agents.${kind}，已打开的会话将需要重启 DSH 才能释放：${error?.message ?? error}`); } catch {}
    }
  }
  // Even a registry with none of the known methods still owns a map so the
  // core can query it uniformly. No host object is modified in that case.

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    releaseService(agents, service, logger);
  };
}

function releaseService(agents, service, logger) {
  service.refs -= 1;
  if (service.refs > 0) return;
  for (const saved of service.saved) {
    try {
      let current;
      try { current = agents[saved.kind]; } catch {}
      // If another integration replaced the property after us, leave it alone.
      if (current !== saved.wrapped) continue;
      if (saved.hadOwn) agents[saved.kind] = saved.original;
      else delete agents[saved.kind];
    } catch (error) {
      try { logger('warn', `恢复 agents.${saved.kind} 失败：${error?.message ?? error}`); } catch {}
    }
  }
  service.saved.length = 0;
  service.handles.clear();
  captureState().services.delete(agents);
}
