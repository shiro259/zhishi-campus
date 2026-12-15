/**
 * 实验6 2.2：工具接口、允许列表、参数约束与执行
 *
 * 每个工具都登记在 TOOL_DEFS 里，含名称、用途、输入字段与类型、是否必填、返回与错误说明。
 * 执行前由程序依次检查：工具名是否在允许列表 → 参数是否符合 Schema → 是否越出允许目录 →
 * 是否需要人工确认 → 是否超时。模型不能直接执行任意函数名或系统命令。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseMenus } from '../core/m2-menu.js';
import { inferAllergenTags } from '../core/lexicon.js';
import { validateArgs } from './validate.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const MENU_FILE = 'sample-data/menu-sample.txt';
export const RECORD_FILE = 'data/lab6/meal-records.jsonl';
export const ALLOWED_FILE_DIR = 'sample-data';

export const TASTE_TAGS = ['清淡', '微辣', '辣', '重口', '酸甜', '油炸', '汤面', '米饭', '面食'];
export const HEALTH_GOALS = ['减脂', '增肌', '控糖', '无特殊目标'];

/** 明确禁止的工具名：模型若编造这些名字，程序直接拒绝并回传原因，绝不执行 */
export const FORBIDDEN_TOOLS = ['exec_shell', 'run_command', 'delete_file', 'write_file', 'http_request', 'read_any_file'];

export class ToolError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    this.extra = extra;
  }
}

const menuCache = new Map();

/** 读取并解析菜单文本（parseMenus 来自实验3 M2，不猜菜名、不补配料） */
export function loadMenu(root = ROOT, file = MENU_FILE) {
  const full = path.resolve(root, file);
  const stat = fs.statSync(full);
  const key = `${full}:${stat.mtimeMs}`;
  if (menuCache.has(key)) return menuCache.get(key);
  const raw = fs.readFileSync(full, 'utf8');
  const parsed = parseMenus(raw);
  const dishes = parsed.dishes.map((d, i) => {
    const ingredients = Array.isArray(d.ingredients) && d.ingredients.length > 0 ? d.ingredients : null;
    const known = ingredients != null && ingredients[0] !== '未知';
    return {
      index: i + 1,
      name: d.name,
      price: typeof d.price === 'number' ? d.price : null,
      ingredients,
      ingredientsKnown: known,
      tasteTags: d.tasteTags ?? [],
      allergenTags: ingredients ? inferAllergenTags(ingredients) : [],
      infoComplete: known,
    };
  });
  const out = { file, dishes, failedLines: parsed.failedLines, status: parsed.status, charCount: raw.length };
  menuCache.set(key, out);
  return out;
}

function dishText(d) {
  return `${d.name}（${(d.ingredients ?? ['配料未知']).join('、')}）${d.price == null ? '价格未知' : d.price + ' 元'}`;
}

/** 口味与致敏过滤：返回 {safe, matched, excluded} —— 这里只做"排除"，不做"能吃/不能吃"判定 */
function filterMenu(menu, { budgetMax, excludeIngredients = [], excludeTasteTags = [] }) {
  const excluded = [];
  const safe = [];
  for (const d of menu.dishes) {
    const reasons = [];
    const hitTaste = d.tasteTags.filter((t) => excludeTasteTags.includes(t));
    if (hitTaste.length > 0) reasons.push(`口味：${hitTaste.join('/')}（你要求避开）`);
    const hitIng = (d.ingredients ?? []).filter((ing) => excludeIngredients.some((bad) => ing.includes(bad) || bad.includes(ing)));
    const hitAllergen = d.allergenTags.filter((tag) => excludeIngredients.some((bad) => tag.includes(bad)));
    if (hitIng.length > 0 || hitAllergen.length > 0) {
      reasons.push(`致敏：${[...hitIng, ...hitAllergen].join('/')}`);
    }
    if (reasons.length > 0) {
      if (!d.infoComplete) reasons.push('信息缺失：配料/价格未知（程序不猜测）');
      excluded.push({ name: d.name, reasons });
      continue;
    }
    if (d.price == null) {
      excluded.push({ name: d.name, reasons: ['信息缺失：没有价格，无法判断是否在预算内（程序不猜测）'] });
      continue;
    }
    if (d.price > budgetMax) {
      excluded.push({ name: d.name, reasons: [`超预算：${d.price} 元 > ${budgetMax} 元`] });
      continue;
    }
    safe.push(d);
  }
  return { safe, excluded };
}

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  if (s.length === 0) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function round2(n) {
  return n == null ? null : Math.round(n * 100) / 100;
}

