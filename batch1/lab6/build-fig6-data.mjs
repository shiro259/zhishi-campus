/**
 * 实验6 图示数据：把真实运行日志（data/logs/lab6/evidence/*.json）整理成
 * docs/report/figures6/fig-data.json（渲染脚本的唯一数据源），
 * 同时把证据副本放进 docs/evidence/lab6/（data/ 不入库，证据要入库）。
 * 运行：node lab6/build-fig6-data.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { evidenceDir, LOG_DIR, ROOT } from './lib.mjs';
import { loadMenu, TOOL_DEFS } from '../agent/tools.mjs';
import { createToolRegistry } from '../agent/tools.mjs';
import { toDateString } from '../core/d2-schema.js';

const OUT_DIR = path.join(ROOT, 'docs', 'report', 'figures6');
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'evidence', 'lab6');

function readJson(file) {
  if (!fs.existsSync(file)) throw new Error(`缺少证据文件 ${path.relative(ROOT, file)}（先运行对应的 lab6 脚本）`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function summarizeResult(result) {
  const r = result ?? {};
  const pick = {};
  for (const k of ['dishCount', 'total', 'matched', 'unknownInfo', 'topN', 'created', 'duplicate', 'recordId', 'failedLines']) {
    if (r[k] !== undefined) pick[k] = Array.isArray(r[k]) ? r[k].length === 0 ? 0 : r[k].length : r[k];
  }
  if (r.prices) pick.prices = r.prices;
  if (Array.isArray(r.candidates)) pick.top3 = r.candidates.map((c) => `${c.name}(${c.price}元)`);
  if (Array.isArray(r.excluded)) pick.excludedCount = r.excluded.length;
  if (r.avgPrice !== undefined) pick.avgPrice = r.avgPrice;
  return pick;
}

function trimTask(t) {
  const events = t.events
    .filter((e) => e.event !== 'run.end')
    .map((e) => {
      const out = { event: e.event, ts: e.ts, step: e.step };
      for (const k of ['latencyMs', 'contentChars', 'toolCalls', 'model']) if (e[k] !== undefined) out[k] = e[k];
      if (e.event === 'tool.result') {
        for (const k of ['tool', 'ok', 'status', 'code', 'message', 'latencyMs', 'argsSummary']) if (e[k] !== undefined) out[k] = e[k];
        if (e.resultSummary) out.resultSummary = e.resultSummary;
      }
      if (e.event === 'confirm') {
        for (const k of ['tool', 'decision', 'waitedMs', 'displayText']) if (e[k] !== undefined) out[k] = e[k];
      }
      if (e.event === 'check') {
        out.ok = e.ok;
        out.checks = (e.checks ?? []).map((c) => ({ name: c.name, ok: c.ok, detail: c.detail }));
      }
      if (e.event === 'stop') {
        for (const k of ['reason', 'note', 'maxSteps', 'totalDeadlineMs', 'elapsedMs']) if (e[k] !== undefined) out[k] = e[k];
      }
      if (e.event === 'final') out.text = e.text;
      if (e.event === 'model.error') for (const k of ['code', 'message']) if (e[k] !== undefined) out[k] = e[k];
      return out;
    });
  return {
    taskId: t.taskId,
    status: t.status,
    errorType: t.errorType ?? null,
    mode: t.mode,
    model: t.model,
    goal: t.goal,
    known: t.known,
    steps: t.steps,
    elapsedMs: t.elapsedMs,
    usage: t.usage,
    events,
    confirmations: (t.confirmations ?? []).map((c) => ({ tool: c.tool, decision: c.decision, waitedMs: c.waitedMs, displayText: c.displayText, atMs: c.atMs })),
    checks: t.checks ?? [],
    finalText: t.finalText,
    toolResults: (t.toolResults ?? []).map((r) => ({
      tool: r.tool,
      status: r.status,
      code: r.code ?? null,
      message: r.message ?? null,
      latencyMs: r.latencyMs,
      resultSummary: summarizeResult(r.result),
    })),
  };
}

async function main() {
  const ev = evidenceDir();
  const normal = trimTask(readJson(path.join(ev, 'normal.json')));
  const paramError = trimTask(readJson(path.join(ev, 'param-error.json')));
  const toolError = trimTask(readJson(path.join(ev, 'tool-error.json')));
  const stepLimit = trimTask(readJson(path.join(ev, 'step-limit.json')));
  const timeLimit = trimTask(readJson(path.join(ev, 'time-limit.json')));
  const confirmApprove = trimTask(readJson(path.join(ev, 'confirm-approve.json')));
  const confirmReject = trimTask(readJson(path.join(ev, 'confirm-reject.json')));
  const confirmTimeout = trimTask(readJson(path.join(ev, 'confirm-timeout.json')));
  const confirmSummary = readJson(path.join(ev, 'confirm-summary.json'));

  const menu = loadMenu();
  const tools = createToolRegistry();
  const stats = await tools.call('stats_dishes', { budgetMax: 12, excludeIngredients: ['花生', '虾', '蟹'], excludeTasteTags: ['辣', '微辣'], healthGoal: '减脂' });

  const figData = {
    generatedAt: new Date().toISOString(),
    generatedForDate: toDateString(),
    menu: {
      file: menu.file,
      dishCount: menu.dishes.length,
      withinBudget: stats.result.matched,
      avgPrice: stats.result.prices.avg,
      minPrice: stats.result.prices.min,
      maxPrice: stats.result.prices.max,
      medianPrice: stats.result.prices.median,
      unknownInfo: stats.result.unknownInfo,
      excludedByReason: stats.result.excludedByReason,
    },
    tools: TOOL_DEFS.map((t) => ({
      name: t.name,
      timeoutMs: t.timeoutMs,
      readOnly: t.readOnly,
      requiresConfirm: t.requiresConfirm,
      params: Object.entries(t.inputSchema).map(([k, s]) => ({ field: k, type: s.type, required: s.required === true, enum: s.enum ?? null })),
      returns: t.returns,
      errors: t.errors,
    })),
    limits: {
      maxSteps: 8,
      totalDeadlineMs: 90000,
      modelTimeoutMs: 25000,
      confirmTimeoutMs: 15000,
      toolTimeoutRange: '0.8—1.2 s',
    },
    normal,
    confirm: { approve: confirmApprove, reject: confirmReject, timeout: confirmTimeout, summary: confirmSummary },
    failures: { paramError, toolError, stepLimit, timeLimit },
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const text = JSON.stringify(figData, null, 2);
  fs.writeFileSync(path.join(OUT_DIR, 'fig-data.json'), text, 'utf8');
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'fig-data.json'), text, 'utf8');
  for (const f of ['normal.json', 'param-error.json', 'tool-error.json', 'step-limit.json', 'time-limit.json', 'confirm-approve.json', 'confirm-reject.json', 'confirm-timeout.json', 'confirm-summary.json']) {
    fs.copyFileSync(path.join(ev, f), path.join(EVIDENCE_DIR, f));
  }
  for (const f of ['normal-run.md', 'param-error.md', 'tool-error.md', 'limits.md', 'confirm.md', 'direct-tool-test.md']) {
    if (fs.existsSync(path.join(LOG_DIR, f))) fs.copyFileSync(path.join(LOG_DIR, f), path.join(EVIDENCE_DIR, f));
  }
  console.log(`已生成 ${path.relative(ROOT, path.join(OUT_DIR, 'fig-data.json'))}（${(text.length / 1024).toFixed(1)} KB）`);
  console.log(`证据副本：${path.relative(ROOT, EVIDENCE_DIR)}`);
  console.log(`正常任务：${normal.taskId} · ${normal.status} · ${normal.steps} 步 · ${normal.elapsedMs}ms · token ${normal.usage.totalTokens}`);
}

main().catch((err) => {
  console.error('生成失败：', err.message);
  process.exit(1);
});
