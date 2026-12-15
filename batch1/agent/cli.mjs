/**
 * 实验6 工具调用 Agent 的命令行入口
 *
 * 用法（在 zhishi-campus 目录）：
 *   node agent/cli.mjs --goal="..." --confirm=ask
 *   node agent/cli.mjs --mode=mock --goal="..." --confirm=yes     # 无需密钥
 *   node agent/cli.mjs --max-steps=3 --deadline=30000 --goal="..."
 *
 * 参数：
 *   --mode=real|mock        模型模式（real 需要 DEEPSEEK_API_KEY）
 *   --goal=...              任务目标
 *   --confirm=ask|yes|no|timeout  人工确认策略（ask 为交互式，默认 15 秒超时）
 *   --max-steps=N           最大执行步数（默认 8）
 *   --deadline=MS           总运行时限（默认 60000）
 *   --confirm-timeout=MS    等待确认的时长（默认 15000）
 */
import process from 'node:process';
import readline from 'node:readline';
import { createModelClient } from './model.mjs';
import { createHarness } from './harness.mjs';
import { createToolRegistry, MENU_FILE } from './tools.mjs';

export function parseFlags(argv = []) {
  const out = {};
  for (const arg of argv) {
    const m = /^--([^=]+)=?(.*)$/.exec(arg);
    if (!m) continue;
    out[m[1]] = m[2] === '' ? true : m[2];
  }
  return out;
}

/** 交互式确认：展示操作内容与影响，15 秒内无输入按拒绝处理 */
function interactiveConfirm({ displayText, timeoutMs }) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    process.stdout.write(`\n${displayText}\n输入 y 同意 / n 拒绝：`);
    const started = Date.now();
    const timer = setTimeout(() => {
      rl.close();
      resolve({ decision: 'timeout', waitedMs: Date.now() - started });
    }, timeoutMs);
    rl.question('', (answer) => {
      clearTimeout(timer);
      rl.close();
      const a = answer.trim().toLowerCase();
      resolve({ decision: a === 'y' || a === 'yes' ? 'approve' : 'reject', waitedMs: Date.now() - started });
    });
  });
}

export function printTask(task) {
  console.log(`\n任务 ${task.taskId} · 状态 ${task.status}${task.errorType ? '（' + task.errorType + '）' : ''} · ${task.steps} 步 · ${task.elapsedMs} ms · token ${task.usage.totalTokens ?? '—'}`);
  for (const ev of task.events) {
    if (ev.event === 'model.call') console.log(`  [${ev.step}] 模型返回 ${ev.latencyMs}ms，调用：${ev.toolCalls.join('、') || '（最终回答）'}`);
    if (ev.event === 'tool.result') console.log(`      → ${ev.tool} ${ev.status}${ev.code ? '(' + ev.code + ')' : ''} ${ev.message ?? ''} ${ev.latencyMs}ms`);
    if (ev.event === 'confirm') console.log(`      ? 人工确认：${ev.decision}（等待 ${ev.waitedMs}ms）`);
    if (ev.event === 'check') console.log(`      检查：${ev.ok ? '通过' : '未通过'}`);
    if (ev.event === 'stop') console.log(`      停止：${ev.reason} —— ${ev.note ?? ''}`);
  }
  if (task.finalText) console.log(`\n最终回答：${task.finalText}`);
  if (task.confirmations?.length) console.log(`\n确认记录：${JSON.stringify(task.confirmations.map((c) => ({ tool: c.tool, decision: c.decision, waitedMs: c.waitedMs })))}`);
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const mode = flags.mode ?? process.env.ZS_LLM_MODE ?? (process.env.DEEPSEEK_API_KEY ? 'real' : 'mock');
  const goal = flags.goal ?? `读取 ${MENU_FILE} 菜单，在预算 12 元、避开辛辣与花生/虾蟹的前提下挑 3 道菜，给出候选数量与平均价格，并写入今日就餐记录。`;
  const known = {
    budgetMax: Number(flags.budget ?? 12),
    excludeIngredients: ['花生', '虾', '蟹'],
    excludeTasteTags: ['辣', '微辣'],
    healthGoal: '减脂',
  };
  const confirmMode = flags.confirm ?? 'ask';
  const confirm = confirmMode === 'ask'
    ? interactiveConfirm
    : async ({ timeoutMs }) => {
        if (confirmMode === 'yes') return { decision: 'approve', waitedMs: 200 };
        if (confirmMode === 'timeout') return { decision: 'timeout', waitedMs: timeoutMs };
        return { decision: 'reject', waitedMs: 200 };
      };

  const model = createModelClient({ mode });
  const tools = createToolRegistry();
  const harness = createHarness({
    model,
    tools,
    maxSteps: Number(flags['max-steps'] ?? 8),
    totalDeadlineMs: Number(flags.deadline ?? 60000),
    confirmTimeoutMs: Number(flags['confirm-timeout'] ?? 15000),
    confirm,
    logDir: process.env.LAB6_LOG_DIR ?? 'data/logs/lab6',
  });

  console.log(`模式：${mode} · 模型：${model.model} · 工具：${tools.listNames().join('、')}`);
  const task = await harness.runTask({ goal, known });
  printTask(task);
  if (task.status !== 'OK') process.exitCode = 2;
}

main().catch((err) => {
  console.error('运行失败：', err.message);
  process.exit(1);
});