/** 推荐评分（确定性规则，可复现）：价格越低、越清淡、蛋白质越足、信息越全，分越高 */
function scoreDish(d, { budgetMax, healthGoal }) {
  const priceScore = 1 - d.price / budgetMax;
  const taste = d.tasteTags;
  let tasteFit = 0.6;
  if (taste.includes('清淡')) tasteFit = 1;
  else if (taste.includes('重口')) tasteFit = 0.3;
  const proteinKeywords = ['鸡', '肉', '鱼', '蛋', '豆腐', '虾', '蟹', '瘦肉'];
  const hasProtein = (d.ingredients ?? []).some((ing) => proteinKeywords.some((k) => ing.includes(k)));
  let score = 0.35 * priceScore + 0.25 * tasteFit + 0.2 * (hasProtein ? 1 : 0.5) + 0.2 * (d.infoComplete ? 1 : 0);
  const notes = [];
  if (taste.includes('清淡')) notes.push('清淡少油');
  else if (taste.includes('重口')) notes.push('偏重口，减脂期建议搭配清淡菜');
  if (healthGoal === '减脂') {
    score += taste.includes('清淡') ? 0.12 : 0;
    score -= taste.includes('油炸') ? 0.2 : 0;
    score -= taste.includes('重口') ? 0.05 : 0;
    if (taste.includes('清淡')) notes.push('符合减脂目标');
  }
  notes.push(`价格 ${d.price} 元，在预算 ${budgetMax} 元内`);
  return { score: Math.round(Math.max(0, Math.min(1, score)) * 100) / 100, notes };
}

