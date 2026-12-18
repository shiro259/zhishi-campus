/**
 * 本地服务：静态资源 + IF-01 转发层（对应实验3 ADR-002 的"云函数只做转发"）
 *
 * 职责边界：
 *  ① 提供 web/ 与 core/ 静态资源（表现层与业务层都跑在浏览器里，业务数据只存本机）；
 *  ② 唯一对外接口 POST /api/recommend —— 托管模型密钥、超时与费用熔断，业务逻辑不下沉；
 *  ③ 日志落盘：data/logs/app.log（服务端事件）与 data/logs/llm-usage.jsonl（时延与 token，NFR-12 证据）。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { createMockModel } from './mock-llm.js';
import { createRetriever } from '../rag/retriever.js';
import { createGateway } from '../rag/gateway.js';
import { createRagService } from '../rag/index.js';
import { redactSensitive } from '../core/redact.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const PAGE_ROUTES = {
  '/': 'web/index.html',
  '/index.html': 'web/index.html',
  '/menu': 'web/menu.html',
  '/recommend': 'web/recommend.html',
  '/record': 'web/record.html',
  '/privacy': 'web/privacy.html',
  '/rag': 'web/rag.html',
};

/** 静态资源前缀 → 仓库内实际目录（表现层在 web/，业务层在 core/） */
const STATIC_PREFIXES = {
  '/core/': 'core/',
  '/js/': 'web/js/',
  '/css/': 'web/css/',
  '/sample-data/': 'sample-data/',
};

const logDir = path.resolve(config.root, config.logDir);
fs.mkdirSync(logDir, { recursive: true });
const appLogPath = path.join(logDir, 'app.log');
const usageLogPath = path.join(logDir, 'llm-usage.jsonl');
const taskLogPath = path.join(logDir, 'lab8-tasks.jsonl');

/* ---------------------------------------------------------------- 实验8：任务状态与取消
 * 任务在服务端登记，状态转换只走这里（界面显示的状态来自服务端返回的 state，不自己编）。
 *   processing → success（模型正常返回）
 *   processing → degraded（模型不可用/超时，降级为规则摘录，仍给出可用结果）
 *   processing → cancelled（客户端断开/用户取消，迟到结果丢弃）
 *   processing → failed（检索或输入等错误，返回明确原因）
 */
const TASK_TRANSITIONS = {
  processing: ['success', 'degraded', 'cancelled', 'failed'],
  success: [], degraded: [], cancelled: [], failed: [],
};
const TASKS = new Map();
const TASK_KEEP = 200;

