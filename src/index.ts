#!/usr/bin/env node
// phi-gate — PHI-safe local LLM gateway
// OpenAI-compatible API that keeps health data in your perimeter.
//
// Usage: bun run src/index.ts
//        node --experimental-strip-types src/index.ts
//
// Environment variables (see .env.example):
//   PORT                 — listen port (default 8765)
//   LOCAL_URL            — Ollama base URL (default http://localhost:11434)
//   LOCAL_MODEL          — default Ollama model (default llama3.2)
//   CLOUD_URL            — optional cloud backend base URL
//   CLOUD_MODEL          — cloud model name
//   CLOUD_API_KEY        — cloud backend API key
//   CLOUD_BAA_ON_FILE    — set to 'true' if you have a signed BAA with the cloud provider
//   REQUIRE_BAA          — if 'true' (default), block cloud routes without a BAA on file
//   AUDIT_DIR            — directory for audit logs (default ./audit)
//   ADMIN_TOKEN          — bearer token for /audit/recent endpoint

import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { GatewayConfig, ChatCompletionRequest, Message } from './types.js';
import { resolveRoute, callBackend, normalizeResponse, checkLocalHealth } from './router.js';
import { redactMessages } from './redact.js';
import { writeAuditEntry, buildAuditEntry, sha256 } from './audit.js';

// ── Config ────────────────────────────────────────────────────────────────────

const config: GatewayConfig = {
  port: parseInt(process.env.PORT || '8765', 10),
  local: {
    type: 'local',
    url: process.env.LOCAL_URL || 'http://localhost:11434',
    model: process.env.LOCAL_MODEL || 'llama3.2',
  },
  cloud: process.env.CLOUD_URL
    ? {
        type: 'cloud',
        url: process.env.CLOUD_URL,
        model: process.env.CLOUD_MODEL || 'gpt-4o-mini',
        apiKey: process.env.CLOUD_API_KEY,
        baaOnFile: process.env.CLOUD_BAA_ON_FILE === 'true',
      }
    : undefined,
  requireBaaForCloud: process.env.REQUIRE_BAA !== 'false',
  auditDir: process.env.AUDIT_DIR || resolve(process.cwd(), 'audit'),
};

const ADMIN_TOKEN = process.env.ADMIN_TOKEN;

// ── Helpers ───────────────────────────────────────────────────────────────────

async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(data);
}

function getClientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string') return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function isPhiRequest(req: IncomingMessage): boolean {
  // Explicit opt-in via header (preferred) or query param
  const header = req.headers['x-phi-safe'];
  if (header === 'true' || header === '1') return true;
  const url = new URL(req.url || '/', `http://localhost`);
  return url.searchParams.get('phi') === 'true';
}

function requireAdmin(req: IncomingMessage): boolean {
  if (!ADMIN_TOKEN) return false;
  const auth = req.headers['authorization'];
  return auth === `Bearer ${ADMIN_TOKEN}`;
}

// ── Handlers ──────────────────────────────────────────────────────────────────

