// Shared types for phi-gate

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionRequest {
  model: string;
  messages: Message[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  [key: string]: unknown;
}

export interface ChatCompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: Message;
    finish_reason: 'stop' | 'length';
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface BackendConfig {
  type: 'local' | 'cloud';
  url: string;
  model: string;
  apiKey?: string;
  baaOnFile?: boolean;
}

export interface GatewayConfig {
  port: number;
  local: BackendConfig;
  cloud?: BackendConfig;
  requireBaaForCloud: boolean;
  auditDir: string;
}

export interface AuditEntry {
  requestId: string;
  ts: string;
  routeType: 'local' | 'cloud' | 'rejected';
  model: string;
  phiFlag: boolean;
  promptHash: string;
  completionHash: string;
  redactionCount: number;
  latencyMs: number;
  clientIp?: string;
  metadata?: Record<string, unknown>;
}
