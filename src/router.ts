// Backend router — enforces PHI routing policy
//
// Core rule: if phi=true, the request MUST route to local Ollama.
// If local is unhealthy and phi=true, we 503 — never silently fall through to cloud.
// Cloud routing only happens when phi is explicitly false and cloud is configured.

import type { BackendConfig, GatewayConfig, Message, ChatCompletionResponse } from './types.js';
import { randomUUID } from 'node:crypto';

export interface RouteResult {
  type: 'local' | 'cloud' | 'rejected';
  backend?: BackendConfig;
  reason?: string;
}

export async function checkLocalHealth(localUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${localUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function resolveRoute(config: GatewayConfig, phiFlag: boolean): Promise<RouteResult> {
  // PHI=true: local only, no exceptions
  if (phiFlag) {
    const healthy = await checkLocalHealth(config.local.url);
    if (!healthy) {
      return {
        type: 'rejected',
        reason: 'phi=true but local backend is unhealthy — refusing to route to cloud',
      };
    }
    return { type: 'local', backend: config.local };
  }

  // PHI=false (or unset): try local first, fall back to cloud if configured
  const localHealthy = await checkLocalHealth(config.local.url);
  if (localHealthy) {
    return { type: 'local', backend: config.local };
  }

  // Fall back to cloud
  if (!config.cloud) {
    return { type: 'rejected', reason: 'local backend unhealthy and no cloud backend configured' };
  }

  if (config.requireBaaForCloud && !config.cloud.baaOnFile) {
    return {
      type: 'rejected',
      reason: 'cloud backend requires BAA but CLOUD_BAA_ON_FILE is not set to true',
    };
  }

  return { type: 'cloud', backend: config.cloud };
}

export async function callOllama(
  backendUrl: string,
  model: string,
  messages: Message[],
  options: { temperature?: number; max_tokens?: number; stream?: boolean } = {}
): Promise<ChatCompletionResponse> {
  const body = {
    model,
    messages,
    stream: false,
    options: {
      temperature: options.temperature ?? 0.7,
      num_predict: options.max_tokens ?? 2048,
    },
  };

  const res = await fetch(`${backendUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Ollama error ${res.status}: ${text}`);
  }

  return res.json() as Promise<ChatCompletionResponse>;
}

export async function callOpenAI(
  baseUrl: string,
  apiKey: string,
  model: string,
  messages: Message[],
  options: { temperature?: number; max_tokens?: number } = {}
): Promise<ChatCompletionResponse> {
  const body = {
    model,
    messages,
    temperature: options.temperature ?? 0.7,
    max_tokens: options.max_tokens ?? 2048,
  };

  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Cloud backend error ${res.status}: ${text}`);
  }

  return res.json() as Promise<ChatCompletionResponse>;
}

export async function callBackend(
  backend: BackendConfig,
  messages: Message[],
  options: { temperature?: number; max_tokens?: number } = {}
): Promise<{ response: ChatCompletionResponse; model: string }> {
  const model = backend.model || 'llama3.2';

  if (backend.type === 'local') {
    const response = await callOllama(backend.url, model, messages, options);
    return { response, model: response.model || model };
  }

  // Cloud backend (OpenAI-compatible)
  if (!backend.apiKey) throw new Error('Cloud backend requires an API key');
  const response = await callOpenAI(backend.url, backend.apiKey, model, messages, options);
  return { response, model: response.model || model };
}

export function normalizeResponse(raw: ChatCompletionResponse, requestId: string): ChatCompletionResponse {
  return {
    id: raw.id || `chatcmpl-${requestId}`,
    object: 'chat.completion',
    created: raw.created || Math.floor(Date.now() / 1000),
    model: raw.model,
    choices: raw.choices,
    usage: raw.usage,
  };
}
