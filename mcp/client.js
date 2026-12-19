// Loopback HTTP client for the MCP layer.
//
// Every MCP tool talks to the running 3D Gen Studio backend through its own
// REST API (the exact contract the React frontend uses) instead of importing
// storage.js directly. This keeps SQLite behind a single process and reuses
// the existing route handlers unchanged, so the MCP layer stays a thin shell.
import { Buffer } from 'node:buffer';

export function createApiClient(baseUrl, { fetch: fetchImpl = globalThis.fetch, validateAssetPath = () => {}, sseTimeoutMs, sseError } = {}) {
  const base = String(baseUrl || 'http://127.0.0.1:3001').replace(/\/+$/, '');

  async function parseJsonResponse(res, fallbackMessage) {
    if (res.status === 204) return { ok: true };
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `${fallbackMessage} (HTTP ${res.status})`);
    }
    return data;
  }

  async function apiJson(method, apiPath, { body, query, signal } = {}) {
    const url = new URL(`${base}/api${apiPath}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const res = await fetchImpl(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      ...(signal ? { signal } : {})
    });
    return parseJsonResponse(res, `${method} /api${apiPath} failed`);
  }

  async function apiForm(method, apiPath, formData, { signal } = {}) {
    const res = await fetchImpl(`${base}/api${apiPath}`, { method, body: formData, ...(signal ? { signal } : {}) });
    return parseJsonResponse(res, `${method} /api${apiPath} failed`);
  }

  // Parse an SSE byte stream, invoking onData for each `data:` JSON payload.
  // Heartbeat comments (`: keep-alive`) and malformed frames are skipped.
  async function readSseStream(stream, onData) {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const handleEvent = raw => {
      for (const line of raw.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try {
          if (onData(JSON.parse(line.slice(5).trim())) === true) return true;
        } catch {
          // Non-JSON data frame — ignore.
        }
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let separator;
      while ((separator = /\r?\n\r?\n/.exec(buffer)) !== null) {
        if (handleEvent(buffer.slice(0, separator.index))) {
          void reader.cancel().catch(() => {});
          return;
        }
        buffer = buffer.slice(separator.index + separator[0].length);
      }
    }
    if (buffer.trim()) handleEvent(buffer);
  }

  // POST to an endpoint that answers with an SSE stream (the mesh tool
  // proxies). onProgress receives every `progress` event; resolves with the
  // terminal `done` event; throws on an `error` event. The request body is a
  // parameter because not every tool takes an upload — a procedural tree's spec
  // IS its input, and it posts JSON.
  async function apiSse(apiPath, init, onProgress) {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'text/event-stream');
    const signal = sseTimeoutMs === undefined ? undefined : AbortSignal.timeout(sseTimeoutMs);
    const res = await fetchImpl(`${base}/api${apiPath}`, { method: 'POST', ...init, headers, signal }).catch(error => {
      if (signal?.aborted && sseError) throw sseError('TIMEOUT', apiPath);
      throw error;
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const detail = data?.detail ? `: ${JSON.stringify(data.detail)}` : '';
      throw new Error((data?.error || `POST /api${apiPath} failed (HTTP ${res.status})`) + detail);
    }

    let doneEvent = null;
    let errorEvent = null;
    try {
      await readSseStream(res.body, evt => {
        if (evt?.type === 'done') doneEvent = evt;
        else if (evt?.type === 'error') errorEvent = evt;
        else if (evt?.type === 'progress') onProgress?.(evt);
        return Boolean(doneEvent || errorEvent);
      });
    } catch (error) {
      if (sseError) throw sseError(signal?.aborted ? 'TIMEOUT' : 'UNREACHABLE', apiPath);
      throw error;
    }

    if (errorEvent) throw sseError?.('LOCAL_TOOL_FAILED', apiPath) ?? new Error(errorEvent.detail || 'The mesh tool reported an error.');
    if (!doneEvent) throw sseError?.('INVALID_RESPONSE', apiPath) ?? new Error('The mesh tool finished without returning a result.');
    return doneEvent;
  }

  const apiFormSse = (apiPath, formData, onProgress) =>
    apiSse(apiPath, { body: formData }, onProgress);

  const apiJsonSse = (apiPath, body, onProgress) =>
    apiSse(apiPath, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {})
    }, onProgress);

  // Subscribe to a long-lived SSE endpoint. Events are delivered to onData
  // until close() is called or the stream ends (onEnd fires on unexpected end).
  function subscribeSse(apiPath, onData, { onEnd } = {}) {
    const controller = new AbortController();
    (async () => {
      const res = await fetchImpl(`${base}/api${apiPath}`, {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`SSE /api${apiPath} failed (HTTP ${res.status})`);
      await readSseStream(res.body, event => { onData(event); });
      throw new Error(`SSE /api${apiPath} ended unexpectedly`);
    })().catch(err => {
      if (!controller.signal.aborted) onEnd?.(err);
    }).finally(() => controller.abort());
    return { close: () => controller.abort() };
  }

  // Public URL for a stored asset file. Asset records carry both `filePath`
  // ("data/assets/meshes/x.glb", storage-prefixed) and `filename`
  // ("meshes/x.glb", relative to the served assets dir) — accept either.
  function assetUrl(filePath) {
    const relative = String(filePath || '').replace(/^\/+/, '').replace(/^data\/assets\//, '');
    return `${base}/assets/${relative}`;
  }

  // Download a stored asset file as a Buffer.
  async function fetchAssetBuffer(filePath, { signal } = {}) {
    validateAssetPath(filePath);
    const url = assetUrl(filePath);
    const res = await (signal ? fetchImpl(url, { signal }) : fetchImpl(url));
    if (!res.ok) throw new Error(`Failed to read asset file "${filePath}" (HTTP ${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  async function fetchMotionBuffer(file) {
    if (!/^[a-z0-9-]+\.glb$/i.test(file)) throw new Error('Invalid motion library file');
    const res = await fetchImpl(`${base}/resources/animations/${file}`);
    if (!res.ok) throw new Error(`Could not load the motion library file ${file} (HTTP ${res.status}).`);
    return Buffer.from(await res.arrayBuffer());
  }

  async function fetchVfxSpriteBuffer(file) {
    if (!/^[a-z0-9][a-z0-9_-]{0,60}\.(png|jpg|jpeg|webp|glb|gltf)$/i.test(file)) {
      throw new Error('Invalid VFX preset asset file');
    }
    const res = await fetchImpl(`${base}/resources/vfx/assets/${encodeURIComponent(file)}`);
    if (!res.ok) throw new Error(`Could not read the bundled file "${file}" (HTTP ${res.status}).`);
    return Buffer.from(await res.arrayBuffer());
  }

  return { base, apiJson, apiForm, apiFormSse, apiJsonSse, subscribeSse, assetUrl, fetchAssetBuffer, fetchMotionBuffer, fetchVfxSpriteBuffer };
}

// ---------------------------------------------------------------------------
// Tool plumbing shared by every tools/*.js module.

export function jsonResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value ?? null, null, 2) }] };
}

