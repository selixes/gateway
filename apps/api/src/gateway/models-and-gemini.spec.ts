let uuidCounter = 0;
jest.mock('uuid', () => ({
  v4: () => `models-test-uuid-${++uuidCounter}`,
}));

import axios from 'axios';
import { GatewayService } from './gateway.service';
import { streamGemini } from './streaming/providers/gemini.stream';

function createGatewayService() {
  return new GatewayService(
    {} as any,
    { record: async () => {} } as any,
    {
      isAvailable: () => false,
      isFallbackActive: () => true,
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    } as any,
    { recordSuccess: async () => {}, recordFailure: async () => {} } as any,
    { incrementFallbackMetric: () => {} } as any,
    { encrypt: (val: any) => val } as any,
    { publish: () => {} } as any,
    { isAvailable: () => false, generateEmbedding: async () => [], queryPinecone: async () => null, insertPinecone: async () => {} } as any,
    { sendFounderAlert: async () => {} } as any,
    { captureCheckpoint: jest.fn() } as any,
  );
}

describe('Dynamic /v1/models & Gemini adapter', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_BASE_URL;
    delete process.env.GEMINI_MODEL;
    delete process.env.OLLAMA_URL;
    delete process.env.LOCAL_LLM_URL;
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it('fetches latest models dynamically from all configured providers and caches results', async () => {
    process.env.OPENAI_API_KEY = 'sk-openai-test';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    process.env.GEMINI_API_KEY = 'AIza-gemini-test';
    process.env.OLLAMA_URL = 'http://localhost:11434';

    const getSpy = jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.includes('api.openai.com/v1/models')) {
        return { data: { data: [{ id: 'gpt-4.1', created: 1740000000, owned_by: 'openai' }] } } as any;
      }
      if (url.includes('api.anthropic.com/v1/models')) {
        return {
          data: {
            data: [{ id: 'claude-sonnet-4-5', created_at: '2026-01-01T00:00:00Z', display_name: 'Claude Sonnet 4.5' }],
          },
        } as any;
      }
      if (url.includes('generativelanguage.googleapis.com/v1beta/models')) {
        return {
          data: {
            models: [
              {
                name: 'models/gemini-3.5-flash-lite',
                displayName: 'Gemini 3.5 Flash Lite',
                supportedGenerationMethods: ['generateContent'],
              },
              {
                name: 'models/embedding-001',
                supportedGenerationMethods: ['embedContent'],
              },
            ],
          },
        } as any;
      }
      if (url.includes('localhost:11434/api/tags')) {
        return {
          data: {
            models: [{ name: 'llama3.3:latest', modified_at: '2026-01-02T00:00:00Z' }],
          },
        } as any;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const service = createGatewayService();
    const first = await service.listModels();

    expect(first.object).toBe('list');
    expect(first.cached).toBe(false);
    expect(first.data.map((m) => m.id)).toEqual([
      'gpt-4.1',
      'claude-sonnet-4-5',
      'gemini-3.5-flash-lite',
      'llama3.3:latest',
    ]);
    expect(first.providers.openai).toEqual({ status: 'ok', count: 1 });
    expect(first.providers.anthropic).toEqual({ status: 'ok', count: 1 });
    expect(first.providers.gemini).toEqual({ status: 'ok', count: 1 });
    expect(first.providers.ollama).toEqual({ status: 'ok', count: 1 });
    expect(getSpy).toHaveBeenCalledTimes(4);

    const second = await service.listModels();
    expect(second.cached).toBe(true);
    expect(getSpy).toHaveBeenCalledTimes(4);

    const refreshed = await service.listModels(true);
    expect(refreshed.cached).toBe(false);
    expect(getSpy).toHaveBeenCalledTimes(8);
  });

  it('isolates provider failures while returning models from healthy providers', async () => {
    process.env.OPENAI_API_KEY = 'sk-openai-test';
    process.env.GEMINI_API_KEY = 'AIza-gemini-test';

    jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.includes('api.openai.com/v1/models')) {
        throw new Error('OpenAI 401');
      }
      if (url.includes('generativelanguage.googleapis.com/v1beta/models')) {
        return {
          data: {
            models: [
              {
                name: 'models/gemini-3.5-flash-lite',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          },
        } as any;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const service = createGatewayService();
    const result = await service.listModels();

    expect(result.data.map((m) => m.id)).toEqual(['gemini-3.5-flash-lite']);
    expect(result.providers.openai.status).toBe('error');
    expect(result.providers.gemini).toEqual({ status: 'ok', count: 1 });
  });

  it('streamGemini passes through gemini-3.5-flash-lite to v1beta/openai/chat/completions', async () => {
    process.env.GEMINI_API_KEY = 'AIza-gemini-test';

    async function* sseLines() {
      yield Buffer.from('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n');
      yield Buffer.from('data: [DONE]\n\n');
    }

    const postSpy = jest.spyOn(axios, 'post').mockResolvedValue({
      data: sseLines(),
    } as any);

    const chunks: any[] = [];
    for await (const chunk of streamGemini({ model: 'gemini-3.5-flash-lite', messages: [{ role: 'user', content: 'hi' }] }, 5000)) {
      chunks.push(chunk);
    }

    expect(postSpy).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      expect.objectContaining({ model: 'gemini-3.5-flash-lite', stream: true }),
      expect.any(Object),
    );
    expect(chunks.some((c) => c.type === 'token' && c.content === 'OK')).toBe(true);
  });
});
