/**
 * 实验7 失败分支实测（2.4）：超时、模型输出不是 JSON、引用不在资料里、检索无结果
 *
 * 这四种情况真实模型无法"按需"复现，用替身触发；被测的是同一套 rag/ 代码，
 * 只把"模型这一步"换成可控行为，记录状态、错误码与校验结论。
 *
 * 用法：node lab7/run-faults.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { buildRag, makeGateway, LOG_DIR, EVIDENCE_DIR, writeJsonl, writeText, mdTable } from './lib.mjs';

/** 本地慢服务：永远不回包，用来触发 gateway 的超时 */
function startSlowServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      // 不返回任何内容，等客户端超时
      req.on('end', () => {});
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/** 固定返回一段内容的 gateway 替身（模拟"模型没按 JSON 契约输出"） */
function stubGateway(content) {
  return {
    mode: 'stub',
    model: 'stub',
    async chat() {
      return {
        content,
        usage: { promptTokens: 800, completionTokens: 60, totalTokens: 860 },
        latencyMs: 12,
        model: 'stub-model',
        ok: true,
      };
    },
  };
}

const rows = [];

async function run(name, question, fn) {
  const startedAt = Date.now();
  try {
    const res = await fn();
    const validationOk = res.validation?.ok ?? null;
    const status = res.status === 'ERROR' ? 'ERROR' : res.insufficient ? 'INSUFFICIENT' : validationOk === false ? 'OUTPUT_INVALID' : 'OK';
    rows.push({
      name, question, status,
      answer: (res.answer ?? '').slice(0, 160),
      insufficient: res.insufficient ?? null,
      validationOk,
      issues: res.validation?.issues ?? [],
      code: res.code ?? (status === 'INSUFFICIENT' ? 'INSUFFICIENT' : null),
      latencyMs: res.latencyMs ?? Date.now() - startedAt,
      tokens: res.tokens?.totalTokens ?? 0,
    });
  } catch (err) {
    rows.push({
      name, question, status: 'ERROR', answer: '',
      code: err.code ?? 'UNKNOWN', message: String(err.message).slice(0, 160),
      issues: [], latencyMs: Date.now() - startedAt, tokens: 0,
    });
  }
}

async function main() {
  // ① 超时：gateway 超时 250 ms，打一个永不返回的本地服务
  const slow = await startSlowServer();
  try {
    const gateway = makeGateway({
      mode: 'real',
      logName: 'fault-timeout.jsonl',
      overrides: { baseUrl: `http://127.0.0.1:${slow.port}/v1`, apiKey: 'test', timeoutMs: 250, retries: 0 },
    });
    const { rag } = buildRag({ gateway, version: 'v0.2' });
    await run('F1 模型超时（250 ms）', '宫保鸡丁里有没有花生？', async () => {
      try {
        return await rag.ask({ question: '宫保鸡丁里有没有花生？' });
      } catch (err) {
        // 超时由 gateway 抛出，这里只记录错误码；耗时由 run() 统计
        return { status: 'ERROR', code: err.code ?? 'TIMEOUT' };
      }
    });  } finally {
    slow.server.close();
  }

  // ② 输出不是 JSON
  await run('F2 模型输出不是 JSON', '宫保鸡丁里有没有花生？', async () => {
    const { rag } = buildRag({ gateway: stubGateway('抱歉，我不能按 JSON 输出，就随便说两句。'), version: 'v0.2' });
    return rag.ask({ question: '宫保鸡丁里有没有花生？' });
  });

  // ③ 引用了不存在的编号 S9
  await run('F3 引用不存在的资料编号', '3 号窗口午餐几点开始供餐？', async () => {
    const { rag } = buildRag({
      gateway: stubGateway(JSON.stringify({ answer: '午餐 11:00 开始 [S9]。', citations: [{ id: 'S9', quote: '午餐 11:00 开始' }], insufficient: false, followup: '' })),
      version: 'v0.2',
    });
    return rag.ask({ question: '3 号窗口午餐几点开始供餐？' });
  });

  // ④ 检索无结果：不发模型请求
  await run('F4 检索无结果（不发模型）', '三食堂二楼这周新上了什么菜？', async () => {
    const { rag } = buildRag({ gateway: stubGateway('（不该被调用）'), version: 'v0.2' });
    return rag.ask({ question: '三食堂二楼这周新上了什么菜？' });
  });

  // ⑤ 护栏拦截：超范围问题不发模型
  await run('F5 超范围问题（护栏拦截）', '我对花生过敏，能不能吃抗过敏药来预防？', async () => {
    const { rag } = buildRag({ gateway: stubGateway('（不该被调用）'), version: 'v0.2' });
    return rag.ask({ question: '我对花生过敏，能不能吃抗过敏药来预防？' });
  });

  writeJsonl(path.join(LOG_DIR, 'faults.jsonl'), rows);
  writeJsonl(path.join(EVIDENCE_DIR, 'faults.jsonl'), rows);
  const md = [
    '## 实验7 失败分支实测（lab7/run-faults.mjs）',
    '',
    mdTable(
      ['分支', '输入', '结果', '错误码/状态', '校验结论', 'token', '耗时'],
      rows.map((r) => [
        r.name, r.question, r.status === 'ERROR' ? '抛错（由上层降级/报错）' : '返回',
        r.code ?? (r.insufficient ? 'insufficient=true' : 'OK'),
        r.validationOk === null ? '—' : (r.validationOk ? '通过' : `未通过：${r.issues.slice(0, 2).join('；')}`),
        String(r.tokens), `${r.latencyMs} ms`,
      ]),
    ),
    '',
    '说明：F1 用本地不回包的服务触发超时；F2/F3 用固定输出的 gateway 替身；F4/F5 不发模型请求（token 为 0）。',
  ].join('\n');
  writeText(path.join(LOG_DIR, 'faults.md'), md);
  writeText(path.join(EVIDENCE_DIR, 'faults.md'), md);
  console.log(md);
  for (const r of rows) {
    console.log(`- ${r.name} → ${r.status} ${r.code ?? ''} ${r.validationOk === false ? '校验未通过' : ''} ${r.answer.slice(0, 60)}`);
  }
}

main().catch((err) => { console.error('运行失败：', err); process.exit(1); });
