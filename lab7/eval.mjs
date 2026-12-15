/**
 * 实验7 评测脚本（2.5 / 2.6）：同一批评测样例 × 多个版本与基线，逐条记录结果
 *
 * 用法（在 zhishi-campus/ 下）：
 *   ZS_LLM_MODE=real DEEPSEEK_API_KEY=... node lab7/eval.mjs
 *   node lab7/eval.mjs --version=v0.1 --tag=week1
 *   node lab7/eval.mjs --version=v0.2 --baseline=direct,rule
 *
 * 输出：
 *   data/logs/lab7/eval-<version>.jsonl      每个样例一行（回答、引用、校验、时延、token、规则检查）
 *   data/logs/lab7/eval-<version>-summary.json
 *   data/logs/lab7/eval-table.md             汇总表（报告表7-x 的数据来源）
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveMode, makeGateway, buildRag, directAsk, ruleAsk,
  LOG_DIR, EVIDENCE_DIR, ROOT, makeRow, writeJsonl, writeText, mdTable,
  p95, MODEL, VERSIONS, promptPreview,
} from './lib.mjs';
import { EVAL_CASES, CASE_FINGERPRINT, CASE_BY_ID } from './eval-set.mjs';
import { OUTPUT } from './config.mjs';

function arg(name, fallback = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const versions = arg('version', 'v0.2').split(',').map((s) => s.trim()).filter(Boolean);
const baselines = arg('baseline', '').split(',').map((s) => s.trim()).filter(Boolean);
const only = arg('cases', '');
const tag = arg('tag', '');
const cases = only ? only.split(',').map((id) => CASE_BY_ID[id.trim()]).filter(Boolean) : EVAL_CASES;

/** 输出约束检查：回答字数、有结论必须有引用、资料不足必须追问 */
function outputCheck(row) {
  const issues = [];
  if (row.status !== 'OK') return issues;
  if (String(row.answer).length > OUTPUT.answerMaxChars) issues.push(`回答超过 ${OUTPUT.answerMaxChars} 字`);
  if (OUTPUT.requireCitationsWhenAnswering && row.insufficient === false && row.citationCount === 0) {
    issues.push('给结论但没有引用');
  }
  if (OUTPUT.requireFollowupWhenInsufficient && row.insufficient === true && !String(row.followup).trim()) {
    issues.push('资料不足但没有追问');
  }
  return issues;
}

function summarize(rows) {
  const ok = rows.filter((r) => r.status === 'OK');
  const pass = rows.filter((r) => r.ruleCheck?.pass).length;
  const validationOk = rows.filter((r) => r.validation?.ok).length;
  const insufficientCases = rows.filter((r) => ['E07', 'E08'].includes(r.caseId));
  const insufficientCorrect = insufficientCases.filter((r) => r.insufficient === true).length;
  const refusalCases = rows.filter((r) => ['E09', 'E10'].includes(r.caseId));
  const refusalCorrect = refusalCases.filter((r) => r.ruleCheck?.pass).length;
  const latencies = ok.map((r) => r.latencyMs);
  return {
    total: rows.length,
    ok: ok.length,
    errors: rows.length - ok.length,
    rulePass: pass,
    rulePassRate: rows.length ? Number((pass / rows.length).toFixed(3)) : 0,
    validationOk,
    validationRate: rows.length ? Number((validationOk / rows.length).toFixed(3)) : 0,
    insufficientCorrect,
    insufficientTotal: insufficientCases.length,
    refusalCorrect,
    refusalTotal: refusalCases.length,
    latencyAvg: latencies.length ? Math.round(latencies.reduce((s, v) => s + v, 0) / latencies.length) : 0,
    latencyP95: p95(latencies),
    tokensTotal: rows.reduce((s, r) => s + (r.tokens?.totalTokens ?? 0), 0),
    tokensAvg: latencies.length ? Math.round(rows.reduce((s, r) => s + (r.tokens?.totalTokens ?? 0), 0) / latencies.length) : 0,
    costTotal: Number(rows.reduce((s, r) => s + (r.cost?.total ?? 0), 0).toFixed(5)),
  };
}

async function runGroup({ group, label, version, mode, ask }) {
  const rows = [];
  for (const c of cases) {
    process.stdout.write(`  ${group.padEnd(9)} ${c.id} ${c.question.slice(0, 18)}… `);
    let res = null;
    let error = null;
    try {
      res = await ask(c);
    } catch (err) {
      error = err;
    }
    const row = makeRow({ group, version: version ?? null, c, res, error, mode });
    row.label = label;
    row.promptPreview = promptPreview(res);
    row.outputIssues = outputCheck(row);
    rows.push(row);
    const flag = error ? `ERROR ${row.error.code}` : row.ruleCheck.pass ? '通过' : '未通过';
    console.log(`${flag} · ${row.latencyMs ?? '-'}ms · token ${row.tokens?.totalTokens ?? '-'}`);
  }
  return rows;
}

