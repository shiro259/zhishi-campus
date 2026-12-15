/**
 * 实验6 2.4：运行时 Harness —— 组织模型与工具的外围程序
 *
 * 负责：任务输入（system + 目标上下文）、模型调用、工具分发、参数/权限检查（由 tools 层执行）、
 * 结果回传（按 chat/completions 的 tool 消息格式写回上下文）、停止控制、结果检查、日志落盘。
 *
 * 单 Agent 循环：接收目标 → 模型提出调用请求 → 程序检查并执行工具 → 回传工具结果 → 模型继续或给最终回答。
 * 关键限制（最大步数、总时限、工具超时、人工确认、允许列表）全部由程序执行，不依赖提示词。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createToolRegistry, loadMenu } from './tools.mjs';
import { checkSuccess as defaultCheck } from './check.mjs';
import { buildSystemPrompt, buildUserTask } from './prompt.mjs';

export class RunStopError extends Error {}

let seq = 0;
export function newTaskId(prefix = 'T6') {
  seq += 1;
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${seq}${Math.random().toString(36).slice(2, 5)}`;
}

/** 日志脱敏：密钥与手机号一律遮挡（报告与日志里都不出现明文） */
function sanitize(value) {
  if (typeof value === 'string') {
    return value
      .replace(/sk-[A-Za-z0-9_\-]{8,}/g, 'sk-***')
      .replace(/Bearer\s+[A-Za-z0-9_\-\.]{8,}/g, 'Bearer ***')
      .replace(/1[3-9]\d{9}/g, '1**********');
  }
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitize(v)]));
  return value;
}

/**
 * @param {object} opts
 *  model        模型客户端（真实 / 脚本）
 *  tools        工具注册表
 *  maxSteps     最大步数（一次模型调用算一步）
 *  totalDeadlineMs 整个任务总时限
 *  maxCorrections  结果检查不通过时最多让模型修正几次
 *  confirm      人工确认回调：({tool, args, displayText, timeoutMs}) => {decision:'approve'|'reject'|'timeout', waitedMs}
 *  confirmTimeoutMs 等待用户确认的时长
 *  logDir       运行日志目录
 *  check        结果检查函数（默认 checkSuccess）
 */
