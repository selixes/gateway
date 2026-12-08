export interface StreamChunk {
  type: 'start' | 'token' | 'tool_calls' | 'end' | 'error' | 'usage';
  content?: string;
  toolCalls?: any[];
  provider?: string;
  model?: string;
  finishReason?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  latency?: {
    ttftMs?: number;
    generationMs?: number;
  };
  raw?: any;
}