async function handleChatCompletions(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const requestId = randomUUID();
  const phiFlag = isPhiRequest(req);
  const clientIp = getClientIp(req);
  const startMs = Date.now();

  let body: ChatCompletionRequest;
  try {
    const raw = await readBody(req);
    body = JSON.parse(raw);
  } catch {
    return json(res, 400, { error: { message: 'Invalid JSON body', type: 'invalid_request_error' } });
  }

  if (!body.messages || !Array.isArray(body.messages)) {
    return json(res, 400, { error: { message: 'messages is required', type: 'invalid_request_error' } });
  }

  // Resolve route (phi policy enforced here)
  const route = await resolveRoute(config, phiFlag);

  if (route.type === 'rejected') {
    writeAuditEntry(buildAuditEntry({
      requestId,
      ts: new Date().toISOString(),
      routeType: 'rejected',
      model: body.model || 'unknown',
      phiFlag,
      promptText: JSON.stringify(body.messages),
      completionText: route.reason || '',
      redactionCount: 0,
      latencyMs: Date.now() - startMs,
      clientIp,
      metadata: { reason: route.reason },
    }));

    return json(res, 503, {
      error: {
        message: route.reason,
        type: 'service_unavailable',
        code: phiFlag ? 'phi_local_unavailable' : 'no_backend_available',
      },
    });
  }

  // Apply redaction for cloud routes
  let messages: Message[] = body.messages;
  let redactionCount = 0;

  if (route.type === 'cloud') {
    const { messages: redacted, totalRedactions } = redactMessages(body.messages);
    messages = redacted as Message[];
    redactionCount = totalRedactions;
  }

  // Call backend
  let rawResponse;
  try {
    rawResponse = await callBackend(route.backend!, messages, {
      temperature: body.temperature,
      max_tokens: body.max_tokens,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    writeAuditEntry(buildAuditEntry({
      requestId,
      ts: new Date().toISOString(),
      routeType: route.type,
      model: body.model || route.backend?.model || 'unknown',
      phiFlag,
      promptText: JSON.stringify(messages),
      completionText: '',
      redactionCount,
      latencyMs: Date.now() - startMs,
      clientIp,
      metadata: { error: errMsg },
    }));

    return json(res, 502, {
      error: { message: `Backend error: ${errMsg}`, type: 'backend_error' },
    });
  }

  const normalized = normalizeResponse(rawResponse.response, requestId);
  const completionText = normalized.choices?.[0]?.message?.content || '';

  writeAuditEntry(buildAuditEntry({
    requestId,
    ts: new Date().toISOString(),
    routeType: route.type,
    model: rawResponse.model,
    phiFlag,
    promptText: JSON.stringify(messages),
    completionText,
    redactionCount,
    latencyMs: Date.now() - startMs,
    clientIp,
  }));

  // Inject routing metadata into response headers (non-breaking)
  res.setHeader('X-PHI-Route', route.type);
  res.setHeader('X-Request-ID', requestId);
  if (redactionCount > 0) res.setHeader('X-Redaction-Count', redactionCount.toString());

  return json(res, 200, normalized);
}

async function handleModels(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Proxy model list from local Ollama
  try {
    const r = await fetch(`${config.local.url}/v1/models`, { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const data = await r.json();
      return json(res, 200, data);
    }
  } catch {}

  // Fallback: return configured model
  return json(res, 200, {
    object: 'list',
    data: [{ id: config.local.model, object: 'model', created: 0, owned_by: 'local' }],
  });
}

async function handleHealth(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  const localHealthy = await checkLocalHealth(config.local.url);

  return json(res, localHealthy ? 200 : 503, {
    status: localHealthy ? 'ok' : 'degraded',
    local: { url: config.local.url, model: config.local.model, healthy: localHealthy },
    cloud: config.cloud
      ? {
          url: config.cloud.url,
          model: config.cloud.model,
          baaOnFile: config.cloud.baaOnFile ?? false,
          requireBaa: config.requireBaaForCloud,
        }
      : null,
    version: '0.1.0',
  });
}

// ── Router ────────────────────────────────────────────────────────────────────

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url || '/', `http://localhost`);
  const method = req.method?.toUpperCase() || 'GET';
  const path = url.pathname;

  res.setHeader('X-Powered-By', 'phi-gate');

  try {
    if (method === 'POST' && path === '/v1/chat/completions') {
      return await handleChatCompletions(req, res);
    }

    if (method === 'GET' && path === '/v1/models') {
      return await handleModels(req, res);
    }

    if (method === 'GET' && path === '/health') {
      return await handleHealth(req, res);
    }

    if (method === 'GET' && path === '/audit/recent') {
      if (!requireAdmin(req)) {
        return json(res, 401, { error: { message: 'Unauthorized' } });
      }
      // Return today's audit file path — actual reading left to ops tooling
      const date = new Date().toISOString().slice(0, 10);
      const { auditDir } = config;
      return json(res, 200, { file: `${auditDir}/audit-${date}.jsonl`, note: 'Read the file directly' });
    }

    return json(res, 404, { error: { message: 'Not found' } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[phi-gate] unhandled error:', msg);
    return json(res, 500, { error: { message: 'Internal server error' } });
  }
});

// ── Start ─────────────────────────────────────────────────────────────────────

server.listen(config.port, () => {
  console.log(`phi-gate listening on http://localhost:${config.port}`);
  console.log(`  local backend : ${config.local.url} (model: ${config.local.model})`);
  if (config.cloud) {
    console.log(`  cloud backend : ${config.cloud.url} (model: ${config.cloud.model})`);
    console.log(`  BAA on file   : ${config.cloud.baaOnFile ?? false}`);
    console.log(`  require BAA   : ${config.requireBaaForCloud}`);
  } else {
    console.log(`  cloud backend : disabled`);
  }
  console.log(`  audit dir     : ${config.auditDir}`);
  console.log(`  phi=true      → local only (503 if local down)`);
});

server.on('error', (err) => {
  console.error('[phi-gate] server error:', err);
  process.exit(1);
});
