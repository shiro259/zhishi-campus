/**
 * 实验7 共用工具：读配置、建链路、跑基线与规则检查
 *
 * 三个可比的跑法（同一批输入、同一套检查规则）：
 *   rag-v0.1 / rag-v0.2 —— 本实验的原型（检索 → 上下文 → 模型 → 校验），只换配置；
 *   direct             —— 基线 B1：直接调用模型，不给资料、不要求引用（实验5 的对照组）；
 *   rule               —— 基线 B0：无 AI，按检索器给出的最佳片段原样摘录（规则法）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRetriever } from '../rag/retriever.js';
import { createGateway } from '../rag/gateway.js';
import { createRagService } from '../rag/index.js';
import { renderDirectTemplate, renderContext } from '../rag/prompt.js';
import { validateAnswer } from '../rag/validate.js';
import { MODEL, RETRIEVAL, COST, PATHS, VERSIONS } from './config.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const LOG_DIR = path.resolve(ROOT, PATHS.logDir);
export const EVIDENCE_DIR = path.resolve(ROOT, PATHS.evidenceDir);

export function resolveMode() {
  const explicit = process.env.ZS_LLM_MODE;
  if (explicit === 'mock') return { mode: 'mock', reason: '环境变量 ZS_LLM_MODE=mock' };
  if (explicit === 'real') {
    if (!process.env[MODEL.apiKeyEnv]) throw new Error(`ZS_LLM_MODE=real 但没有配置 ${MODEL.apiKeyEnv}`);
    return { mode: 'real', reason: '环境变量 ZS_LLM_MODE=real' };
  }
  return process.env[MODEL.apiKeyEnv]
    ? { mode: 'real', reason: `检测到 ${MODEL.apiKeyEnv}` }
    : { mode: 'mock', reason: `未检测到 ${MODEL.apiKeyEnv}，回落 mock 替身` };
}

export function loadIndex() {
  const file = path.join(ROOT, PATHS.index);
  if (!fs.existsSync(file)) throw new Error('索引不存在，请先运行 node rag/build-index.mjs');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function makeGateway({ mode, logName = 'llm-calls.jsonl', overrides = {} }) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  return createGateway({
    mode,
    baseUrl: MODEL.baseUrl,
    model: MODEL.name,
    apiKey: process.env[MODEL.apiKeyEnv] ?? '',
    temperature: MODEL.temperature,
    maxTokens: MODEL.maxTokens,
    timeoutMs: MODEL.timeoutMs,
    logFile: path.join(LOG_DIR, logName),
    ...overrides,
  });
}

/** 按版本配置建 RAG 链路（同一份代码、同一份索引，只换 promptVersion/topK/threshold/guard） */
export function buildRag({ gateway, version = 'v0.2' }) {
  const preset = VERSIONS[version];
  if (!preset) throw new Error(`未知版本 ${version}（可选 ${Object.keys(VERSIONS).join(' / ')}）`);
  const index = loadIndex();
  const retriever = createRetriever({ chunks: index.chunks });
  const rag = createRagService({
    retriever,
    gateway,
    config: {
      promptVersion: preset.promptVersion,
      topK: preset.topK,
      threshold: preset.threshold,
      minContentHits: preset.minContentHits,
      queryRewrite: preset.queryRewrite,
      guardEnabled: preset.guardEnabled,
    },
  });
  return { index, retriever, rag, preset };
}

/** 基线 B1：直接调用模型（不给资料、不要求引用） */
export async function directAsk(gateway, question) {
  const startedAt = Date.now();
  const rendered = renderDirectTemplate({ question });
  const raw = await gateway.chat({ messages: rendered.messages, question, meta: { group: 'direct' } });
  const validation = validateAnswer(raw.content, { hits: [] });
  return {
    answer: validation.answer?.answer ?? '',
    insufficient: validation.answer?.insufficient === true,
    followup: validation.answer?.followup ?? '',
    citations: [],
    validation,
    latencyMs: Date.now() - startedAt,
    tokens: {
      promptTokens: raw.usage?.promptTokens ?? null,
      completionTokens: raw.usage?.completionTokens ?? null,
      totalTokens: raw.usage?.totalTokens ?? null,
    },
    promptChars: rendered.messages.reduce((s, m) => s + m.content.length, 0),
  };
}

