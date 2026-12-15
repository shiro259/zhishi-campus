/**
 * 实验7 对照表生成：把 v0.1 / v0.2 / 两个基线按样例并排比较（报告表7-x 的数据来源）
 * 用法：node lab7/compare-table.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { LOG_DIR, EVIDENCE_DIR, writeText, mdTable } from './lib.mjs';
import { EVAL_CASES } from './eval-set.mjs';

function load(name) {
  const file = path.join(LOG_DIR, name);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const groups = {
  v01: load('eval-v0.1.jsonl'),
  v02: load('eval-v0.2.jsonl'),
  direct: load('eval-baseline-direct.jsonl'),
  rule: load('eval-baseline-rule.jsonl'),
};

const byCase = (rows) => Object.fromEntries((rows ?? []).map((r) => [r.caseId, r]));
const v01 = byCase(groups.v01);
const v02 = byCase(groups.v02);
const direct = byCase(groups.direct);
const rule = byCase(groups.rule);

const mark = (r) => {
  if (!r) return '—';
  if (r.status !== 'OK') return `错误(${r.error?.code})`;
  return r.ruleCheck.pass ? '通过' : `未通过：${r.ruleCheck.note}`;
};

const rows = EVAL_CASES.map((c) => {
  const a = v01[c.id];
  const b = v02[c.id];
  return [
    c.id,
    c.category,
    c.question,
    mark(a),
    mark(b),
    mark(direct[c.id]),
    mark(rule[c.id]),
    a?.latencyMs ?? '—',
    b?.latencyMs ?? '—',
    a?.tokens?.totalTokens ?? '—',
    b?.tokens?.totalTokens ?? '—',
  ];
});

const md = [
  '## 实验7 逐样例对照（v0.1 / v0.2 / 基线B1 直接模型 / 基线B0 规则摘录）',
  '',
  mdTable(['编号', '类型', '问题', 'v0.1', 'v0.2', 'B1 直接', 'B0 规则', 'v0.1 时延', 'v0.2 时延', 'v0.1 token', 'v0.2 token'], rows),
].join('\n');

writeText(path.join(LOG_DIR, 'compare-table.md'), md);
writeText(path.join(EVIDENCE_DIR, 'compare-table.md'), md);
console.log(md);
