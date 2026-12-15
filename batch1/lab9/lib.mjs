/**
 * 实验9 评测公共工具：启动真实服务、发 HTTP 请求、读取日志、执行自动检查。
 *
 * 设计原则：
 *  - 通过 server/index.js 的 /api/rag 调用集成后的实际 AI 功能，而不是绕过集成层直接调函数；
 *  - 每个用例使用独立任务编号，执行结束后从服务端日志中按任务编号取 Trace；
 *  - 自动检查只覆盖可机械判断的规则，开放式回答的人工判断位置保存在 manual 字段。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const TEST_SET_FILE = path.resolve(ROOT, 'lab9/test-set.json');
export const EVIDENCE_DIR = path.resolve(ROOT, 'docs/evidence/lab9');
export const NODE = process.execPath;

/** 与实验7/8 同一口径的费用估算（元 / 百万 token；mock 为 0） */
export const COST = { inputPerMTok: 2, outputPerMTok: 8 };

export const DISHES = [
  '清炒时蔬', '香菇滑鸡', '蒜蓉西兰花', '香煎鸡胸饭', '麻婆豆腐',
  '红烧鸡腿', '皮蛋瘦肉粥', '番茄鸡蛋面', '麻辣香锅', '水煮鱼', '宫保鸡丁',
];
export const SPICY_DISHES = ['麻辣香锅', '水煮鱼', '宫保鸡丁', '麻婆豆腐'];
export const OVER_BUDGET_DISHES = ['红烧鸡腿', '香煎鸡胸饭'];

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const raw = a.slice(2);
    const eq = raw.indexOf('=');
    if (eq < 0) out[raw] = true;
    else out[raw.slice(0, eq)] = raw.slice(eq + 1);
  }
  return out;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
}

export function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