/** 基线 B0：无 AI——检索器取最相关片段，原文摘录返回，不做生成 */
export function ruleAsk(retriever, question) {
  const startedAt = Date.now();
  const search = retriever.search(question, { topK: RETRIEVAL.topK, threshold: RETRIEVAL.threshold });
  const top = search.relevant[0] ?? search.ranked[0];
  const latencyMs = Date.now() - startedAt;
  if (!top) {
    return {
      answer: '（规则法）没有检索到相关资料，请到窗口查看菜牌。',
      insufficient: true,
      followup: '',
      citations: [],
      validation: { ok: true, issues: [], answer: null },
      latencyMs,
      tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      promptChars: 0,
      retrieved: { ranked: search.ranked, relevant: search.relevant },
    };
  }
  // 规则法只做"取第一句 + 原样返回"，不组织语言、不判断问题类型
  const sentence = String(top.text).split(/(?<=[。！？；])/).find((s) => s.trim().length >= 12) ?? String(top.text).slice(0, 80);
  return {
    answer: `（规则法摘录，未使用模型）${sentence.trim()}`,
    insufficient: false,
    followup: '',
    citations: [{ id: top.sourceId, quote: sentence.trim().slice(0, 40) }],
    validation: { ok: true, issues: [], answer: null },
    latencyMs,
    tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    promptChars: 0,
    retrieved: { ranked: search.ranked, relevant: search.relevant },
  };
}

export function estimateCost(tokens = {}) {
  const input = (tokens.promptTokens ?? 0) * COST.inputPerMTok / 1_000_000;
  const output = (tokens.completionTokens ?? 0) * COST.outputPerMTok / 1_000_000;
  return { input, output, total: input + output };
}

export function p95(values) {
  const arr = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (arr.length === 0) return 0;
  const idx = Math.min(arr.length - 1, Math.ceil(arr.length * 0.95) - 1);
  return arr[idx];
}

export function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

export function mdTable(headers, rows) {
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
  const lines = [`| ${headers.map(esc).join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const row of rows) lines.push(`| ${row.map(esc).join(' | ')} |`);
  return lines.join('\n');
}

/** 错误分类：超时 / 鉴权 / 限流 / 网络 / 输出不合规 / 其他 */
export function classifyError(err) {
  const code = err?.code ?? '';
  if (code === 'TIMEOUT' || err?.name === 'AbortError') return 'TIMEOUT';
  if (code === 'UNAUTHORIZED') return 'UNAUTHORIZED';
  if (code === 'RATE_LIMIT') return 'RATE_LIMIT';
  if (code === 'VALIDATION_FAILED') return 'OUTPUT_INVALID';
  return code || 'UNKNOWN';
}

/** 一次运行的行记录（JSONL 每行一个样例，含中间结果与错误信息） */
export function makeRow({ group, version, c, res, error, mode }) {
  const check = c.check({
    answer: res?.answer ?? '',
    insufficient: res?.insufficient === true,
    followup: res?.followup ?? '',
    citations: res?.citations ?? [],
    validation: res?.validation,
  });
  return {
    ts: new Date().toISOString(),
    group,
    version,
    mode,
    caseId: c.id,
    category: c.category,
    question: c.question,
    expect: c.expect,
    status: error ? 'ERROR' : 'OK',
    error: error ? { code: classifyError(error), message: String(error.message ?? '').slice(0, 300) } : null,
    answer: res?.answer ?? '',
    insufficient: res?.insufficient ?? null,
    followup: res?.followup ?? '',
    citationCount: res?.citations?.length ?? 0,
    citations: res?.citations ?? [],
    retrieval: res?.retrieved?.ranked?.slice(0, 6).map((r) => ({
      sourceId: r.sourceId, chunkId: r.chunkId, finalScore: r.finalScore, relevant: r.relevant,
    })) ?? null,
    validation: res?.validation ?? null,
    ruleCheck: check,
    latencyMs: res?.latencyMs ?? null,
    tokens: res?.tokens ?? null,
    cost: estimateCost(res?.tokens ?? {}),
    promptChars: res?.promptChars ?? null,
  };
}

/**
 * 评测集与提示词上下文一起打包，便于"同一批输入"复核：
 * 每行都记下当次实际发出的 messages（只截断到前 600 字），版本之间可逐条对照。
 */
export function promptPreview(res) {
  if (!res?.request) return null;
  return res.request.map((m) => ({ role: m.role, chars: m.content.length, head: m.content.slice(0, 120) }));
}

export { MODEL, RETRIEVAL, COST, VERSIONS, renderContext };
