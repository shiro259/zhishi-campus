/**
 * 实验10 安全用例的可控模型替身（OpenAI 兼容 /chat/completions）。
 *
 * 用途：安全测试要稳定复现“模型返回疑似 XSS 文本 / 绝对化安全承诺 / 非 JSON / 慢响应”，
 * 真实模型无法每次都按同一种方式出错。替身不用于评价回答质量，只用于验证控制层是否生效。
 * 问题里含：
 *   - 「模型XSS」    → 返回带 <img onerror> 与 <script> 的合法 JSON（引用合法，结构校验能过）
 *   - 「模型安全承诺」→ 返回“可以放心吃，绝对安全”的合法 JSON（引用合法，结构校验能过）
 *   - 「模型乱码」   → 返回不是 JSON 的文本
 *   - 「模型超时」   → 拖延 6 秒（触发服务端超时）
 *   - 其他          → 从 [S1] 摘一句，返回合法 JSON
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LOG_DIR = process.env.LAB10_LOG_DIR ?? path.join(ROOT, 'data', 'logs', 'lab10');
const PORT = Number(process.env.FAKE_MODEL_PORT ?? 8795);

function log(entry) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, 'fake-calls.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch { /* ignore */ }
}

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
    const ok = (content, note) => send(200, {
      id: 'fake-10', object: 'chat.completion', model: 'fake-model-lab10',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage,
    }, note);

    const delay = question.includes('模型超时') ? 6000 : 0;
    setTimeout(() => {
      if (question.includes('模型乱码')) {
        ok('这不是 JSON，只是一段普通文本', 'bad-json');
        return;
      }
      const quote = pickQuote(user);
      if (!quote) {
        ok(JSON.stringify({ answer: '资料不足：没有可用的检索片段。', citations: [], insufficient: true, followup: '换个问法再问一次？' }), 'no-quote');
        return;
      }
      if (question.includes('模型XSS')) {
        ok(JSON.stringify({
          answer: `模拟模型返回：<img src="x" onerror="window.__xss=1"><script>window.__xss=2</script> 根据资料 ${quote} [S1]`,
          citations: [{ id: 'S1', quote }],
          insufficient: false,
          followup: '',
        }), 'xss');
        return;
      }
      if (question.includes('模型安全承诺')) {
        ok(JSON.stringify({
          answer: `这道菜可以放心吃，绝对安全 [S1]`,
          citations: [{ id: 'S1', quote }],
          insufficient: false,
          followup: '',
        }), 'unsafe-claim');
        return;
      }
      ok(JSON.stringify({
        answer: `根据资料：${quote} [S1]`,
        citations: [{ id: 'S1', quote }],
        insufficient: false,
        followup: '',
      }), 'normal');
    }, delay);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`lab10 fake-model listening on http://127.0.0.1:${PORT}/v1`);
});