function newTaskId() {
  return `T8-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
}

function taskLog(task, event, extra = {}) {
  appendLine(taskLogPath, {
    ts: new Date().toISOString(),
    taskId: task.taskId,
    event,
    state: task.state,
    question: task.question.slice(0, 60),
    elapsedMs: Date.now() - task.startedAt,
    ...extra,
  });
}

function setTaskState(task, next, extra = {}) {
  const allowed = TASK_TRANSITIONS[task.state] ?? [];
  if (!allowed.includes(next)) {
    taskLog(task, 'task.state_invalid', { from: task.state, to: next, ...extra });
    return false;
  }
  const from = task.state;
  task.state = next;
  task.finishedAt = Date.now();
  taskLog(task, 'task.state', { from, to: next, ...extra });
  return true;
}

function rememberTask(task) {
  TASKS.set(task.taskId, task);
  if (TASKS.size > TASK_KEEP) {
    const oldest = [...TASKS.values()].sort((a, b) => a.startedAt - b.startedAt)[0];
    TASKS.delete(oldest.taskId);
  }
}

function taskView(task) {
  return {
    taskId: task.taskId,
    state: task.state,
    question: task.question,
    startedAt: new Date(task.startedAt).toISOString(),
    finishedAt: task.finishedAt ? new Date(task.finishedAt).toISOString() : null,
    elapsedMs: (task.finishedAt ?? Date.now()) - task.startedAt,
    degraded: task.state === 'degraded',
    degradeCode: task.degradeCode ?? null,
    answer: task.answerPreview ?? null,
  };
}

/** 降级：模型不可用时按规则从知识库摘录原文，明确标注"未经模型生成"，用户仍可继续 */
function degradedAnswer(question, err) {
  const code = err?.code ?? 'LLM_FAILED';
  let snippets = [];
  try {
    const { retriever } = getRag();
    const search = retriever.search(question, { topK: 4, threshold: 0.2 });
    snippets = (search.relevant.length ? search.relevant : search.ranked).slice(0, 2).map((h) => ({
      sourceId: h.sourceId,
      chunkId: h.chunkId,
      title: h.title,
      section: h.section,
      text: String(h.text).split(/(?<=[。！？；])/).find((s) => s.trim().length >= 12)?.trim() ?? String(h.text).slice(0, 60),
    }));
  } catch { /* 检索也不可用时只给提示 */ }
  const body = snippets.length
    ? snippets.map((s, i) => `· [S${i + 1}] ${s.text}`).join('\n')
    : '· 知识库里也没有取到可用片段。';
  return {
    answer: `AI 服务暂时不可用（${code}），已切换为规则流程：下面是从知识库原样摘录的片段，未经模型生成，请核对后使用。\n${body}`,
    citations: [],
    sources: snippets.map((s, i) => ({ sourceId: `S${i + 1}`, chunkId: s.chunkId, title: s.title, section: s.section })),
    insufficient: false,
    followup: '可点"重试"再试一次，或直接到窗口看菜牌确认。',
    validation: { ok: true, issues: [], answer: null, degraded: true },
    engine: 'rule-fallback',
    degraded: true,
    degradeCode: code,
    latencyMs: null,
    tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  };
}

function appendLine(file, obj) {
  try {
    // 实验10：所有落盘日志统一先脱敏；调用方不需要逐个字段记得处理。
    fs.appendFileSync(file, `${JSON.stringify(redactSensitive(obj))}\n`, 'utf8');
  } catch {
    /* 日志失败不影响请求 */
  }
}

function logEvent(level, event, data = {}) {
  const entry = redactSensitive({ ts: new Date().toISOString(), level, scope: 'server', event, ...data });
  if (!config.cleanMode) {
    console.log(`[${entry.ts}] ${level.toUpperCase()} ${event} ${JSON.stringify(entry)}`);
  }
  appendLine(appLogPath, entry);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('请求体过大'), { code: 'PAYLOAD_TOO_LARGE' }));
        // 只停止读取并回错误，不 destroy socket，保证客户端能收到 413
        req.pause();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'BAD_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

/** 真实模型调用：OpenAI 兼容接口，5 秒超时（ADR-002：密钥只在服务端） */
async function callRealModel(payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
  try {
    const res = await fetch(`${config.llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.llmApiKey}`,
      },
      body: JSON.stringify({
        model: config.llmModel,
        messages: [
          { role: 'system', content: '你是校园食堂选餐助手，只能在候选菜品集合内挑选，输出 JSON。' },
          { role: 'user', content: JSON.stringify(payload) },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.3,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`模型服务返回 HTTP ${res.status}`);
      err.code = res.status === 429 ? 'RATE_LIMIT' : 'UPSTREAM_ERROR';
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content ?? '{}';
    const parsed = JSON.parse(text);
    return { items: parsed.items ?? [], engine: 'ai', model: config.llmModel, usage: { tokens: data?.usage?.total_tokens ?? null } };
  } finally {
    clearTimeout(timer);
  }
}

/** RAG 链路（实验5）：进程内单例，索引与检索器只建一次；模型网关复用服务端配置 */
let ragCtx = null;
function getRag() {
  if (ragCtx) return ragCtx;
  const indexFile = path.join(config.root, 'rag', 'index', 'chunks.json');
  if (!fs.existsSync(indexFile)) throw new Error('知识库索引不存在，请先运行 node rag/build-index.mjs');
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const retriever = createRetriever({ chunks: index.chunks });
  const gateway = createGateway({
    mode: config.llmMode,
    baseUrl: config.llmBaseUrl,
    model: config.llmModel,
    apiKey: config.llmApiKey,
    // RAG 回答比"挑 3 道菜"更长，超时放宽到 3 倍（仍小于客户端的等待上限）
    timeoutMs: config.requestTimeoutMs * 3,
    logFile: path.join(logDir, 'rag-calls.jsonl'),
  });
  const rag = createRagService({ retriever, gateway });
  ragCtx = { index, retriever, rag };
  return ragCtx;
}

function serveStatic(req, res, pathname) {
  let rel = null;
  if (PAGE_ROUTES[pathname]) rel = PAGE_ROUTES[pathname];
  else {
    const prefix = Object.keys(STATIC_PREFIXES).find((p) => pathname.startsWith(p));
    if (prefix) rel = STATIC_PREFIXES[prefix] + pathname.slice(prefix.length);
  }
  if (!rel) return false;

  const root = path.resolve(config.root);
  const target = path.resolve(root, rel);
  const relToRoot = path.relative(root, target);
  // 用 path.relative 判断越界，避免 startsWith 把 D:\作业2-evil 当成 D:\作业2 的子目录。
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    sendJson(res, 403, { error: { code: 'FORBIDDEN', message: '路径越界' } });
    return true;
  }
  fs.readFile(target, (err, buf) => {
    if (err) {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `缺少文件：${rel}` } });
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(target)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  });
  return true;
}

export function createServer({ startedAt = new Date().toISOString() } = {}) {
  const mock = createMockModel({ mode: 'normal' });

  const server = http.createServer(async (req, res) => {
    // 实验10：统一安全响应头。脚本只允许同源加载，CSS 的内联 style 属性（界面已有）保留。
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const url = new URL(req.url, `http://${req.headers.host ?? '127.0.0.1'}`);
    const { pathname } = url;

      if (req.method === 'GET' || req.method === 'HEAD') {
      if (pathname === '/api/health') {
        let kbStats = null;
        try {
          const { index } = getRag();
          kbStats = index.stats;
        } catch { /* 索引没建时报 null，不影响健康检查 */ }
        return sendJson(res, 200, {
          ok: true,
          llmMode: config.llmMode,
          model: config.llmMode === 'real' ? config.llmModel : 'mock-llm-v1',
          modelMock: config.llmMode !== 'real',
          kbStats,
          node: process.version,
          port: config.port,
          startedAt,
          uptimeMs: Date.now() - Date.parse(startedAt),
        });
      }
      // 实验8：刷新后恢复任务状态（界面不自己猜，按服务端记录显示）
      const taskMatch = /^\/api\/rag\/task\/([A-Za-z0-9-]+)$/.exec(pathname);
      if (taskMatch) {
        const task = TASKS.get(taskMatch[1]);
        if (!task) return sendJson(res, 404, { error: { code: 'TASK_NOT_FOUND', message: '任务不存在或已过期（服务重启后最多保留最近 200 条）' } });
        return sendJson(res, 200, taskView(task));
      }
      if (serveStatic(req, res, pathname)) return;
      return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `未找到资源 ${pathname}` } });
    }

    if (req.method === 'POST' && pathname === '/api/log') {
      try {
        const body = await readJsonBody(req, 64 * 1024);
        const entries = Array.isArray(body.entries) ? body.entries : [body];
        entries.forEach((e) => appendLine(appLogPath, { scope: 'web', ...e }));
        return sendJson(res, 200, { ok: true, count: entries.length });
      } catch (err) {
        return sendJson(res, 400, { error: { code: err.code ?? 'BAD_REQUEST', message: err.message } });
      }
    }

    if (req.method === 'POST' && pathname === '/api/rag') {
      let task = null;
      try {
        const body = await readJsonBody(req, 16 * 1024);
        // 实验10：入口校验类型，不把数字/对象/数组隐式转换成问题文本。
        if (body?.question !== undefined && typeof body.question !== 'string') {
          return sendJson(res, 400, { error: { code: 'QUESTION_NOT_STRING', message: 'question 必须是字符串' } });
        }
        if (body?.taskId !== undefined && typeof body.taskId !== 'string') {
          return sendJson(res, 400, { error: { code: 'TASK_ID_NOT_STRING', message: 'taskId 必须是字符串' } });
        }
        const question = String(body?.question ?? '').trim();
        const requestedId = String(body?.taskId ?? '').trim();
        const taskId = requestedId || newTaskId();
        if (!question) {
          return sendJson(res, 400, { error: { code: 'EMPTY_QUESTION', message: '问题不能为空' }, taskId });
        }
        // topK 只允许 1—8，防止客户端用极大值放大检索开销；缺省或非法值退回默认 4。
        const requestedTopK = body?.topK === undefined || body?.topK === null ? Number.NaN : Number(body.topK);
        const topK = Number.isFinite(requestedTopK) ? Math.min(8, Math.max(1, Math.trunc(requestedTopK))) : 4;
        // 重复提交：同一个任务编号已在处理中 → 拒绝，避免同一任务被跑两遍
        const existing = TASKS.get(taskId);
        if (existing && existing.state === 'processing') {
          return sendJson(res, 409, {
            error: { code: 'TASK_IN_PROGRESS', message: `任务 ${taskId} 正在处理中，请等待或先取消` },
            taskId,
            state: existing.state,
          });
        }

        task = { taskId, question, state: 'processing', startedAt: Date.now(), controller: new AbortController() };
        rememberTask(task);
        taskLog(task, 'task.created', { requestedId: requestedId || null });

        // 客户端断开/用户取消：中止模型调用，并把任务记为 cancelled（结果不再返回）
        res.on('close', () => {
          if (task.state === 'processing') {
            setTaskState(task, 'cancelled', { by: 'client_disconnect' });
            task.controller.abort();
          }
        });

        const { rag } = getRag();
        const resData = await rag.ask({ question, topK, signal: task.controller.signal });
        // 迟到结果：任务已被取消，结果丢弃，不写响应也不覆盖状态
        if (task.state === 'cancelled' || res.writableEnded) {
          taskLog(task, 'task.late_result_dropped', { answerChars: resData.answer.length });
          return;
        }
        // 输出校验失败（实验9 第二轮）：不仅“空回答”，引用对不上、结论自相矛盾等未通过校验的结果
        // 也不再判成功；rag 服务已自动修正过 1 次，这里拿到的仍是未通过的最终输出。
        if (resData.validation && resData.validation.ok === false) {
          task.answerPreview = null;
          setTaskState(task, 'failed', { code: 'OUTPUT_INVALID' });
          logEvent('warn', 'rag.output_invalid', {
            taskId: task.taskId,
            attempts: resData.validationAttempts ?? 1,
            issues: (resData.validation.issues ?? []).slice(0, 4),
          });
          return sendJson(res, 200, {
            taskId: task.taskId,
            state: task.state,
            error: {
              code: 'OUTPUT_INVALID',
              message: '模型输出未通过程序校验（引用、字段或结论自洽性），自动修正后仍不合规，本次结果未被采用',
            },
            validation: resData.validation,
            validationAttempts: resData.validationAttempts ?? 1,
            mode: config.llmMode,
          });
        }
        task.answerPreview = resData.answer.slice(0, 120);
        setTaskState(task, 'success', { citations: resData.citations.length, tokens: resData.tokens?.totalTokens ?? null });
        logEvent('info', 'rag.answer', {
          taskId: task.taskId,
          questionChars: question.length,
          mode: config.llmMode,
          insufficient: resData.insufficient,
          citations: resData.citations.length,
          latencyMs: resData.latencyMs,
          tokens: resData.tokens?.totalTokens ?? null,
        });
        return sendJson(res, 200, { taskId: task.taskId, state: task.state, mode: config.llmMode, model: resData.model ?? null, ...resData });
      } catch (err) {
        const code = err.code ?? 'RAG_FAILED';
        if (['PAYLOAD_TOO_LARGE', 'BAD_JSON'].includes(code)) {
          return sendJson(res, code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: { code, message: err.message }, taskId: task?.taskId ?? null });
        }
        if (task && task.state === 'cancelled') {
          taskLog(task, 'task.cancelled_after_error', { code });
          return;
        }
        // 模型不可用/超时 → 降级为规则流程，仍给用户可用的结果（2.4）
        const degradable = ['TIMEOUT', 'UPSTREAM_ERROR', 'NETWORK_ERROR', 'LLM_FAILED', 'RATE_LIMIT', 'ABORTED', 'UNAUTHORIZED'].includes(code);
        if (task && degradable) {
          task.degradeCode = code;
          task.answerPreview = null;
          setTaskState(task, 'degraded', { code });
          logEvent('warn', 'rag.degraded', { taskId: task.taskId, code, message: String(err.message).slice(0, 200) });
          return sendJson(res, 200, { taskId: task.taskId, state: task.state, degraded: true, degradeCode: code, mode: config.llmMode, ...degradedAnswer(task.question, err) });
        }
        if (task) setTaskState(task, 'failed', { code });
        logEvent('error', 'rag.failed', { code, message: String(err.message).slice(0, 300) });
        return sendJson(res, code === 'UNAUTHORIZED' ? 502 : 500, { error: { code, message: err.message }, taskId: task?.taskId ?? null, state: task?.state ?? 'failed' });
      }
    }

    if (req.method === 'POST' && pathname === '/api/recommend') {
      const startedAtReq = Date.now();
      let payload;
      try {
        payload = await readJsonBody(req);
      } catch (err) {
        logEvent('warn', 'if01.bad_request', { code: err.code, message: err.message });
        return sendJson(res, 400, { error: { code: err.code ?? 'BAD_REQUEST', message: err.message } });
      }

      // 本地测试开关：用请求头注入真实模型也会出现的故障，验证程序侧护栏（仅 mock 模式生效）
      const injected = config.llmMode === 'mock' ? req.headers['x-zs-mock-mode'] ?? url.searchParams.get('mock') ?? 'normal' : 'normal';
      const dishCount = payload?.dishes?.length ?? 0;
      logEvent('info', 'if01.request', { dishCount, topN: payload?.topN ?? null, injectedMode: injected, avoidCount: payload?.profileSummary?.avoidCount ?? null });

      try {
        let output;
        if (injected === 'timeout') {
          await new Promise((r) => setTimeout(r, config.requestTimeoutMs + 1500));
          output = { items: [], engine: 'ai', model: 'mock-llm-v1/timeout', usage: { tokens: 0 } };
          logEvent('warn', 'if01.timeout', { dishCount, latencyMs: Date.now() - startedAtReq });
          return sendJson(res, 504, { error: { code: 'TIMEOUT', message: '模型服务响应超时' } });
        }
        if (config.llmMode === 'real') {
          output = await callRealModel(payload);
        } else {
          output = await createMockModel({ mode: injected }).complete(payload);
        }

        const latencyMs = Date.now() - startedAtReq;
        appendLine(usageLogPath, {
          ts: new Date().toISOString(),
          mode: config.llmMode,
          injected,
          dishCount,
          tokens: output?.usage?.tokens ?? null,
          latencyMs,
          itemCount: output?.items?.length ?? 0,
        });
        logEvent('info', 'if01.response', { itemCount: output?.items?.length ?? 0, latencyMs, tokens: output?.usage?.tokens ?? null, model: output.model });
        return sendJson(res, 200, output);
      } catch (err) {
        const latencyMs = Date.now() - startedAtReq;
        const code = err.code ?? 'UPSTREAM_ERROR';
        const status = err.status ?? 502;
        appendLine(usageLogPath, { ts: new Date().toISOString(), mode: config.llmMode, injected, dishCount, tokens: null, latencyMs, error: code });
        logEvent('error', 'if01.failed', { code, status, message: err.message, latencyMs });
        return sendJson(res, status, { error: { code, message: err.message } });
      }
    }

    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: `${req.method} ${pathname} 不支持` } });
  });

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const startedAt = new Date().toISOString();
  const server = createServer({ startedAt });
  server.listen(config.port, config.host, () => {
    logEvent('info', 'server.started', {
      url: `http://${config.host}:${config.port}/`,
      llmMode: config.llmMode,
      model: config.llmMode === 'real' ? config.llmModel : 'mock-llm-v1',
      root: config.root,
      node: process.version,
    });
    if (!config.cleanMode) {
      console.log(`知食校园已启动：http://${config.host}:${config.port}/  （模型模式：${config.llmMode}）`);
    }
  });
  const shutdown = (sig) => {
    logEvent('info', 'server.stopped', { signal: sig });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