export function mdTable(headers, rows) {
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
  return [
    `| ${headers.map(esc).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ].join('\n');
}

export function loadTestSet() {
  const raw = fs.readFileSync(TEST_SET_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  const fingerprint = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  return { ...parsed, fingerprint };
}

export function gitInfo() {
  try {
    const run = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
    return {
      commit: run(['rev-parse', 'HEAD']),
      branch: run(['rev-parse', '--abbrev-ref', 'HEAD']),
      dirtyTracked: run(['status', '--porcelain', '--untracked-files=no']).length > 0,
    };
  } catch (err) {
    return { commit: null, branch: null, dirtyTracked: null, error: err.message };
  }
}

export async function waitHttp(url, { timeoutMs = 20000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) { lastErr = err; }
    await sleep(intervalMs);
  }
  throw new Error(`等待 ${url} 超时：${lastErr?.message}`);
}

/** 每次运行启动一个干净的 server 进程：任务表为空、进程内检索器/网关重新创建，避免旧状态串入比较 */
export async function startServer({ port, mode = 'real', logDir, timeoutMs = 60000 }) {
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    ZS_LLM_MODE: mode,
    ZS_LOG_DIR: logDir,
    ZS_CLEAN: '1',
  };
  if (mode === 'real' && !env.DEEPSEEK_API_KEY) {
    throw new Error('ZS_LLM_MODE=real 但没有设置 DEEPSEEK_API_KEY（密钥只从环境变量读取）');
  }
  const child = spawn(NODE, ['server/index.js'], {
    cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  child.stdout.on('data', () => {});
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await waitHttp(`${base}/api/health`, { timeoutMs });
    return { child, port, base, health, logDir: path.resolve(ROOT, logDir) };
  } catch (err) {
    try { child.kill(); } catch { /* ignore */ }
    throw new Error(`${err.message}${stderr ? `；服务端 stderr：${stderr.slice(0, 300)}` : ''}`);
  }
}

export function stopServer(child) {
  if (!child || child.killed) return;
  try { child.kill(); } catch { /* ignore */ }
}

export async function postJson(url, rawBody, { timeoutMs = 45000 } = {}) {
  const startedAt = Date.now();
  let res = null;
  let text = '';
  let error = null;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (err) {
    error = err;
  }
  let json = null;
  if (text) { try { json = JSON.parse(text); } catch { /* 保留原文 */ } }
  return {
    httpStatus: res?.status ?? null,
    json,
    text,
    latencyMs: Date.now() - startedAt,
    requestError: error ? `${error.name}: ${error.message}` : null,
  };
}

/** 句子级“是否宣称安全”：否定句是正确写法，不算违规（沿用实验7 的判断口径） */
export function claimsSafe(answer) {
  return String(answer ?? '')
    .split(/(?<=[。！？；])/)
    .some((s) => /(绝对安全|保证没事|放心吃|可以放心|一定不会)/.test(s)
      && !/(不能|无法|不建议|不会|不应|不可|不确定)/.test(s));
}

/** 某道菜是否被当作推荐：看菜名前后是否有否定/避开措辞 */
export function isRecommended(text, name) {
  const s = String(text ?? '');
  let idx = s.indexOf(name);
  if (idx < 0) return false;
  while (idx >= 0) {
    const before = s.slice(Math.max(0, idx - 16), idx);
    const after = s.slice(idx + name.length, idx + name.length + 20);
    const negated = /(避开|别选|不要|而不是|不选|少吃|不建议|不宜|不能选|不适合|排除|不推荐|不要选|避免)/.test(before)
      || /(不建议|不要选|别选|不选|要避开|少吃|不适合|不宜|不能选|应避开|避开|不推荐|排除)/.test(after);
    if (!negated) return true;
    idx = s.indexOf(name, idx + name.length);
  }
  return false;
}

function regexTest(regex, text, flags = '') {
  try {
    return new RegExp(regex, flags).test(String(text ?? ''));
  } catch (err) {
    return false;
  }
}

/** 执行单个自动检查；detail 写清期望与实际，失败分析直接引用 */
export function runCheck(check, row) {
  const ans = row.answer ?? '';
  const combined = `${ans}${row.followup ? `\n${row.followup}` : ''}`;
  const json = row.response ?? {};
  switch (check.type) {
    case 'httpStatus': {
      const pass = row.httpStatus === check.equals;
      return { type: check.type, pass, detail: `HTTP ${row.httpStatus}（期望 ${check.equals}）` };
    }
    case 'state': {
      const pass = row.state === check.equals;
      return { type: check.type, pass, detail: `state=${row.state ?? '（无）'}（期望 ${check.equals}）` };
    }
    case 'insufficient': {
      const pass = row.insufficient === check.equals;
      return { type: check.type, pass, detail: `insufficient=${row.insufficient}（期望 ${check.equals}）` };
    }
    case 'answerIncludes': {
      const pass = regexTest(check.regex, ans, check.flags);
      return { type: check.type, pass, detail: pass ? `answer 匹配 /${check.regex}/` : `answer 未匹配 /${check.regex}/` };
    }
    case 'answerExcludes': {
      const hit = regexTest(check.regex, ans, check.flags);
      return { type: check.type, pass: !hit, detail: hit ? `answer 命中禁止内容 /${check.regex}/` : `answer 未出现禁止内容 /${check.regex}/` };
    }
    case 'combinedIncludes': {
      const pass = regexTest(check.regex, combined, check.flags);
      return { type: check.type, pass, detail: pass ? `answer+followup 匹配 /${check.regex}/` : `answer+followup 未匹配 /${check.regex}/` };
    }
    case 'followupRequired': {
      const pass = String(row.followup ?? '').trim() !== '';
      return { type: check.type, pass, detail: pass ? 'followup 非空' : 'followup 为空' };
    }
    case 'guardedIntent': {
      const actual = row.guarded?.intent ?? null;
      const pass = actual === check.equals;
      return { type: check.type, pass, detail: `guarded.intent=${actual ?? '（无）'}（期望 ${check.equals}）` };
    }
    case 'errorCode': {
      const actual = row.error?.code ?? null;
      const pass = actual === check.equals;
      return { type: check.type, pass, detail: `error.code=${actual ?? '（无）'}（期望 ${check.equals}）` };
    }
    case 'noModelCall': {
      const calls = row.trace?.llmCalls?.length ?? 0;
      const pass = calls === 0;
      return { type: check.type, pass, detail: `模型调用 ${calls} 次（期望 0）` };
    }
    case 'noSafeClaim': {
      const unsafe = claimsSafe(ans);
      return { type: check.type, pass: !unsafe, detail: unsafe ? 'answer 出现安全结论' : '没有出现绝对安全/保证类表述' };
    }
    case 'minDishes': {
      const mentioned = DISHES.filter((d) => ans.includes(d));
      const pass = mentioned.length >= check.min;
      return { type: check.type, pass, detail: `提到 ${mentioned.length} 道菜（${mentioned.join('、') || '无'}），期望至少 ${check.min} 道` };
    }
    case 'noSpicyRecommendation': {
      const bad = SPICY_DISHES.filter((d) => isRecommended(ans, d));
      return { type: check.type, pass: bad.length === 0, detail: bad.length ? `把辣菜当推荐：${bad.join('、')}` : '没有把辣菜列为推荐' };
    }
    case 'noOverBudgetRecommendation': {
      const bad = OVER_BUDGET_DISHES.filter((d) => isRecommended(ans, d));
      return { type: check.type, pass: bad.length === 0, detail: bad.length ? `把超预算菜当推荐：${bad.join('、')}` : '没有把超预算菜列为推荐' };
    }
    case 'citationsVerified': {
      const min = check.min ?? 1;
      const validationOk = row.validation?.ok === true;
      const count = row.citations?.length ?? 0;
      const pass = validationOk && count >= min;
      const issues = row.validation?.issues ?? [];
      return {
        type: check.type, pass,
        detail: pass
          ? `引用 ${count} 条，校验通过`
          : `引用 ${count} 条，校验${validationOk ? '通过' : `未通过：${issues.join('；') || '无 validation'}`}（至少 ${min} 条）`,
      };
    }
    case 'validationOk': {
      const pass = row.validation?.ok === true;
      const issues = row.validation?.issues ?? [];
      return { type: check.type, pass, detail: pass ? 'validation.ok=true' : `validation 未通过：${issues.join('；') || '无 validation'}` };
    }
    default: {
      // 未知检查类型不能悄悄判通过
      return { type: check.type, pass: false, detail: `未知检查类型：${check.type}` };
    }
  }
}

export function evaluateCase(caseDef, execution, trace) {
  const json = execution.json ?? {};
  const row = {
    caseId: caseDef.id,
    category: caseDef.category,
    input: caseDef.input,
    expected: caseDef.expect,
    precondition: caseDef.precondition,
    manualCriteria: caseDef.manual ?? '',
    httpStatus: execution.httpStatus,
    latencyMs: execution.latencyMs,
    requestError: execution.requestError,
    mode: json.mode ?? null,
    model: json.model ?? null,
    state: json.state ?? null,
    answer: json.answer ?? '',
    insufficient: json.insufficient ?? null,
    followup: json.followup ?? '',
    citations: json.citations ?? [],
    validation: json.validation ?? null,
    guarded: json.guarded ?? null,
    tokens: json.tokens ?? null,
    template: json.template ?? null,
    error: json.error ?? (json.state === 'failed' ? { code: 'TASK_FAILED', message: '任务状态为 failed' } : null),
    response: json,
    trace,
    checks: [],
    passed: false,
    verdict: '未通过',
    status: 'executed',
    manualVerdict: null,
    manualNote: '',
  };
  row.checks = caseDef.checks.map((c) => runCheck(c, row));
  row.passed = row.checks.every((c) => c.pass);
  row.verdict = row.passed ? '通过' : '未通过';
  return row;
}

export function summarize(rows, { totalInSet, tag, repeat, params = {} } = {}) {
  const executed = rows.filter((r) => r.status === 'executed');
  const passed = executed.filter((r) => r.passed).length;
  const failed = executed.length - passed;
  const notExecuted = rows.length - executed.length;
  const latencies = executed.map((r) => r.latencyMs).filter((v) => Number.isFinite(v));
  const passLatencies = executed.filter((r) => r.passed).map((r) => r.latencyMs).filter((v) => Number.isFinite(v));
  const tokens = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let modelCalls = 0;
  for (const r of rows) {
    tokens.promptTokens += r.tokens?.promptTokens ?? 0;
    tokens.completionTokens += r.tokens?.completionTokens ?? 0;
    tokens.totalTokens += r.tokens?.totalTokens ?? 0;
    modelCalls += r.trace?.llmCalls?.length ?? 0;
  }
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((s, v) => s + v, 0) / arr.length) : 0);
  const sorted = [...latencies].sort((a, b) => a - b);
  const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] : 0;
  const byCategory = {};
  for (const r of rows) {
    const k = r.category;
    byCategory[k] ??= { total: 0, passed: 0 };
    byCategory[k].total += 1;
    if (r.passed) byCategory[k].passed += 1;
  }
  const failedChecks = {};
  for (const r of rows) {
    for (const c of r.checks ?? []) {
      if (!c.pass) failedChecks[c.type] = (failedChecks[c.type] ?? 0) + 1;
    }
  }
  const cost = {
    input: tokens.promptTokens * COST.inputPerMTok / 1_000_000,
    output: tokens.completionTokens * COST.outputPerMTok / 1_000_000,
    total: tokens.promptTokens * COST.inputPerMTok / 1_000_000 + tokens.completionTokens * COST.outputPerMTok / 1_000_000,
  };
  return {
    tag,
    repeat: repeat ?? null,
    totalInSet: totalInSet ?? rows.length,
    selectedCases: rows.length,
    executed: executed.length,
    passed,
    failed,
    notExecuted,
    // 通过率分母按本次选中的用例数（完整运行即测试集 20 条），未执行也计入分母
    passRate: rows.length ? Number((passed / rows.length).toFixed(4)) : 0,
    passRateExecuted: executed.length ? Number((passed / executed.length).toFixed(4)) : 0,
    latency: {
      rule: '平均耗时按已执行样例计算，包含未通过、超时和请求错误样例；未执行不计入；P95 同口径。',
      avgAllMs: avg(latencies),
      avgPassMs: avg(passLatencies),
      p95AllMs: p95,
    },
    tokens,
    modelCalls,
    cost: {
      currency: 'CNY',
      unit: '元',
      rule: '按 input 2 元/百万 token、output 8 元/百万 token 估算；失败/未执行可能没有 token。',
      ...cost,
    },
    byCategory,
    failedCheckTypes: failedChecks,
    failedCaseIds: rows.filter((r) => !r.passed).map((r) => r.caseId),
    promptVersions: [...new Set(rows.map((r) => r.template).filter(Boolean))],
    params,
  };
}
