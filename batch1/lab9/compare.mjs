/**
 * 实验9 对比脚本：把基线、第一轮、第二轮结果按用例编号并排，并汇总稳定性重复结果。
 * 用法：node lab9/compare.mjs
 * 输出：docs/evidence/lab9/compare.md、compare.json、stability.md、stability.json
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, EVIDENCE_DIR, readJson, readJsonl, writeJson, writeText, mdTable,
} from './lib.mjs';

const TAGS = ['baseline', 'round1', 'round2'];
const LABEL = { baseline: '基线', round1: '第一轮', round2: '第二轮' };

function loadTag(tag) {
  const dir = path.join(EVIDENCE_DIR, tag);
  const results = readJsonl(path.join(dir, 'results.jsonl'));
  const summaryPath = path.join(dir, 'summary.json');
  const summary = fs.existsSync(summaryPath) ? readJson(summaryPath) : null;
  return { tag, results, summary };
}

const series = TAGS.map(loadTag);
const missing = series.filter((s) => s.results.length === 0).map((s) => s.tag);
if (missing.length) {
  console.error(`缺少结果：${missing.join(', ')}；请先运行 node lab9/eval.mjs --tag=<tag>`);
  process.exit(1);
}

const caseOrder = [...new Set(series.flatMap((s) => s.results.map((r) => r.caseId)))];
const byTag = Object.fromEntries(series.map((s) => [s.tag, Object.fromEntries(s.results.map((r) => [r.caseId, r]))]));

const comparisonRows = caseOrder.map((id) => {
  const rows = series.map((s) => byTag[s.tag][id]);
  const cat = rows[0]?.category ?? '';
  const cells = rows.map((r) => (r?.passed ? '通过' : r?.status === 'not_executed' ? '未执行' : '未通过'));
  const [b, r1, r2] = cells;
  let change = '';
  if (b === '未通过' && r1 === '通过') change = '第一轮新增通过';
  if (b === '通过' && r1 === '未通过') change = '第一轮退步';
  if (b === '通过' && r2 === '通过' && r1 === '通过') change = '稳定通过';
  if (b === '未通过' && r2 === '通过' && r1 === '未通过') change = '第二轮新增通过';
  if (r2 === '未通过' && b === '通过') change = '最终退步';
  if (b === '未通过' && r2 === '未通过') change = '仍未通过';
  return {
    id, category: cat, cells, change,
    latency: rows.map((r) => r?.latencyMs ?? null),
    tokens: rows.map((r) => r?.tokens?.totalTokens ?? null),
    validations: rows.map((r) => r?.validation?.ok ?? null),
  };
});

const summaryRows = series.map((s) => {
  const sum = s.summary ?? {};
  return [
    LABEL[s.tag],
    sum.server?.git?.commit ? String(sum.server.git.commit).slice(0, 7) : '—',
    sum.params?.model ?? '—',
    (sum.promptVersions ?? sum.params?.promptVersions ?? []).join('/') || '—',
    `${sum.passed}/${sum.selectedCases}`,
    `${(sum.passRate * 100).toFixed(1)}%`,
    `${sum.latency?.avgAllMs ?? '—'} ms`,
    `${sum.tokens?.totalTokens ?? '—'}`,
    `${Number(sum.cost?.total ?? 0).toFixed(5)}`,
  ];
});

const resultTable = mdTable(
  ['编号', '类别', '基线', '第一轮', '第二轮', '变化', '耗时 基线/一/二 (ms)'],
  comparisonRows.map((r) => [
    r.id, r.category, r.cells[0], r.cells[1], r.cells[2], r.change || '—',
    r.latency.map((v) => v ?? '—').join(' / '),
  ]),
);

const summaryTable = mdTable(
  ['版本', 'Commit', '模型', 'Prompt', '通过', '通过率', '平均耗时', '总 token', '估算费用(元)'],
  summaryRows,
);

const transitions = {
  round1NewlyPassed: comparisonRows.filter((r) => r.cells[0] === '未通过' && r.cells[1] === '通过').map((r) => r.id),
  round1Regressed: comparisonRows.filter((r) => r.cells[0] === '通过' && r.cells[1] === '未通过').map((r) => r.id),
  round2NewlyPassed: comparisonRows.filter((r) => r.cells[1] === '未通过' && r.cells[2] === '通过').map((r) => r.id),
  round2Regressed: comparisonRows.filter((r) => r.cells[1] === '通过' && r.cells[2] === '未通过').map((r) => r.id),
  stillFailed: comparisonRows.filter((r) => r.cells[2] === '未通过').map((r) => r.id),
};

const compareMd = [
  '# 实验9 三版本对比',
  '',
  '## 汇总',
  '',
  summaryTable,
  '',
  '## 逐用例对比',
  '',
  resultTable,
  '',
  '## 变化归类',
  '',
  `- 第一轮新增通过：${transitions.round1NewlyPassed.join('、') || '无'}`,
  `- 第一轮退步：${transitions.round1Regressed.join('、') || '无'}`,
  `- 第二轮新增通过：${transitions.round2NewlyPassed.join('、') || '无'}`,
  `- 第二轮退步：${transitions.round2Regressed.join('、') || '无'}`,
  `- 最终仍未通过：${transitions.stillFailed.join('、') || '无'}`,
  '',
].join('\n');
writeText(path.join(EVIDENCE_DIR, 'compare.md'), compareMd);
writeJson(path.join(EVIDENCE_DIR, 'compare.json'), {
  tags: TAGS,
  summary: summaryRows,
  rows: comparisonRows,
  transitions,
  generatedAt: new Date().toISOString(),
});

// ---------------------------------------------------------------- 稳定性重复
const STAB = ['stability-baseline', 'stability-final'];
const stability = [];
for (const tag of STAB) {
  const file = path.join(EVIDENCE_DIR, tag, 'results.jsonl');
  if (!fs.existsSync(file)) continue;
  const rows = readJsonl(file);
  const summary = fs.existsSync(path.join(EVIDENCE_DIR, tag, 'summary.json'))
    ? readJson(path.join(EVIDENCE_DIR, tag, 'summary.json')) : null;
  const caseIds = [...new Set(rows.map((r) => r.caseId))];
  for (const id of caseIds) {
    const rs = rows.filter((r) => r.caseId === id).sort((a, b) => a.repeat - b.repeat);
    stability.push({
      tag,
      caseId: id,
      repeat: rs.length,
      passed: rs.filter((r) => r.passed).length,
      verdicts: rs.map((r) => r.verdict),
      latencies: rs.map((r) => r.latencyMs),
      validationOk: rs.map((r) => r.validation?.ok ?? null),
      failedChecks: rs.map((r) => r.checks.filter((c) => !c.pass).map((c) => c.type)),
      summary: summary ? {
        commit: summary.server?.git?.commit ?? null,
        passed: summary.passed, selected: summary.selectedCases,
        avgLatencyMs: summary.latency?.avgAllMs ?? null,
      } : null,
    });
  }
}
if (stability.length) {
  const lines = [
    '# 实验9 稳定性重复结果',
    '',
    '每个版本对关键用例重复运行 3 次（每次重新启动服务，任务表与日志目录重新创建）。',
    '',
    '| 版本 | 编号 | 重复 | 通过次数 | 每次判断 | 每次耗时(ms) | 每次校验 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...stability.map((s) => `| ${s.tag} | ${s.caseId} | ${s.repeat} | ${s.passed}/${s.repeat} | ${s.verdicts.join(' / ')} | ${s.latencies.join(' / ')} | ${s.validationOk.map((v) => (v === null ? '—' : v ? '通过' : '未通过')).join(' / ')} |`),
    '',
  ];
  writeText(path.join(EVIDENCE_DIR, 'stability.md'), lines.join('\n'));
  writeJson(path.join(EVIDENCE_DIR, 'stability.json'), stability);
}
console.log(compareMd);
console.log(`已写入 ${path.relative(ROOT, EVIDENCE_DIR)}/compare.md、compare.json${stability.length ? '、stability.md、stability.json' : ''}`);
