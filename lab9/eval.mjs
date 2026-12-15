/**
 * 实验9 评测脚本：测试集 → 启动真实服务 → 逐条 HTTP 调用 → 自动检查 → 保存结果与 Trace。
 *
 * 用法（在 zhishi-campus/ 下）：
 *   node lab9/eval.mjs --tag=baseline
 *   node lab9/eval.mjs --tag=round1
 *   node lab9/eval.mjs --tag=round2
 *   node lab9/eval.mjs --tag=stability-baseline --repeat=3 --cases=H01,H06,H10
 *   node lab9/eval.mjs --tag=smoke --mode=mock
 *
 * 证据：
 *   data/logs/lab9/<tag>/{results.jsonl,summary.json,results-table.md,failures.md}
 *   docs/evidence/lab9/<tag>/ 同上（可复核副本，入 Git）
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, EVIDENCE_DIR, TEST_SET_FILE, parseArgs, readJsonl, readJson, writeJson, writeJsonl, writeText,
  mdTable, loadTestSet, gitInfo, startServer, stopServer, postJson, evaluateCase, summarize, COST,
} from './lib.mjs';

const args = parseArgs();
const tag = String(args.tag ?? '').trim();
if (!tag) {
  console.error('缺少 --tag=<本次运行标签>，例如 --tag=baseline');
  process.exit(2);
}
if (!/^[A-Za-z0-9-]+$/.test(tag)) {
  console.error('--tag 只能包含字母、数字和连字符（它会进入任务编号与目录名）');
  process.exit(2);
}
const mode = args.mode ?? 'real';
if (!['real', 'mock'].includes(mode)) {
  console.error('--mode 只能是 real 或 mock');
  process.exit(2);
}
const repeat = Math.max(1, Number(args.repeat ?? 1));
const basePort = Number(args.port ?? 8820);
const timeoutMs = Number(args.timeout ?? 45000);
const caseFilter = args.cases ? String(args.cases).split(',').map((s) => s.trim()).filter(Boolean) : null;
const testSet = loadTestSet();
const allCases = testSet.cases;
const cases = caseFilter ? allCases.filter((c) => caseFilter.includes(c.id)) : allCases;
if (caseFilter && cases.length !== caseFilter.length) {
  const known = new Set(allCases.map((c) => c.id));
  const missing = caseFilter.filter((id) => !known.has(id));
  console.error(`--cases 中有未知编号：${missing.join(', ')}`);
  process.exit(2);
}
if (cases.length === 0) {
  console.error('没有选中任何用例');
  process.exit(2);
}

const logBase = path.resolve(ROOT, 'data/logs/lab9', tag);
const evidenceBase = path.resolve(EVIDENCE_DIR, tag);
const startedAt = new Date().toISOString();
const git = gitInfo();
let health = null;
const allRows = [];
const repeatSummaries = [];

function attachTrace(logDir, taskId, llmFromIndex) {
  const taskEvents = readJsonl(path.join(logDir, 'lab8-tasks.jsonl')).filter((e) => e.taskId === taskId);
  // 网关日志没有任务编号，按“本用例执行期间新增的调用”归属：
  // 用例串行执行，且模型调用在响应前已同步写日志；错误/护栏用例不会新增调用，
  // 这样比按时间窗裁剪更能避免相邻用例同毫秒写入时串号。
  const allCalls = readJsonl(path.join(logDir, 'rag-calls.jsonl'));
  const llmCalls = allCalls.slice(llmFromIndex).map((e) => ({
    ts: e.ts, mode: e.mode, model: e.model, error: e.error ?? null,
    promptTokens: e.promptTokens ?? null, completionTokens: e.completionTokens ?? null,
    totalTokens: e.totalTokens ?? null, latencyMs: e.latencyMs ?? null,
    attempt: e.attempt ?? null, ok: e.ok ?? null,
  }));
  return { taskEvents, llmCalls, llmLogIndex: allCalls.length };
}

for (let r = 1; r <= repeat; r += 1) {
  const port = basePort + (r - 1);
  const logDirRel = `.tmp/lab9-logs/${tag}-r${r}-${Date.now()}`;
  const logDirAbs = path.resolve(ROOT, logDirRel);
  fs.mkdirSync(logDirAbs, { recursive: true });
  console.log(`\n=== ${tag} 第 ${r}/${repeat} 轮：端口 ${port} · 日志 ${logDirRel} · 模型模式 ${mode} ===`);
  let srv;
  try {
    srv = await startServer({ port, mode, logDir: logDirRel });
    health ??= srv.health;
    console.log(`服务就绪：模型 ${srv.health.model}，知识库 ${srv.health.kbStats?.chunkCount ?? '?'} 个片段`);
    let llmSeen = 0;
    for (const c of cases) {
      const taskId = `T9-${c.id}-${tag}-r${r}`;
      const rawBody = Object.prototype.hasOwnProperty.call(c.input, 'rawBody')
        ? c.input.rawBody
        : JSON.stringify({ ...c.input, taskId });
      const fromMs = Date.now();
      const execution = await postJson(`${srv.base}/api/rag`, rawBody, { timeoutMs });
      const toMs = Date.now();
      // 网关日志按“本用例新增了多少条”归属（用例串行执行，模型调用在响应前已落盘）
      const tracePart = attachTrace(logDirAbs, taskId, llmSeen);
      const { taskEvents, llmCalls } = tracePart;
      llmSeen = tracePart.llmLogIndex;
      const row = evaluateCase(c, execution, {
        taskId,
        logDir: logDirRel,
        serverEvents: taskEvents,
        llmCalls,
        retrieved: execution.json?.retrieved ?? null,
        requestMessages: execution.json?.request ?? null,
        raw: execution.json?.raw ?? null,
        validation: execution.json?.validation ?? null,
      });
      row.runTag = tag;
      row.repeat = r;
      row.startedAt = new Date(fromMs).toISOString();
      row.finishedAt = new Date(toMs).toISOString();
      row.ts = new Date().toISOString();
      allRows.push(row);
      const failed = row.checks.filter((x) => !x.pass);
      console.log(
        `  ${c.id} ${row.verdict} · ${row.latencyMs} ms · ${row.tokens?.totalTokens ?? 0} token` +
        (failed.length ? ` · 未通过：${failed.map((x) => x.type).join(',')}` : ''),
      );
    }
  } catch (err) {
    console.error(`第 ${r} 轮运行失败：${err.message}`);
    // 把尚未执行的用例标成“未执行”，保证汇总时不会悄悄缺项
    const done = new Set(allRows.filter((row) => row.repeat === r).map((row) => row.caseId));
    for (const c of cases) {
      if (done.has(c.id)) continue;
      allRows.push({
        runTag: tag, repeat: r, caseId: c.id, category: c.category,
        input: c.input, expected: c.expect, precondition: c.precondition, manualCriteria: c.manual ?? '',
        status: 'not_executed', verdict: '未执行', passed: false,
        checks: [], httpStatus: null, latencyMs: null, requestError: err.message,
        response: null, answer: '', followup: '', citations: [], validation: null, guarded: null,
        tokens: null, error: null, trace: { taskId: null, serverEvents: [], llmCalls: [] },
        manualVerdict: null, manualNote: '',
      });
    }
    throw err;
  } finally {
    stopServer(srv?.child);
    await new Promise((res) => setTimeout(res, 120));
  }
  const rowsThis = allRows.filter((row) => row.repeat === r);
  const sum = summarize(rowsThis, {
    totalInSet: allCases.length,
    tag,
    repeat: r,
    params: {
      mode,
      model: health?.model ?? null,
      topK: rowsThis.find((row) => row.response?.retrieved?.topK)?.response.retrieved.topK ?? null,
      threshold: rowsThis.find((row) => row.response?.retrieved?.threshold != null)?.response.retrieved.threshold ?? null,
      promptVersions: [...new Set(rowsThis.map((row) => row.template).filter(Boolean))],
    },
  });
  repeatSummaries.push(sum);
  console.log(`  本轮：通过 ${sum.passed}/${sum.selectedCases} · 未通过 ${sum.failed} · 未执行 ${sum.notExecuted} · 平均 ${sum.latency.avgAllMs} ms`);
}

const rows = allRows;
const overall = summarize(rows, {
  totalInSet: allCases.length,
  tag,
  repeat: null,
  params: {
    mode,
    model: health?.model ?? null,
    topK: rows.find((row) => row.response?.retrieved?.topK)?.response.retrieved.topK ?? null,
    threshold: rows.find((row) => row.response?.retrieved?.threshold != null)?.response.retrieved.threshold ?? null,
    promptVersions: [...new Set(rows.map((row) => row.template).filter(Boolean))],
  },
});
const summary = {
  ...overall,
  ts: new Date().toISOString(),
  startedAt,
  durationMs: Date.now() - Date.parse(startedAt),
  caseFilter: caseFilter ?? null,
  repeatCount: repeat,
  testSet: {
    file: 'lab9/test-set.json',
    version: testSet.meta?.version,
    caseCount: allCases.length,
    fingerprint: testSet.fingerprint,
    selectedCount: cases.length,
  },
  server: {
    health,
    git,
    note: '每轮重复都重新启动 server/index.js：任务表为空、检索器/网关/服务日志目录均重新创建；不启用跨运行缓存。',
  },
  cost: { ...overall.cost, prices: COST },
  prompts: { observed: [...new Set(rows.map((row) => row.template).filter(Boolean))] },
  byRepeat: repeatSummaries,
  manual: {
    required: true,
    note: '每条结果的 manualVerdict/manualNote 留空，供人工复核填写；自动检查通过不代表人工判断通过。',
  },
};
summary.rows = undefined; // 结果逐条在 results.jsonl，summary 不重复嵌入

// 写数据目录与证据目录（内容一致）
for (const dir of [logBase, evidenceBase]) {
  writeJsonl(path.join(dir, 'results.jsonl'), rows);
  writeJson(path.join(dir, 'summary.json'), summary);
  writeText(path.join(dir, 'results-table.md'), buildResultsTable(rows, summary));
  writeText(path.join(dir, 'failures.md'), buildFailures(rows, summary));
}
// 测试集副本与指纹放在证据目录根部，方便按报告编号复核
writeJson(path.join(EVIDENCE_DIR, 'test-set.json'), testSet);
writeText(path.join(EVIDENCE_DIR, 'test-set.sha256.txt'), `${testSet.fingerprint}  lab9/test-set.json\n`);

console.log(`\n汇总：通过 ${summary.passed}/${summary.selectedCases}（通过率 ${(summary.passRate * 100).toFixed(1)}%）`);
console.log(`平均耗时 ${summary.latency.avgAllMs} ms（含失败/超时；未执行不计）· 模型调用 ${summary.modelCalls} 次 · 总 token ${summary.tokens.totalTokens} · 估算 ${summary.cost.total.toFixed(5)} 元`);
console.log(`已写入 ${path.relative(ROOT, logBase)} 与 ${path.relative(ROOT, evidenceBase)}`);

function buildResultsTable(rowsIn, summaryIn) {
  const header = ['轮次', '编号', '类别', '判断', '耗时(ms)', 'token', '未通过的检查', '说明'];
  const tableRows = rowsIn.map((row) => [
    row.repeat,
    row.caseId,
    row.category,
    row.verdict,
    row.latencyMs ?? '—',
    row.tokens?.totalTokens ?? '—',
    row.checks.filter((c) => !c.pass).map((c) => c.type).join(', ') || '—',
    row.requestError ?? (row.error?.code ?? ''),
  ]);
  return [
    `## 实验9 评测逐条结果（${summaryIn.tag}）`,
    '',
    mdTable(header, tableRows),
    '',
    `测试集 ${summaryIn.testSet.caseCount} 条，选中 ${summaryIn.selectedCases} 条；通过 ${summaryIn.passed}，未通过 ${summaryIn.failed}，未执行 ${summaryIn.notExecuted}。`,
    `通过率 ${(summaryIn.passRate * 100).toFixed(1)}%（分母为选中的用例数）；平均耗时 ${summaryIn.latency.avgAllMs} ms（含失败与超时）。`,
    '',
  ].join('\n');
}

function buildFailures(rowsIn, summaryIn) {
  const failed = rowsIn.filter((row) => !row.passed);
  if (failed.length === 0) {
    return `## 实验9 失败清单（${summaryIn.tag}）\n\n未通过 ${summaryIn.failed} 条，未执行 ${summaryIn.notExecuted} 条。\n`;
  }
  const lines = [`## 实验9 失败清单（${summaryIn.tag}）`, '', `未通过 ${summaryIn.failed} 条，未执行 ${summaryIn.notExecuted} 条。`, ''];
  for (const row of failed) {
    lines.push(`### ${row.caseId} · ${row.category} · ${row.verdict}`);
    lines.push('');
    lines.push(`- 输入：\`${JSON.stringify(row.input)}\``);
    lines.push(`- 期望：${row.expected}`);
    lines.push(`- 实际 HTTP：${row.httpStatus ?? '（无）'}；state：${row.state ?? '（无）'}；insufficient：${row.insufficient}`);
    lines.push(`- 实际回答：${(row.answer || '(空)').replace(/\n+/g, ' ')}`);
    lines.push(`- 追问：${row.followup || '(空)'}`);
    lines.push(`- 耗时：${row.latencyMs ?? '—'} ms；token：${row.tokens?.totalTokens ?? '—'}`);
    if (row.requestError) lines.push(`- 请求错误：${row.requestError}`);
    for (const c of row.checks.filter((x) => !x.pass)) lines.push(`- 未通过检查 \`${c.type}\`：${c.detail}`);
    if (row.validation?.issues?.length) lines.push(`- validation.issues：${row.validation.issues.join('；')}`);
    lines.push('');
  }
  return lines.join('\n');
}
