import { registerAs } from '@nestjs/config';

export interface AiProviderConfig {
  name: string;
  apiKey?: string;
  model: string;
  apiUrl: string;
}

const parseFallbackOrder = (raw?: string): string[] =>
  (raw || 'xai')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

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
}));
