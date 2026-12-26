import { RecycleBin, RecycleError, apiError } from './core.js';
import { installAgentCapture } from './capture.js';

export const name = 'dsh-recycle-bin';
export const inject = [];
export const PLUGIN_VERSION = '1.3.3';

const PREFIX = '/api/dsh-recycle-bin';
const MAX_BODY_BYTES = 64 * 1024;

function log(level, message) {
  const line = `[dsh-recycle-bin] ${message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.info(line);
}

function logFailure(scope, error, info) {
  const detail = error instanceof Error ? (error.stack || error.message) : String(error);
  for (const line of detail.split(/\r?\n/)) log('warn', `${scope} [${info.code}] ${line}`);
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new RecycleError(413, 'BODY_TOO_LARGE', '请求内容过大');
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RecycleError(400, 'INVALID_JSON', '请求不是有效的 JSON');
  }
}

function sendJson(res, status, payload, headOnly = false) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(headOnly ? undefined : body);
}

function createRoutes(service) {
  const post = (path, action) => ({
    kind: 'exact',
    path: `${PREFIX}/${path}`,
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '仅支持 POST 请求' });
          return;
        }
        const body = await readJsonBody(req);
        const result = await action(body);
        sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        const info = apiError(error);
        if (info.status >= 500) logFailure(path, error, info);
        sendJson(res, info.status, { ok: false, ...info });
      }
    },
  });

  return [
    {
      kind: 'exact',
      path: `${PREFIX}/state`,
      handler: async (req, res) => {
        try {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '仅支持 GET 请求' });
            return;
          }
          const state = await service.getState();
          sendJson(res, 200, { ok: true, ...state }, req.method === 'HEAD');
        } catch (error) {
          const info = apiError(error);
          logFailure('state', error, info);
          sendJson(res, info.status, { ok: false, ...info });
        }
      },
    },
    post('config', (body) => service.updateConfig(body)),
    post('trash', (body) => service.trash(body)),
    post('restore', (body) => service.restore(body)),
    post('delete', (body) => service.deletePermanent(body)),
    post('delete-now', async (body) => {
      const moved = await service.trash(body);
      const deleted = await service.deletePermanent({ sessionId: moved.item.sessionId });
      return { ...deleted, title: moved.item.title, trashedFirst: !moved.already };
    }),
    post('empty', () => service.emptyTrash()),
    post('sweep', () => service.sweep('manual')),
  ];
}

export function apply(ctx) {
  // The host's ProfileContext is the source of truth: the desktop app and the
  // community DSH NEXT build use different homes and can even run side by side.
  // Never infer the active profile from process.argv or a fixed ~/.dsh path.
  let home;
  try {
    const profile = (typeof ctx.get === 'function' ? ctx.get('profileContext') : null) ?? ctx.profileContext;
    if (profile && typeof profile.home === 'string' && profile.home.length > 0) home = profile.home;
  } catch {}
  const service = new RecycleBin({ ctx, home, log, version: PLUGIN_VERSION });

  ctx.effect(() => {
    service.start();
    return () => { void service.stop(); };
  });

  // Capture the real AgentHandles as conversations are created/resumed. This
  // is additive and transparent; if the service is unavailable the bin still
  // works for closed sessions and refuses to move attached ones.
  ctx.inject(['agents'], (actx) => {
    actx.effect(() => {
      const agents = (typeof actx.get === 'function' ? actx.get('agents') : null) ?? actx.agents;
      return installAgentCapture(agents, log);
    });
  });

  ctx.inject(['webServer'], (wctx) => {
    wctx.effect(() => {
      const disposers = createRoutes(service).map((route) => wctx.webServer.register(route));
      return () => {
        for (const dispose of disposers) {
          try { dispose?.(); } catch {}
        }
      };
    });
  });

  return { service };
}

export default { apply, inject, name };