export function createHarness({
  model,
  tools = createToolRegistry(),
  maxSteps = 8,
  totalDeadlineMs = 60000,
  maxCorrections = 1,
  confirmTimeoutMs = 15000,
  confirm = null,
  logDir = null,
  now = () => Date.now(),
  check = defaultCheck,
} = {}) {
  function makeLog(taskId) {
    const lines = [];
    const dir = logDir ? path.join(logDir, 'runs') : null;
    if (dir) fs.mkdirSync(dir, { recursive: true });
    function log(event, data = {}) {
      const entry = { ts: new Date().toISOString(), taskId, event, ...sanitize(data) };
      lines.push(entry);
      if (dir) fs.appendFileSync(path.join(dir, `${taskId}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8');
      return entry;
    }
    return { log, lines };
  }

  function saveSummary(taskId, summary) {
    if (!logDir) return;
    const dir = path.join(logDir, 'summaries');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${taskId}.json`), JSON.stringify(sanitize(summary), null, 2), 'utf8');
  }

  /**
   * 运行一次任务。返回该次运行的完整记录（含每一步、每个工具结果、检查结果与最终状态）。
   */
  async function runTask({ taskId = newTaskId(), goal, known = {}, confirm: confirmOverride } = {}) {
    const startedAt = now();
    const task = {
      taskId,
      goal,
      known,
      mode: model.mode,
      model: model.model,
      startedAt: new Date(startedAt).toISOString(),
      status: 'RUNNING',
      errorType: null,
      stopReason: null,
      steps: 0,
      elapsedMs: 0,
      history: [],
      toolResults: [],
      confirmations: [],
      checks: [],
      corrections: 0,
      finalText: null,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      events: [],
    };
    const { log, lines } = makeLog(taskId);
    const messages = [
      { role: 'system', content: buildSystemPrompt({ goal }) },
      { role: 'user', content: buildUserTask({ goal, known }) },
    ];
    task.history.push({ role: 'system', chars: messages[0].content.length });
    task.history.push({ role: 'user', chars: messages[1].content.length });
    log('run.start', { goal, known, maxSteps, totalDeadlineMs, mode: model.mode, model: model.model, toolCount: tools.listNames().length });

    const elapsed = () => now() - startedAt;
    const stop = (reason, extra = {}) => {
      task.status = reason;
      task.stopReason = reason;
      log('stop', { reason, step: task.steps, elapsedMs: elapsed(), ...extra });
    };

    async function execToolCall(tc) {
      // JSON 解析失败也按"参数错误"回传，模型可以从错误里学习
      if (tc.parseError) {
        const result = { tool: tc.name, ok: false, status: 'ERROR', code: 'ARGS_JSON_INVALID', message: `工具参数不是合法 JSON：${tc.parseError}`, latencyMs: 0 };
        task.toolResults.push(result);
        return result;
      }
      const def = tools.byName.get(tc.name);
      const needsConfirm = def?.requiresConfirm === true;
      if (needsConfirm) {
        const decision = await askConfirm(def, tc);
        if (decision.decision !== 'approve') {
          const result = {
            tool: tc.name,
            ok: false,
            status: 'DENIED',
            code: decision.decision === 'timeout' ? 'CONFIRM_TIMEOUT' : 'CONFIRM_REJECTED',
            message: `人工确认未通过（${decision.decision}），工具未执行；磁盘数据未改动`,
            latencyMs: 0,
          };
          task.toolResults.push(result);
          return result;
        }
      }
      const result = await tools.call(tc.name, tc.args);
      task.toolResults.push(result);
      return result;
    }

    async function askConfirm(def, tc) {
      const display =
        `【需要人工确认】工具 ${def.name}\n` +
        `操作：写入 ${tc.args?.date ?? '(未知日期)'} 就餐记录：${(tc.args?.dishes ?? []).join('、') || '(无菜品)'}\n` +
        `影响：会向 data/lab6/meal-records.jsonl 追加 1 条记录；同一日期 + 同一组菜品重复执行会被识别为重复，不会重复写入。\n` +
        `请确认：同意后执行；拒绝或 ${Math.round(confirmTimeoutMs / 1000)} 秒内无响应则不执行。`;
      const cb = confirmOverride ?? confirm;
      let decision;
      if (!cb) {
        decision = { decision: 'reject', waitedMs: 0, error: '未配置确认回调，按拒绝处理' };
      } else {
        try {
          decision = await cb({ tool: def.name, args: tc.args, displayText: display, timeoutMs: confirmTimeoutMs });
        } catch (err) {
          decision = { decision: 'reject', waitedMs: 0, error: `确认回调异常：${err.message}` };
        }
      }
      const rec = { tool: def.name, decision: decision.decision, waitedMs: decision.waitedMs ?? 0, displayText: display, atMs: elapsed(), error: decision.error ?? null };
      task.confirmations.push(rec);
      log('confirm', rec);
      return decision;
    }

    // 主循环：每轮 = 一次模型调用（一步）+ 其后的所有工具执行
    while (true) {
      if (task.steps >= maxSteps) {
        stop('STEP_LIMIT', { maxSteps, note: '达到最大执行步数，任务被程序终止' });
        break;
      }
      if (elapsed() > totalDeadlineMs) {
        stop('TIME_LIMIT', { totalDeadlineMs, elapsedMs: elapsed(), note: '超过总运行时限，任务被程序终止' });
        break;
      }

      task.steps += 1;
      let res;
      try {
        res = await model.chat({ messages, tools: tools.defsForModel(), meta: { taskId, step: task.steps } });
      } catch (err) {
        task.status = 'MODEL_FAILED';
        task.errorType = err.code ?? 'MODEL_ERROR';
        task.stopReason = task.errorType;
        log('model.error', { step: task.steps, code: task.errorType, message: err.message, latencyMs: elapsed() });
        break;
      }
      for (const k of ['promptTokens', 'completionTokens', 'totalTokens']) {
        if (typeof res.usage?.[k] === 'number') task.usage[k] = (task.usage[k] ?? 0) + res.usage[k];
      }
      log('model.call', {
        step: task.steps,
        latencyMs: res.latencyMs,
        contentChars: (res.content ?? '').length,
        toolCalls: res.toolCalls.map((t) => t.name),
        usage: res.usage,
        model: res.model,
      });
      task.history.push({ role: 'assistant', step: task.steps, chars: (res.content ?? '').length, toolCalls: res.toolCalls.map((t) => ({ name: t.name, args: t.args })) });

      // 模型返回后先查时限：已超时就不再执行工具（避免"超时后还在改数据"）
      if (elapsed() > totalDeadlineMs) {
        stop('TIME_LIMIT', { totalDeadlineMs, elapsedMs: elapsed(), note: '模型返回时已超过总时限，未执行本步工具调用' });
        break;
      }

      if (res.toolCalls.length > 0) {
        // 按 chat/completions 的契约把"调用请求"写回上下文
        messages.push({ role: 'assistant', content: res.content ?? '', tool_calls: res.rawToolCalls });
        let denied = false;
        for (const tc of res.toolCalls) {
          const result = await execToolCall(tc);
          log('tool.result', {
            step: task.steps,
            tool: result.tool,
            ok: result.ok,
            status: result.status,
            code: result.code ?? null,
            argsSummary: result.argsSummary ?? tc.args,
            message: result.message ?? null,
            latencyMs: result.latencyMs,
            resultSummary: result.ok ? summarizeResult(result) : null,
            denied: result.status === 'DENIED' || undefined,
          });
          // 按接口契约把"工具结果"写回上下文（不是只打印）
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({ tool: result.tool, status: result.status, code: result.code, message: result.message, result: result.result ?? null }),
          });
          task.history.push({ role: 'tool', tool: result.tool, ok: result.ok, status: result.status, code: result.code ?? null, latencyMs: result.latencyMs });
          if (result.status === 'DENIED') {
            denied = true;
            break;
          }
        }
        if (denied) {
          task.errorType = 'CONFIRM_DENIED';
          stop('CONFIRM_DENIED', { note: '用户拒绝或确认超时，写操作未执行，任务终止' });
          break;
        }
        continue;
      }

      // 没有工具调用 = 模型给出最终回答
      task.finalText = res.content ?? '';
      const checkResult = check({
        finalText: task.finalText,
        menu: loadMenu(),
        budgetMax: known.budgetMax,
        excludeIngredients: known.excludeIngredients ?? [],
        excludeTasteTags: known.excludeTasteTags ?? [],
        toolResults: task.toolResults,
      });
      task.checks = checkResult.checks ?? [];
      log('check', { ok: checkResult.ok, checks: checkResult.checks });
      if (checkResult.ok) {
        task.status = 'OK';
        log('final', { text: task.finalText, checks: checkResult.checks });
        break;
      }
      if (task.corrections < maxCorrections) {
        task.corrections += 1;
        const failed = checkResult.checks.filter((c) => !c.ok).map((c) => `${c.name}（${c.detail}）`).join('；');
        messages.push({
          role: 'user',
          content: `结果检查未通过：${failed}。请只根据已返回的工具结果修正最终回答（不要编造数字），仍按规则 4 的格式给 3 道菜名与统计数字。`,
        });
        task.history.push({ role: 'user', chars: messages[messages.length - 1].content.length, correction: task.corrections });
        log('check.failed', { checks: checkResult.checks, correction: task.corrections });
        continue;
      }
      stop('CHECK_FAILED', { note: '最终回答未通过成功标准检查（且已用完修正次数）', checks: checkResult.checks });
      break;
    }

    task.elapsedMs = elapsed();
    task.stopReason = task.stopReason ?? null;
    if (task.status === 'RUNNING') task.status = 'CHECK_FAILED';
    log('run.end', { status: task.status, steps: task.steps, elapsedMs: task.elapsedMs, usage: task.usage, finalText: task.finalText, confirmations: task.confirmations, checks: task.checks });
    task.events = lines;
    saveSummary(taskId, {
      taskId,
      goal,
      known,
      mode: model.mode,
      model: model.model,
      status: task.status,
      errorType: task.errorType,
      steps: task.steps,
      elapsedMs: task.elapsedMs,
      usage: task.usage,
      toolCalls: task.toolResults.map((r) => ({ tool: r.tool, ok: r.ok, status: r.status, code: r.code ?? null, latencyMs: r.latencyMs })),
      confirmations: task.confirmations,
      checks: task.checks,
      finalText: task.finalText,
      history: task.history,
    });
    return task;
  }

  return { runTask, maxSteps, totalDeadlineMs, confirmTimeoutMs };
}

function summarizeResult(result) {
  const r = result.result ?? {};
  const pick = {};
  for (const k of ['dishCount', 'total', 'matched', 'budgetMax', 'unknownInfo', 'topN', 'created', 'duplicate', 'recordId', 'stdout']) {
    if (r[k] !== undefined) pick[k] = r[k];
  }
  if (r.prices) pick.prices = r.prices;
  if (Array.isArray(r.candidates)) pick.candidates = r.candidates.map((c) => `${c.name}(${c.price}元)`);
  if (Array.isArray(r.dishes)) pick.dishes = r.dishes.slice(0, 6).map((d) => d.name);
  if (Array.isArray(r.safe)) pick.safe = r.safe.slice(0, 8).map((d) => d.name);
  return pick;
}
