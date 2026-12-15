/**
 * 实验6 实验脚本共用工具：模式解析、模型/确认回调工厂、日志与 Markdown 输出。
 * 所有脚本都在 zhishi-campus 目录下运行：node lab6/run-xxx.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModelClient, createScriptedModel } from '../agent/model.mjs';
import { createHarness } from '../agent/harness.mjs';
import { createToolRegistry, MENU_FILE } from '../agent/tools.mjs';
import { toDateString } from '../core/d2-schema.js';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const LOG_DIR = process.env.LAB6_LOG_DIR ?? path.join(ROOT, 'data', 'logs', 'lab6');

export const DEFAULT_GOAL =
  `读取 ${MENU_FILE} 菜单，在预算 12 元、避开辛辣（辣、微辣）与花生/虾蟹的前提下挑 3 道菜，` +
  '给出符合条件候选菜的个数与平均价格，并写入今日就餐记录。';

export const DEFAULT_KNOWN = {
  budgetMax: 12,
  excludeIngredients: ['花生', '虾', '蟹'],
  excludeTasteTags: ['辣', '微辣'],
  healthGoal: '减脂',
  date: toDateString(),
};

export function resolveMode() {
  const explicit = process.env.ZS_LLM_MODE;
  if (explicit === 'mock') return { mode: 'mock', reason: '环境变量 ZS_LLM_MODE=mock' };
  if (explicit === 'real') {
    if (!process.env.DEEPSEEK_API_KEY) throw new Error('ZS_LLM_MODE=real 但没有配置 DEEPSEEK_API_KEY');
    return { mode: 'real', reason: '环境变量 ZS_LLM_MODE=real' };
  }
  return process.env.DEEPSEEK_API_KEY
    ? { mode: 'real', reason: '检测到 DEEPSEEK_API_KEY' }
    : { mode: 'mock', reason: '未检测到 DEEPSEEK_API_KEY，回落脚本模型' };
}

export function makeMarkdownTable(headers, rows) {
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
  const lines = [`| ${headers.map(esc).join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const row of rows) lines.push(`| ${row.map(esc).join(' | ')} |`);
  return lines.join('\n');
}

export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

export function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

export function evidenceDir() {
  return path.join(LOG_DIR, 'evidence');
}

/** 把一次任务的完整记录落盘（供 build-fig6-data.mjs 与报告取数） */
export function saveEvidence(name, task) {
  const file = path.join(evidenceDir(), `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        name,
        taskId: task.taskId,
        status: task.status,
        errorType: task.errorType ?? null,
        mode: task.mode,
        model: task.model,
        goal: task.goal,
        known: task.known,
        steps: task.steps,
        elapsedMs: task.elapsedMs,
        usage: task.usage,
        events: task.events,
        toolResults: task.toolResults.map((r) => ({
          tool: r.tool,
          ok: r.ok,
          status: r.status,
          code: r.code ?? null,
          message: r.message ?? null,
          latencyMs: r.latencyMs,
          argsSummary: r.argsSummary ?? null,
          result: r.result ?? null,
        })),
        confirmations: task.confirmations,
        checks: task.checks,
        finalText: task.finalText,
      },
      null,
      2,
    ),
    'utf8',
  );
  return file;
}

/** 生成可读的任务编号：T6-<场景>-<yyyymmdd>-<hhmmss> */
export function taskIdFor(label) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `T6-${label}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 打印一次任务的逐步记录（供终端看，也作为图6-2 的数据来源） */
export function printTask(task) {
  console.log(`\n任务 ${task.taskId} · 状态 ${task.status}${task.errorType ? '（' + task.errorType + '）' : ''} · ${task.steps} 步 · ${task.elapsedMs} ms · token ${task.usage.totalTokens ?? '—'}`);
  for (const ev of task.events) {
    if (ev.event === 'model.call') console.log(`  [步 ${ev.step}] 模型返回 ${ev.latencyMs}ms，本步调用：${(ev.toolCalls ?? []).join('、') || '（最终回答）'}`);
    if (ev.event === 'tool.result') console.log(`      工具 ${ev.tool} → ${ev.status}${ev.code ? '(' + ev.code + ')' : ''} ${ev.message ?? ''} ${ev.latencyMs}ms`);
    if (ev.event === 'confirm') console.log(`      人工确认：${ev.decision}（等待 ${ev.waitedMs}ms）`);
    if (ev.event === 'check') console.log(`      结果检查：${ev.ok ? '通过' : '未通过'}`);
    if (ev.event === 'stop') console.log(`      停止：${ev.reason} —— ${ev.note ?? ''}`);
  }
  if (task.finalText) console.log(`\n最终回答：${task.finalText}`);
}

/** 脚本模型：由各场景传入 script 函数，决定下一步"模型"输出什么 */
export function scriptedModel(script, label = 'mock-scripted') {
  return createScriptedModel({ script, label });
}

export function confirmAlways(decision = 'approve', waitedMs = 300) {
  return async () => ({ decision, waitedMs });
}

export function makeHarness({ model, confirm = null, maxSteps = 8, totalDeadlineMs = 60000, maxCorrections = 1, confirmTimeoutMs = 15000, logName = 'runs' }) {
  const tools = createToolRegistry();
  const harness = createHarness({
    model,
    tools,
    maxSteps,
    totalDeadlineMs: totalDeadlineMs,
    maxCorrections,
    confirmTimeoutMs,
    confirm,
    logDir: path.join(LOG_DIR, logName),
  });
  return { harness, tools };
}

export function goalAndKnown(overrides = {}) {
  return { goal: DEFAULT_GOAL, known: { ...DEFAULT_KNOWN, ...overrides } };
}