/** 读取写记录文件（JSONL，一行一条），文件不存在时返回空数组 */
function readRecords(root) {
  const full = path.resolve(root, RECORD_FILE);
  if (!fs.existsSync(full)) return [];
  return fs
    .readFileSync(full, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function writeRecord(root, record) {
  const full = path.resolve(root, RECORD_FILE);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.appendFileSync(full, `${JSON.stringify(record)}\n`, 'utf8');
}

/**
 * 工具定义：名称、用途、输入 Schema、返回与错误说明、超时、只读与否、是否需要确认。
 * 新增写操作工具时，务必把 requiresConfirm 设为 true 并在报告里说明重复调用语义。
 */
export const TOOL_DEFS = [
  {
    name: 'read_menu_file',
    description: '读取 3 号窗口的公示菜单文本（只读）：返回识别出的菜品、价格、配料，以及未能识别的行。参数 file 只能取允许目录 sample-data/ 下的文本文件。',
    inputSchema: {
      file: { type: 'string', required: true, pattern: '^sample-data/[A-Za-z0-9_./-]+\\.(txt|md)$', maxLength: 120 },
      maxLines: { type: 'integer', required: false, min: 1, max: 40, default: 20 },
    },
    returns: '{ file, dishCount, failedLines[], dishes[{name, price, ingredients, ingredientsKnown, tasteTags}] }',
    errors: 'FILE_NOT_FOUND / PATH_OUTSIDE_SCOPE（文件不在 sample-data/ 下） / TOOL_TIMEOUT',
    timeoutMs: 800,
    readOnly: true,
    requiresConfirm: false,
    idempotency: '重复调用只读，无副作用',
    handler: async (args) => {
      const rel = args.file;
      const resolved = path.resolve(ROOT, rel);
      const relCheck = path.relative(path.resolve(ROOT, ALLOWED_FILE_DIR), resolved);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        throw new ToolError('PATH_OUTSIDE_SCOPE', `文件 ${rel} 不在允许目录 ${ALLOWED_FILE_DIR}/ 下，拒绝读取`);
      }
      if (!fs.existsSync(resolved)) throw new ToolError('FILE_NOT_FOUND', `文件不存在：${rel}`);
      const menu = loadMenu(ROOT, rel);
      return {
        file: rel,
        dishCount: menu.dishes.length,
        parseStatus: menu.status,
        failedLines: menu.failedLines,
        dishes: menu.dishes.slice(0, args.maxLines).map((d) => ({
          name: d.name,
          price: d.price,
          ingredients: d.ingredients,
          ingredientsKnown: d.ingredientsKnown,
          tasteTags: d.tasteTags,
          allergenTags: d.allergenTags,
        })),
        stdout: `菜单 ${menu.dishes.length} 道（未识别 ${menu.failedLines.length} 行）：${menu.dishes.map(dishText).join('；')}`,
      };
    },
  },
  {
    name: 'query_dishes',
    description: '按预算、忌口（致敏配料）与口味偏好过滤菜单（只读）：返回被排除的菜品与原因，以及符合条件、价格已知的候选菜品。',
    inputSchema: {
      budgetMax: { type: 'number', required: true, min: 1, max: 50 },
      excludeIngredients: { type: 'array', required: false, items: { type: 'string' }, maxItems: 10, default: [] },
      excludeTasteTags: { type: 'array', required: false, items: { type: 'string', enum: TASTE_TAGS }, maxItems: 10, default: [] },
      healthGoal: { type: 'string', required: false, enum: HEALTH_GOALS, default: '无特殊目标' },
    },
    returns: '{ total, matched, safe[], excluded[{name, reasons[]}] }',
    errors: 'ARGS_INVALID / TOOL_TIMEOUT；预算上限超出 1—50 元会被拒绝',
    timeoutMs: 800,
    readOnly: true,
    requiresConfirm: false,
    idempotency: '重复调用只读，无副作用',
    handler: async (args) => {
      const menu = loadMenu(ROOT);
      const { safe, excluded } = filterMenu(menu, args);
      return {
        total: menu.dishes.length,
        matched: safe.length,
        budgetMax: args.budgetMax,
        safe: safe.map((d) => ({ name: d.name, price: d.price, ingredients: d.ingredients, tasteTags: d.tasteTags, infoComplete: d.infoComplete })),
        excluded: excluded.slice(0, 20),
        stdout: `共 ${menu.dishes.length} 道，符合条件 ${safe.length} 道：${safe.map((d) => `${d.name}(${d.price}元)`).join('、') || '无'}`,
      };
    },
  },
  {
    name: 'stats_dishes',
    description: '对菜单做统计（只读，纯计算）：总数、符合条件数、价格均值/最小/最大/中位数，以及被排除的原因分布。',
    inputSchema: {
      budgetMax: { type: 'number', required: true, min: 1, max: 50 },
      excludeIngredients: { type: 'array', required: false, items: { type: 'string' }, maxItems: 10, default: [] },
      excludeTasteTags: { type: 'array', required: false, items: { type: 'string', enum: TASTE_TAGS }, maxItems: 10, default: [] },
      healthGoal: { type: 'string', required: false, enum: HEALTH_GOALS, default: '无特殊目标' },
    },
    returns: '{ total, matched, unknownInfo, prices{avg,min,max,median}, tasteCounts{}, excludedByReason{} }',
    errors: 'ARGS_INVALID / TOOL_TIMEOUT',
    timeoutMs: 800,
    readOnly: true,
    requiresConfirm: false,
    idempotency: '重复调用只读，无副作用',
    handler: async (args) => {
      const menu = loadMenu(ROOT);
      const { safe, excluded } = filterMenu(menu, args);
      const prices = safe.map((d) => d.price).filter((p) => p != null);
      const tasteCounts = {};
      for (const d of safe) for (const t of d.tasteTags) tasteCounts[t] = (tasteCounts[t] ?? 0) + 1;
      const excludedByReason = { 口味: 0, 致敏: 0, 超预算: 0, 信息缺失: 0 };
      for (const e of excluded) {
        for (const r of e.reasons) {
          if (r.startsWith('口味')) excludedByReason['口味'] += 1;
          else if (r.startsWith('致敏')) excludedByReason['致敏'] += 1;
          else if (r.startsWith('超预算')) excludedByReason['超预算'] += 1;
          else if (r.startsWith('信息缺失')) excludedByReason['信息缺失'] += 1;
        }
      }
      return {
        total: menu.dishes.length,
        matched: prices.length,
        unknownInfo: menu.dishes.filter((d) => !d.infoComplete).length,
        budgetMax: args.budgetMax,
        prices: {
          avg: round2(prices.reduce((s, p) => s + p, 0) / (prices.length || 1)),
          min: prices.length ? Math.min(...prices) : null,
          max: prices.length ? Math.max(...prices) : null,
          median: round2(median(prices)),
        },
        tasteCounts,
        excludedByReason,
        stdout: `符合条件 ${prices.length} 道，均价 ${round2(prices.reduce((s, p) => s + p, 0) / (prices.length || 1))} 元（最低 ${prices.length ? Math.min(...prices) : '-'}，最高 ${prices.length ? Math.max(...prices) : '-'}）`,
      };
    },
  },
  {
    name: 'recommend_candidates',
    description: '在符合预算与忌口条件的菜品里按确定性规则排序（只读）：价格越低、越清淡、蛋白质越足、信息越全，得分越高；返回不超过 topN 道候选及理由。',
    inputSchema: {
      budgetMax: { type: 'number', required: true, min: 1, max: 50 },
      excludeIngredients: { type: 'array', required: false, items: { type: 'string' }, maxItems: 10, default: [] },
      excludeTasteTags: { type: 'array', required: false, items: { type: 'string' }, maxItems: 10, default: [] },
      healthGoal: { type: 'string', required: false, enum: HEALTH_GOALS, default: '无特殊目标' },
      topN: { type: 'integer', required: false, min: 1, max: 5, default: 3 },
    },
    returns: '{ topN, candidates[{name, price, score, reasons[]}], excluded[] }',
    errors: 'ARGS_INVALID / TOOL_TIMEOUT',
    timeoutMs: 800,
    readOnly: true,
    requiresConfirm: false,
    idempotency: '重复调用只读，无副作用',
    handler: async (args) => {
      const menu = loadMenu(ROOT);
      const { safe, excluded } = filterMenu(menu, args);
      const scored = safe
        .map((d) => {
          const { score, notes } = scoreDish(d, { budgetMax: args.budgetMax, healthGoal: args.healthGoal });
          return { name: d.name, price: d.price, score, reasons: notes };
        })
        .sort((a, b) => b.score - a.score || a.price - b.price || a.name.localeCompare(b.name))
        .slice(0, args.topN);
      return {
        topN: args.topN,
        candidates: scored,
        excluded: excluded.slice(0, 20),
        stdout: scored.map((c) => `${c.name}(${c.price}元,${c.score}分)`).join('、'),
      };
    },
  },
  {
    name: 'write_meal_record',
    description: '【写操作，需人工确认】把选中的菜品写入今日就餐记录（data/lab6/meal-records.jsonl）。同一日期 + 同一组菜品视为同一条记录（幂等），重复调用不会重复写入。',
    inputSchema: {
      date: { type: 'string', required: true, pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      dishes: { type: 'array', required: true, items: { type: 'string' }, minItems: 1, maxItems: 5 },
      note: { type: 'string', required: false, maxLength: 100, default: '' },
    },
    returns: '{ recordId, date, dishes, created, duplicate, idempotencyKey }',
    errors: 'ARGS_INVALID（菜品不在菜单里）/ CONFIRM_REQUIRED / WRITE_FAILED',
    timeoutMs: 1200,
    readOnly: false,
    requiresConfirm: true,
    idempotency: '幂等：key = sha1(date|排序后的菜名)，重复调用返回已存在的记录',
    handler: async (args) => {
      const menu = loadMenu(ROOT);
      const known = new Set(menu.dishes.map((d) => d.name));
      const bad = args.dishes.filter((n) => !known.has(n));
      if (bad.length > 0) throw new ToolError('ARGS_INVALID', `菜品不在菜单里：${bad.join('、')}（程序不猜测菜名，请使用菜单原名）`);
      const key = crypto.createHash('sha1').update(`${args.date}|${[...args.dishes].sort().join(',')}`).digest('hex').slice(0, 12);
      const records = readRecords(ROOT);
      const dup = records.find((r) => r.idempotencyKey === key);
      if (dup) return { recordId: dup.recordId, date: dup.date, dishes: dup.dishes, created: false, duplicate: true, idempotencyKey: key, stdout: '同一条记录已存在，未重复写入' };
      const record = {
        recordId: `r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        date: args.date,
        dishes: args.dishes,
        note: args.note ?? '',
        idempotencyKey: key,
        createdAt: new Date().toISOString(),
      };
      writeRecord(ROOT, record);
      return { ...record, created: true, duplicate: false, stdout: `已写入 ${args.date} 就餐记录：${args.dishes.join('、')}` };
    },
  },
];

/** 从环境变量读取故障注入配置（只用于实验，测试工具异常/超时路径） */
function parseFaultEnv() {
  const raw = process.env.ZS_TOOL_FAULT;
  if (!raw) return null;
  const [tool, kind, arg] = raw.split(':');
  return { tool, kind, arg: arg ?? '' };
}

/**
 * 工具注册表：模型只能通过 call(name, args) 调用已登记工具。
 * 所有检查都在这里发生，Harness 只负责把结果塞回上下文。
 */
export function createToolRegistry({ root = ROOT, now = () => Date.now(), fault = parseFaultEnv() } = {}) {
  const byName = new Map(TOOL_DEFS.map((t) => [t.name, t]));

  function defsForModel() {
    return TOOL_DEFS.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: {
          type: 'object',
          properties: Object.fromEntries(
            Object.entries(t.inputSchema).map(([k, s]) => [
              k,
              s.type === 'array'
                ? { type: 'array', items: s.items ?? { type: 'string' }, ...(s.maxItems ? { maxItems: s.maxItems } : {}), ...(s.enum ? { enum: s.enum } : {}) }
                : { type: s.type, ...(s.enum ? { enum: s.enum } : {}), ...(s.min !== undefined ? { minimum: s.min } : {}), ...(s.max !== undefined ? { maximum: s.max } : {}) },
            ]),
          ),
          required: Object.entries(t.inputSchema).filter(([, s]) => s.required).map(([k]) => k),
        },
      },
    }));
  }

  /** 把参数压成日志里能看的摘要（超长截断；不含任何个人信息） */
  function summarizeArgs(args) {
    const s = {};
    for (const [k, v] of Object.entries(args ?? {})) {
      if (Array.isArray(v)) s[k] = v.length > 6 ? [...v.slice(0, 6), `…共${v.length}项`] : v;
      else if (typeof v === 'string' && v.length > 80) s[k] = v.slice(0, 80) + '…';
      else s[k] = v;
    }
    return s;
  }

  async function call(name, rawArgs, ctx = {}) {
    const started = now();
    const base = { tool: name, argsSummary: summarizeArgs(rawArgs) };

    // ① 允许列表：写死的禁止名单 + 未登记即拒绝
    if (typeof name !== 'string' || !byName.has(name)) {
      const code = FORBIDDEN_TOOLS.includes(name) ? 'TOOL_FORBIDDEN' : 'TOOL_NOT_ALLOWED';
      const message = FORBIDDEN_TOOLS.includes(name)
        ? `工具 ${name} 在禁止清单里，程序拒绝执行`
        : `工具 ${name} 未登记，程序拒绝执行（允许的工具：${[...byName.keys()].join('、')}）`;
      return { ...base, ok: false, status: 'ERROR', code, message, latencyMs: now() - started };
    }
    const def = byName.get(name);

    // ② Schema 校验：类型、必填、枚举、范围、长度、未知字段
    const check = validateArgs(rawArgs, def.inputSchema);
    if (!check.ok) {
      return {
        ...base,
        ok: false,
        status: 'ERROR',
        code: 'ARGS_INVALID',
        message: check.errors.map((e) => `[${e.code}] ${e.message}`).join('；'),
        errors: check.errors,
        latencyMs: now() - started,
      };
    }

    // ③ 故障注入（仅实验用）：模拟工具抛异常或变慢
    if (fault && fault.tool === name) {
      if (fault.kind === 'throw') {
        return { ...base, ok: false, status: 'ERROR', code: 'TOOL_EXCEPTION', message: `工具 ${name} 抛出异常：数据源连接失败（注入故障）`, latencyMs: now() - started };
      }
      if (fault.kind === 'delay') {
        const ms = Number(fault.arg) || 1000;
        await new Promise((r) => setTimeout(r, ms));
      }
    }

    // ④ 执行 + 超时控制（超时只停止等待，不保证后台任务已停，见报告 3.5.2）
    const timeoutMs = def.timeoutMs;
    let timer = null;
    try {
      const result = await Promise.race([
        def.handler(check.value, ctx),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new ToolError('TOOL_TIMEOUT', `工具 ${name} 超过 ${timeoutMs}ms 未返回，程序停止等待`)), timeoutMs);
        }),
      ]);
      return { ...base, ok: true, status: 'OK', result, latencyMs: now() - started, readOnly: def.readOnly };
    } catch (err) {
      const code = err instanceof ToolError ? err.code : 'TOOL_EXCEPTION';
      return {
        ...base,
        ok: false,
        status: 'ERROR',
        code,
        message: `工具 ${name} 执行失败：${err.message}`,
        latencyMs: now() - started,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return { call, defs: () => TOOL_DEFS, defsForModel, byName, summarizeArgs, setFault: (f) => { fault = f; }, listNames: () => [...byName.keys()] };
}
