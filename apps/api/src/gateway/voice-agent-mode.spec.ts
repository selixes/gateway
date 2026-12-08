// Mock uuid since v10+ is ESM-only
let uuidCounter = 0;
jest.mock('uuid', () => ({
  v4: () => `voice-test-uuid-${++uuidCounter}`,
}));

import { EventEmitter } from 'events';
import {
  GatewayService,
  parseOverrides,
  isClientAbortError,
  DEFAULT_VOICE_TTFB_MS,
  MIN_VOICE_TTFB_MS,
  MAX_VOICE_TTFB_MS,
} from './gateway.service';
import { GatewayController } from './gateway.controller';
import * as openaiStreamMod from './streaming/providers/openai.stream';
import * as anthropicStreamMod from './streaming/providers/anthropic.stream';

function createMockPrisma() {
  const mockWorkflow = { id: 'wf-voice-1', name: 'Selixes Voice Gateway', organizationId: 'org-voice' };
  const mockRun = { id: 'run-voice-1', workflowId: 'wf-voice-1', status: 'PENDING' };
  return {
    workflow: {
      findFirst: jest.fn().mockResolvedValue(mockWorkflow),
    },
    workflowRun: {
      create: jest.fn().mockResolvedValue(mockRun),
      update: jest.fn().mockResolvedValue(mockRun),
    },
    executionEvent: {
      create: jest.fn().mockResolvedValue({}),
    },
    aITrace: {
      create: jest.fn().mockResolvedValue({}),
    },
    followUp: {
      create: jest.fn().mockResolvedValue({}),
    },
  } as any;
}

function createMockRedis() {
  return {
    isAvailable: () => true,
    isFallbackActive: () => false,
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
    hget: jest.fn().mockResolvedValue(null),
    hgetall: jest.fn().mockResolvedValue({}),
    hset: jest.fn().mockResolvedValue(undefined),
    expire: jest.fn().mockResolvedValue(undefined),
    hincrby: jest.fn().mockResolvedValue(1),
    hincrbyfloat: jest.fn().mockResolvedValue(1),
  } as any;
}

function createGatewayService(mockPrisma = createMockPrisma(), mockRedis = createMockRedis()) {
  return new GatewayService(
    mockPrisma,
    { record: async () => {} } as any,
    mockRedis,
    { recordSuccess: async () => {}, recordFailure: async () => {} } as any,
    { incrementFallbackMetric: () => {} } as any,
    { encrypt: (val: any) => val } as any,
    { publish: () => {} } as any,
    { isAvailable: () => false, generateEmbedding: async () => [], queryPinecone: async () => null, insertPinecone: async () => {} } as any,
    { sendFounderAlert: async () => {} } as any,
    { captureCheckpoint: jest.fn() } as any,
  );
}

