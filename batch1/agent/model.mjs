/**
 * 实验6 2.3：模型客户端
 *
 * real —— 调用支持工具调用的模型接口（OpenAI 兼容 / 实测 DeepSeek 的 chat/completions + tools）。
 *         只发送 system 任务说明 + 对话历史 + 工具清单；密钥只在服务端，不写进对话与日志。
 * mock —— 无需密钥的"脚本模型"：按预设脚本返回工具调用或最终回答，用于离线跑通链路
 *         和模拟异常（参数错误、工具异常、步数上限、人工确认）。它不评价回答质量。
 *
 * 统一返回 {content, rawToolCalls, toolCalls[], usage, latencyMs, model, ok}，
 * 让 Harness 不用关心到底是真模型还是脚本模型。
 */
import process from 'node:process';

export class ModelError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ModelError';
    this.code = code;
    this.extra = extra;
  }
}

export function normalizeToolCalls(rawToolCalls = []) {
  return rawToolCalls.map((tc, i) => {
    const name = tc?.function?.name;
    const argsText = tc?.function?.arguments ?? '';
    let args = null;
    let parseError = null;
    try {
      args = JSON.parse(argsText);
    } catch (err) {
      parseError = err.message;
    }
    return { index: i, id: tc?.id ?? `call_${i}`, name, argsText, args, parseError };
  });
}

export function createModelClient({
  mode = 'real',
  baseUrl = process.env.ZS_LLM_BASE_URL ?? 'https://api.deepseek.com/v1',
  model = process.env.ZS_LLM_MODEL ?? 'deepseek-chat',
  apiKey = process.env.DEEPSEEK_API_KEY ?? '',
  timeoutMs = Number(process.env.ZS_LLM_TIMEOUT_MS ?? 20000),
  retries = 1,
  temperature = 0.2,
  maxTokens = 900,
  now = () => Date.now(),
} = {}) {
  if (mode === 'real' && !apiKey) throw new Error('real 模式需要 DEEPSEEK_API_KEY（或把模式切换为 mock）');

  async function once(messages, tools) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          tools,
          tool_choice: 'auto',
          stream: false,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = new ModelError(res.status === 401 ? 'UNAUTHORIZED' : res.status === 429 ? 'RATE_LIMIT' : res.status >= 500 ? 'UPSTREAM_ERROR' : 'BAD_REQUEST', `模型服务返回 HTTP ${res.status}：${text.slice(0, 200)}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const message = data?.choices?.[0]?.message ?? {};
      return {
        content: message.content ?? '',
        rawToolCalls: Array.isArray(message.tool_calls) ? message.tool_calls : [],
        usage: {
          promptTokens: data?.usage?.prompt_tokens ?? null,
          completionTokens: data?.usage?.completion_tokens ?? null,
          totalTokens: data?.usage?.total_tokens ?? null,
        },
        model: data?.model ?? model,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function chat({ messages, tools = [], meta = {} }) {
    const startedAt = now();
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const result = await once(messages, tools);
        const latencyMs = now() - startedAt;
        const toolCalls = normalizeToolCalls(result.rawToolCalls);
        return { ...result, toolCalls, ok: true, latencyMs, attempt };
      } catch (err) {
        lastError = err;
        const code = err instanceof ModelError ? err.code : err?.name === 'AbortError' ? 'MODEL_TIMEOUT' : 'MODEL_NETWORK';
        if (['UNAUTHORIZED', 'BAD_REQUEST', 'RATE_LIMIT'].includes(code) || attempt >= retries) {
          throw new ModelError(code, `模型调用失败：${err.message}`, { latencyMs: now() - startedAt, attempt });
        }
      }
    }
    throw lastError;
  }

  return { chat, mode, model, timeoutMs };
}

/**
 * 脚本模型：按脚本返回工具调用或最终回答。
 * script(kind) 是 async 函数，ctx = { step, messages, lastToolResult, lastToolMessage }。
 * 返回 { content?, toolCalls?: [{name, args}], delayMs? }。
 */
export function createScriptedModel({ script, label = 'mock-scripted', sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  async function chat({ messages }) {
    const startedAt = Date.now();
    const step = messages.filter((m) => m.role === 'assistant').length + 1;
    const lastToolMsg = [...messages].reverse().find((m) => m.role === 'tool');
    let lastToolResult = null;
    if (lastToolMsg) {
      try {
        lastToolResult = JSON.parse(lastToolMsg.content);
      } catch {
        lastToolResult = { raw: lastToolMsg.content };
      }
    }
    const out = (await script({ step, messages, lastToolResult, lastToolMessage: lastToolMsg })) ?? {};
    if (out.delayMs) await sleep(out.delayMs);
    const rawToolCalls = (out.toolCalls ?? []).map((tc, i) => ({
      id: `call_mock_${step}_${i}`,
      type: 'function',
      function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
    }));
    return {
      content: out.content ?? '',
      rawToolCalls,
      toolCalls: normalizeToolCalls(rawToolCalls),
      usage: { promptTokens: null, completionTokens: null, totalTokens: null },
      model: label,
      ok: true,
      latencyMs: Date.now() - startedAt,
    };
  }
  return { chat, mode: 'mock', model: label };
}