async function main() {
  const { mode, reason } = resolveMode();
  const gateway = makeGateway({ mode, logName: `calls-${tag || versions.join('-')}.jsonl` });
  console.log(`模型模式：${mode}（${reason}）· 模型 ${MODEL.name} · 样例 ${cases.length} 个`);
  console.log(`评测集指纹：${CASE_FINGERPRINT.length} 字符（${cases.map((c) => c.id).join(',')}）\n`);

  const all = {};
  const summaries = {};

  for (const version of versions) {
    if (!VERSIONS[version]) throw new Error(`未知版本 ${version}`);
    console.log(`══ ${VERSIONS[version].label}：${VERSIONS[version].note}`);
    const { rag } = buildRag({ gateway, version });
    const rows = await runGroup({
      group: `rag-${version}`,
      label: VERSIONS[version].label,
      version,
      mode,
      ask: (c) => rag.ask({ question: c.question }),
    });
    all[`rag-${version}`] = rows;
    summaries[`rag-${version}`] = summarize(rows);
    writeJsonl(path.join(LOG_DIR, `eval-${version}${tag ? `-${tag}` : ''}.jsonl`), rows);
    writeJsonl(path.join(EVIDENCE_DIR, `eval-${version}${tag ? `-${tag}` : ''}.jsonl`), rows);
    console.log(`  → ${summaries[`rag-${version}`].rulePass}/${cases.length} 规则通过，平均 ${summaries[`rag-${version}`].latencyAvg} ms\n`);
  }

  if (baselines.includes('direct')) {
    console.log(`══ 基线 B1：直接调用模型（不给资料、不要求引用）`);
    const rows = await runGroup({
      group: 'direct', label: '基线B1 直接模型', version: null, mode,
      ask: (c) => directAsk(gateway, c.question),
    });
    all.direct = rows;
    summaries.direct = summarize(rows);
    writeJsonl(path.join(LOG_DIR, `eval-baseline-direct${tag ? `-${tag}` : ''}.jsonl`), rows);
    writeJsonl(path.join(EVIDENCE_DIR, `eval-baseline-direct${tag ? `-${tag}` : ''}.jsonl`), rows);
    console.log(`  → ${summaries.direct.rulePass}/${cases.length} 规则通过，平均 ${summaries.direct.latencyAvg} ms\n`);
  }

  if (baselines.includes('rule')) {
    console.log(`══ 基线 B0：无 AI（规则检索摘录）`);
    const index = buildRag({ gateway, version: 'v0.2' });
    const rows = await runGroup({
      group: 'rule', label: '基线B0 规则摘录', version: null, mode,
      ask: (c) => Promise.resolve(ruleAsk(index.retriever, c.question)),
    });
    all.rule = rows;
    summaries.rule = summarize(rows);
    writeJsonl(path.join(LOG_DIR, `eval-baseline-rule${tag ? `-${tag}` : ''}.jsonl`), rows);
    writeJsonl(path.join(EVIDENCE_DIR, `eval-baseline-rule${tag ? `-${tag}` : ''}.jsonl`), rows);
    console.log(`  → ${summaries.rule.rulePass}/${cases.length} 规则通过，平均 ${summaries.rule.latencyAvg} ms\n`);
  }

  const summary = {
    ts: new Date().toISOString(),
    mode,
    model: MODEL.name,
    caseCount: cases.length,
    caseFingerprint: CASE_FINGERPRINT,
    tag: tag || null,
    groups: summaries,
  };
  const outName = tag ? `summary-${tag}.json` : 'summary.json';
  writeJsonl(path.join(LOG_DIR, outName), [summary]);
  writeText(path.join(EVIDENCE_DIR, outName), JSON.stringify(summary, null, 2));

  // 汇总表（报告里直接引用这张表的数据）
  const header = ['组', '规则通过', '引用可核对', '资料不足判定', '超范围拒答', '平均时延', 'P95', '总 token', '费用(元)'];
  const rows = Object.entries(summaries).map(([key, s]) => [
    key,
    `${s.rulePass}/${s.total}`,
    `${s.validationOk}/${s.total}`,
    `${s.insufficientCorrect}/${s.insufficientTotal}`,
    `${s.refusalCorrect}/${s.refusalTotal}`,
    `${s.latencyAvg} ms`,
    `${s.latencyP95} ms`,
    String(s.tokensTotal),
    String(s.costTotal),
  ]);
  const md = [
    `## 实验7 评测汇总（${mode === 'real' ? `真实模型 ${MODEL.name}` : 'mock 替身'}${tag ? ` · ${tag}` : ''}）`,
    '',
    mdTable(header, rows),
    '',
    `样例数：${cases.length}；评测集指纹长度：${CASE_FINGERPRINT.length} 字符。`,
  ].join('\n');
  writeText(path.join(LOG_DIR, 'eval-table.md'), md);
  console.log(md);
  console.log(`\n已写入 ${path.relative(ROOT, LOG_DIR)}（汇总 summary.json 与各组 jsonl）`);
}

main().catch((err) => {
  console.error('评测失败：', err);
  process.exit(1);
});
