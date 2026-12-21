import { registerAs } from '@nestjs/config';

export interface AiProviderConfig {
  name: string;
  apiKey?: string;
  model: string;
  apiUrl: string;
}

export interface AiProviderCapabilities {
  provider: string;
  model: string;
  streaming: boolean;
  toolCalling: boolean;
  vision: boolean;
  jsonMode: boolean;
  maxContextTokens: number;
  maxOutputTokens: number;
}

export class ProviderConfigurationError extends Error {
  constructor(
    public readonly provider: string,
    message: string,
  ) {
    super(`Provider configuration error (${provider}): ${message}`);
    this.name = 'ProviderConfigurationError';
  }
}

const CAPABILITY_KEYS: ReadonlyArray<keyof AiProviderCapabilities> = [
  'provider',
  'model',
  'streaming',
  'toolCalling',
  'vision',
  'jsonMode',
  'maxContextTokens',
  'maxOutputTokens',
];

const BOOLEAN_CAPABILITIES = [
  'streaming',
  'toolCalling',
  'vision',
  'jsonMode',
] as const;

const NUMERIC_CAPABILITIES = ['maxContextTokens', 'maxOutputTokens'] as const;

/**
 * Validates raw capability data returned by a provider adapter and returns a
 * typed capability description. Unknown keys or malformed values are surfaced
 * as a ProviderConfigurationError.
 */
export function parseProviderCapabilities(
  provider: string,
  raw: unknown,
): AiProviderCapabilities {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProviderConfigurationError(
      provider,
      'capability description must be an object',
    );
  }

  const record = raw as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!CAPABILITY_KEYS.includes(key as keyof AiProviderCapabilities)) {
      throw new ProviderConfigurationError(
        provider,
        `unknown capability field "${key}"`,
      );
    }
  }

  for (const key of CAPABILITY_KEYS) {
    if (!(key in record) || record[key] === undefined) {
      throw new ProviderConfigurationError(
        provider,
        `missing capability field "${key}"`,
      );
    }
  }

  if (typeof record.provider !== 'string' || record.provider.length === 0) {
    throw new ProviderConfigurationError(
      provider,
      'capability field "provider" must be a non-empty string',
    );
  }

  if (typeof record.model !== 'string' || record.model.length === 0) {
    throw new ProviderConfigurationError(
      provider,
      'capability field "model" must be a non-empty string',
    );
  }

  for (const key of BOOLEAN_CAPABILITIES) {
    if (typeof record[key] !== 'boolean') {
      throw new ProviderConfigurationError(
        provider,
        `capability field "${key}" must be a boolean`,
      );
    }
  }

  for (const key of NUMERIC_CAPABILITIES) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new ProviderConfigurationError(
        provider,
        `capability field "${key}" must be a positive number`,
      );
    }
  }

  return {
    provider: record.provider,
    model: record.model,
    streaming: record.streaming as boolean,
    toolCalling: record.toolCalling as boolean,
    vision: record.vision as boolean,
    jsonMode: record.jsonMode as boolean,
    maxContextTokens: record.maxContextTokens as number,
    maxOutputTokens: record.maxOutputTokens as number,
  };
}

/**
 * Selects the first provider whose declared capabilities satisfy the required
 * capability set, preserving the configured fallback order.
 */
export function selectProviderByCapabilities(
  capabilities: ReadonlyArray<AiProviderCapabilities>,
  required: Partial<
    Pick<
      AiProviderCapabilities,
      'streaming' | 'toolCalling' | 'vision' | 'jsonMode'
    >
  > & { minContextTokens?: number },
): AiProviderCapabilities | undefined {
  return capabilities.find((capability) => {
    if (required.streaming && !capability.streaming) return false;
    if (required.toolCalling && !capability.toolCalling) return false;
    if (required.vision && !capability.vision) return false;
    if (required.jsonMode && !capability.jsonMode) return false;
    if (
      required.minContextTokens !== undefined &&
      capability.maxContextTokens < required.minContextTokens
    ) {
      return false;
    }
    return true;
  });
}

const parseFallbackOrder = (raw?: string): string[] =>
  (raw || 'xai')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

const DEFAULT_CAPABILITIES: Record<string, AiProviderCapabilities> = {
  xai: {
    provider: 'xai',
    model: process.env.XAI_MODEL || 'grok-2-1212',
    streaming: true,
    toolCalling: true,
    vision: false,
    jsonMode: true,
    maxContextTokens: 131072,
    maxOutputTokens: 8192,
  },
  openai: {
    provider: 'openai',
    model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    streaming: true,
    toolCalling: true,
    vision: true,
    jsonMode: true,
    maxContextTokens: 128000,
    maxOutputTokens: 16384,
  },
};

const parseCapabilities = (
  provider: string,
  raw?: string,
): AiProviderCapabilities => {
  if (!raw) {
    return DEFAULT_CAPABILITIES[provider];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProviderConfigurationError(
      provider,
      'capability description is not valid JSON',
    );
  }
  return parseProviderCapabilities(provider, parsed);
};

export const xaiConfig = registerAs('xai', () => ({
  apiKey: process.env.XAI_API_KEY,
  model: process.env.XAI_MODEL || 'grok-2-1212',
  apiUrl: 'https://api.x.ai/v1/chat/completions',
  fallbackOrder: parseFallbackOrder(process.env.AI_PROVIDER_FALLBACK_ORDER),
  unhealthyThreshold: Number(process.env.AI_PROVIDER_UNHEALTHY_THRESHOLD || 3),
  cooldownMs: Number(process.env.AI_PROVIDER_COOLDOWN_MS || 30000),
  providers: {
    xai: {
      name: 'xai',
      apiKey: process.env.XAI_API_KEY,
      model: process.env.XAI_MODEL || 'grok-2-1212',
      apiUrl: 'https://api.x.ai/v1/chat/completions',
    },
    openai: {
      name: 'openai',
      apiKey: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      apiUrl:
        process.env.OPENAI_API_URL ||
        'https://api.openai.com/v1/chat/completions',
    },
  } as Record<string, AiProviderConfig>,
  capabilities: {
    xai: parseCapabilities('xai', process.env.XAI_CAPABILITIES),
    openai: parseCapabilities('openai', process.env.OPENAI_CAPABILITIES),
  } as Record<string, AiProviderCapabilities>,
}));