// A registration describes the callable operation and its optional MCP presentation.
// CLI callers execute run directly; only the MCP registrar applies the envelope.
export function defineOperation(run, render, renderError) {
  return { run, render, renderError };
}

// Expected operation failures have a transport-independent code.
export class OperationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function mcpRegistrar(server) {
  return (name, metadata, { run, render, renderError }) =>
    server.registerTool(name, metadata, toolHandler(run, render, renderError));
}

// Wrap a tool implementation: resolve to a JSON text result, surface thrown
// errors as MCP tool errors (isError) instead of protocol-level failures.
export function toolHandler(fn, render = jsonResult, renderError = err => ({
  isError: true, content: [{ type: 'text', text: String(err?.message || err) }]
})) {
  return async (args, extra) => {
    try {
      return render(await fn(args ?? {}, extra));
    } catch (err) {
      return renderError(err);
    }
  };
}

// Progress reporter bound to the caller's progressToken (no-op when the client
// didn't request progress). progress/total follow MCP semantics.
export function createProgressReporter(extra) {
  const token = extra?._meta?.progressToken;
  if (token === undefined || token === null) {
    return async () => {};
  }
  return async (progress, total, message) => {
    try {
      await extra.sendNotification({
        method: 'notifications/progress',
        params: {
          progressToken: token,
          progress,
          ...(total !== undefined && total !== null ? { total } : {}),
          ...(message ? { message } : {})
        }
      });
    } catch {
      // Client disconnected or transport closed — progress is best-effort.
    }
  };
}

// Locate an asset anywhere in a project's asset tree (top-level assets plus
// nested edits/versions/children). Throws with a hint when the id is unknown.
export async function findProjectAsset(api, projectId, assetId) {
  const assets = await api.apiJson('GET', '/assets', { query: { projectId } });
  const flat = [];
  const visit = asset => {
    if (!asset) return;
    flat.push(asset);
    for (const key of ['edits', 'versions', 'children']) {
      if (Array.isArray(asset[key])) asset[key].forEach(visit);
    }
  };
  (Array.isArray(assets) ? assets : []).forEach(visit);
  const asset = flat.find(a => Number(a?.id) === Number(assetId));
  if (!asset) throw new OperationError('NOT_FOUND', `Asset ${assetId} not found in project ${projectId} (use list_assets to find valid ids).`);
  if (!asset.filename && !asset.filePath) throw new OperationError('INVALID_ARGUMENT', `Asset ${assetId} has no stored file.`);
  return asset;
}

// Attach a public URL to an asset record (and its nested edits/versions when
// present) so MCP clients can download files without base64 round-trips.
export function withAssetUrls(api, asset) {
  if (!asset || typeof asset !== 'object') return asset;
  const out = { ...asset };
  const file = out.filename || out.filePath;
  if (file) out.url = api.assetUrl(file);
  if (out.thumbnail) out.thumbnailUrl = api.assetUrl(out.thumbnail);
  for (const key of ['edits', 'versions', 'children']) {
    if (Array.isArray(out[key])) out[key] = out[key].map(item => withAssetUrls(api, item));
  }
  return out;
}