describe('AI Voice Agent Mode', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('(a) Voice mode header parsing and clamping', () => {
    it('defaults isVoiceMode=false and voiceTtfbMs=800 when headers are absent', () => {
      const overrides = parseOverrides({});
      expect(overrides.isVoiceMode).toBe(false);
      expect(overrides.voiceTtfbMs).toBe(DEFAULT_VOICE_TTFB_MS);
    });

    it('parses X-Selixes-Mode: voice case-insensitively', () => {
      expect(parseOverrides({ 'X-Selixes-Mode': 'voice' }).isVoiceMode).toBe(true);
      expect(parseOverrides({ 'x-selixes-mode': 'VOICE' }).isVoiceMode).toBe(true);
      expect(parseOverrides({ 'X-SELIXES-MODE': '  Voice  ' }).isVoiceMode).toBe(true);
      expect(parseOverrides({ 'X-Selixes-Mode': 'text' }).isVoiceMode).toBe(false);
    });

    it('clamps X-Selixes-Voice-Ttfb-Ms to [300, 5000] and defaults invalid values to 800', () => {
      expect(parseOverrides({ 'X-Selixes-Voice-Ttfb-Ms': '50' }).voiceTtfbMs).toBe(MIN_VOICE_TTFB_MS);
      expect(parseOverrides({ 'x-selixes-voice-ttfb-ms': '299' }).voiceTtfbMs).toBe(MIN_VOICE_TTFB_MS);
      expect(parseOverrides({ 'X-Selixes-Voice-Ttfb-Ms': '300' }).voiceTtfbMs).toBe(300);
      expect(parseOverrides({ 'X-Selixes-Voice-Ttfb-Ms': '1250' }).voiceTtfbMs).toBe(1250);
      expect(parseOverrides({ 'X-Selixes-Voice-Ttfb-Ms': '5000' }).voiceTtfbMs).toBe(5000);
      expect(parseOverrides({ 'X-Selixes-Voice-Ttfb-Ms': '15000' }).voiceTtfbMs).toBe(MAX_VOICE_TTFB_MS);
      expect(parseOverrides({ 'X-Selixes-Voice-Ttfb-Ms': 'not-a-number' }).voiceTtfbMs).toBe(DEFAULT_VOICE_TTFB_MS);
    });
  });

  describe('(b) Barge-in client abort handling & circuit breaker protection', () => {
    it('does not trip the circuit breaker on repeated client-initiated aborts', async () => {
      const mockPrisma = createMockPrisma();
      const mockRedis = createMockRedis();
      const service = createGatewayService(mockPrisma, mockRedis);

      const body = {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Hello voice agent' }],
      };
      const headers = {
        'X-Selixes-Mode': 'voice',
        'x-selixes-continuity': 'false',
      };
      const apiKey = {
        id: 'key-voice-1',
        organizationId: 'org-voice',
        dailyRpmLimit: null,
        dailyTpmLimit: null,
        monthlyUsdCap: null,
      };

      // Simulate 8 consecutive client barge-ins (AbortController aborted mid-request)
      for (let i = 0; i < 8; i++) {
        const ac = new AbortController();
        setTimeout(() => ac.abort(), 15);
        await expect(service.handleChatCompletion(body, headers, apiKey, ac.signal)).rejects.toMatchObject({
          status: 499,
          code: 'CLIENT_ABORT',
        });
      }

      // Breaker must still be CLOSED — a normal request should succeed immediately
      const healthyRes = await service.handleChatCompletion(body, headers, apiKey);
      expect(healthyRes._meta.providerChain[0]).toBe('openai:200');
      expect(healthyRes.choices[0].message.content).toContain('Acme Corp');

      // Ensure no consecutive_failures were incremented for client barge-ins
      const failureCalls = (mockRedis.hincrby as jest.Mock).mock.calls.filter(
        ([, field]) => field === 'consecutive_failures',
      );
      expect(failureCalls).toHaveLength(0);
    });

    it('aborts upstream generator cleanly on streaming barge-in without billing extra tokens or tripping breakers', async () => {
      const mockPrisma = createMockPrisma();
      const mockRedis = createMockRedis();
      const service = createGatewayService(mockPrisma, mockRedis);
      const controller = new GatewayController(
        service,
        { getMetricsExposition: () => '' } as any,
        {} as any,
        mockPrisma,
        mockRedis,
        {} as any,
        {} as any,
      );

      let upstreamAborted = false;
      let tokensYielded = 0;

      jest.spyOn(openaiStreamMod, 'streamOpenAI').mockImplementation(async function* (_body, _timeout, _sim, signal) {
        yield { type: 'start', provider: 'openai', model: 'gpt-4o', latency: { ttftMs: 10 } };
        for (let i = 0; i < 20; i++) {
          if (signal?.aborted) {
            upstreamAborted = true;
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
          if (signal?.aborted) {
            upstreamAborted = true;
            return;
          }
          tokensYielded++;
          yield {
            type: 'token',
            content: `voice-token-segment-${i}-0123456789abcdefghijklmnopqrstuvwxyz `,
            provider: 'openai',
            model: 'gpt-4o',
          };
        }
        yield { type: 'end', provider: 'openai', model: 'gpt-4o' };
      });

      const resEmitter = new EventEmitter() as any;
      const chunks: string[] = [];
      resEmitter.setHeader = jest.fn();
      resEmitter.write = jest.fn((chunk: string) => {
        chunks.push(chunk);
        // Simulate caller barging in after receiving the first token chunk
        if (chunks.length >= 2) {
          setImmediate(() => resEmitter.emit('close'));
        }
        return true;
      });
      resEmitter.end = jest.fn();

      const req: any = {
        resolvedApiKey: { id: 'key-voice-stream', organizationId: 'org-voice' },
        on: jest.fn(),
      };

      await controller.chatCompletions(
        { model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'Stream this' }] } as any,
        { 'X-Selixes-Mode': 'voice' },
        req,
        resEmitter,
      );

      // Give microtasks/timers a moment to settle
      await new Promise((resolve) => setTimeout(resolve, 40));

      expect(upstreamAborted).toBe(true);
      expect(tokensYielded).toBeLessThan(10);
      expect(resEmitter.end).not.toHaveBeenCalled();
      expect(isClientAbortError({ code: 'ERR_CANCELED' })).toBe(true);
    });
  });

  describe('(c) Voice TTFB timeout triggering fast failover', () => {
    it('fails over from stalled primary provider to standby when voice TTFB timeout is exceeded', async () => {
      const mockPrisma = createMockPrisma();
      const mockRedis = createMockRedis();
      const service = createGatewayService(mockPrisma, mockRedis);

      let openaiAbortedOnTtfb = false;
      jest.spyOn(openaiStreamMod, 'streamOpenAI').mockImplementation(async function* (_body, _timeout, _sim, signal) {
        // Stall longer than the 300ms voice TTFB budget (while overall timeoutMs is 10000ms)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000);
          signal?.addEventListener(
            'abort',
            () => {
              openaiAbortedOnTtfb = true;
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        if (signal?.aborted) {
          return;
        }
        yield { type: 'start', provider: 'openai', model: 'gpt-4o', latency: { ttftMs: 2000 } };
      });

      jest.spyOn(anthropicStreamMod, 'streamAnthropic').mockImplementation(async function* () {
        yield { type: 'start', provider: 'anthropic', model: 'claude-sonnet-5-5', latency: { ttftMs: 20 } };
        yield { type: 'token', content: 'Fast voice fallback reply.', provider: 'anthropic', model: 'claude-sonnet-5-5' };
        yield { type: 'end', provider: 'anthropic', model: 'claude-sonnet-5-5' };
      });

      const started = Date.now();
      const handle = await service.handleChatCompletionStream(
        { model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'Quick voice response' }] },
        {
          'X-Selixes-Mode': 'Voice',
          'X-Selixes-Voice-Ttfb-Ms': '300',
          'x-selixes-failover-policy': 'openai->anthropic',
        },
        { id: 'key-voice-ttfb', organizationId: 'org-voice' },
      );

      const elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(1500);
      expect(openaiAbortedOnTtfb).toBe(true);
      expect(handle.getFinalProvider()).toBe('anthropic');
      expect(handle.providerChain).toEqual(['openai:504', 'anthropic:200']);

      const collected: string[] = [];
      for await (const chunk of handle.stream) {
        if (chunk.type === 'token' && chunk.content) {
          collected.push(chunk.content);
        }
      }
      expect(collected.join('')).toBe('Fast voice fallback reply.');
    });
  });
});
