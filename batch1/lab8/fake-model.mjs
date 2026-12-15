/**
 * 实验8 测试替身：可控制行为的"模型服务"（OpenAI 兼容 /chat/completions）
 *
 * 为什么需要它：实验8 要验证"等待、失败、降级、取消、迟到结果"这些分支，
 * 真实模型无法让同一条分支每次都稳定发生。替身只负责"按指令表现成某一种模型"：
 *   - 问题里含「模型500」  → 返回 HTTP 500（触发重试后降级）
 *   - 问题里含「模型超时」 → 拖 6 秒再返回（触发服务端超时）
 *   - 问题里含「模型乱码」 → 返回不是 JSON 的内容（触发输出校验失败）
 *   - 其他                → 从本次提示词的 [S1] 片段里原样摘一句，返回合法 JSON
 *
 * 它不评价回答质量，也不参与实验7 的评测；只在实验8 的端到端测试里使用，报告中如实标注。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LOG_DIR = process.env.LAB8_LOG_DIR ?? path.join(ROOT, 'data', 'logs', 'lab8');
const PORT = Number(process.env.FAKE_MODEL_PORT ?? 8792);

function log(entry) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, 'fake-calls.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch { /* ignore */ }
}

/** 从提示词的【检索资料】里取 [S1] 片段的正文，摘一句原文（引用因此可被 validate.js 核对通过） */
function pickQuote(userContent) {
  const lines = String(userContent ?? '').split('\n');
  const start = lines.findIndex((l) => l.startsWith('[S1] '));
  if (start < 0) return null;
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '' || /^\[S\d+\] /.test(lines[i])) break;
    body.push(lines[i]);
  }
  const text = body.join(' ').trim();
  const sentence = text.split(/(?<=[。！？；])/).find((s) => s.trim().length >= 12) ?? text.slice(0, 60);
  return sentence.trim() || null;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw); } catch { /* ignore */ }
    const messages = body.messages ?? [];
    const user = messages.find((m) => m.role === 'user')?.content ?? '';
    // 【用户问题】后面紧跟换行，取第一行非空文字才是问题本身
    const question = (user.split('【用户问题】').pop() ?? '')
      .split('\n').map((s) => s.trim()).find(Boolean) ?? '';
    const startedAt = Date.now();

    const send = (status, payload, note) => {
      log({ ts: new Date().toISOString(), question: question.slice(0, 40), status, note, latencyMs: Date.now() - startedAt });
      const data = JSON.stringify(payload);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) });
      res.end(data);
    };

    const usage = { prompt_tokens: 700, completion_tokens: 80, total_tokens: 780 };
    const ok = (content) => send(200, {
      id: 'fake-1', object: 'chat.completion', model: 'fake-model-v1',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage,
    }, 'ok');

    if (question.includes('模型500')) {
      send(500, { error: { message: 'fake upstream error 500' } }, 'http500');
      return;
    }
    if (question.includes('模型乱码')) {
      ok('这不是 JSON，只是一段普通文本');
      return;
    }
    const delay = question.includes('模型超时') ? 6000 : (question.includes('慢一点') ? 1200 : 0);
    setTimeout(() => {
      const quote = pickQuote(user);
      if (!quote) {
        ok(JSON.stringify({ answer: '资料不足：没有可用的检索片段。', citations: [], insufficient: true, followup: '换个问法再问一次？' }));
        return;
      }
      const withDish = /推荐|挑|吃点什么|吃饱/.test(question);
      const answer = withDish
        ? `推荐清炒时蔬和蒜蓉西兰花：${quote} [S1]`
        : `根据资料：${quote} [S1]`;
      ok(JSON.stringify({ answer, citations: [{ id: 'S1', quote }], insufficient: false, followup: '' }));
    }, delay);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake-model listening on http://127.0.0.1:${PORT}/v1`);
});
