/**
 * 实验6 2.2：工具参数的 Schema 校验（不依赖第三方库）
 *
 * 支持字段级约束：type / required / enum / min / max / minLength / maxLength /
 * items.type / minItems / maxItems / pattern。
 * 只做"拒绝"不做"纠正"：类型不对就报错，不把 "十元" 当成 10，
 * 否则模型会以为参数被"猜对了"，学不到正确写法。
 */

const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);

function typeOf(v) {
  if (Array.isArray(v)) return 'array';
  if (v === null) return 'null';
  return typeof v;
}

function checkType(value, specType) {
  const actual = typeOf(value);
  if (specType === 'integer') return actual === 'number' && Number.isInteger(value);
  if (specType === 'number') return actual === 'number' && Number.isFinite(value);
  return actual === specType;
}

/**
 * @param {object} args 模型给出的参数（已 JSON 解析）
 * @param {object} schema 字段名 -> 约束
 * @param {object} opts { maxArgBytes }
 * @returns {{ok:boolean, errors:Array<{field:string, code:string, message:string}>, value:object}}
 */
export function validateArgs(args, schema, opts = {}) {
  const errors = [];
  const value = {};
  const maxArgBytes = opts.maxArgBytes ?? 4000;

  if (args == null) {
    return { ok: false, errors: [{ field: '$', code: 'ARGS_MISSING', message: '缺少参数对象' }], value };
  }
  if (typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, errors: [{ field: '$', code: 'ARGS_NOT_OBJECT', message: '参数必须是 JSON 对象' }], value };
  }
  const raw = JSON.stringify(args);
  if (raw.length > maxArgBytes) {
    return { ok: false, errors: [{ field: '$', code: 'ARGS_TOO_LARGE', message: `参数过大（${raw.length} 字符 > 上限 ${maxArgBytes}）` }], value };
  }

  // 未在 Schema 里声明的字段一律拒绝：防止模型自己"加字段"绕过约束
  const allowed = new Set(Object.keys(schema));
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      errors.push({ field: key, code: 'UNKNOWN_FIELD', message: `未知字段 ${key}（本工具只接受：${[...allowed].join('、')}）` });
    }
  }

  for (const [field, spec] of Object.entries(schema)) {
    const present = Object.prototype.hasOwnProperty.call(args, field);
    const v = args[field];
    if (!present || v === undefined || v === null) {
      if (spec.required) errors.push({ field, code: 'MISSING_REQUIRED', message: `缺少必填字段 ${field}` });
      else if (spec.default !== undefined) value[field] = spec.default;
      continue;
    }
    if (spec.type && !checkType(v, spec.type)) {
      errors.push({ field, code: 'TYPE_MISMATCH', message: `${field} 类型不对：期望 ${spec.type}，收到 ${typeOf(v)}（${JSON.stringify(v).slice(0, 40)}）` });
      continue;
    }
    value[field] = v;

    if (spec.enum && !spec.enum.includes(v)) {
      errors.push({ field, code: 'ENUM_INVALID', message: `${field} 取值不在允许范围（${spec.enum.join(' / ')}）` });
    }
    if (typeof v === 'number') {
      if (spec.min !== undefined && v < spec.min) errors.push({ field, code: 'OUT_OF_RANGE', message: `${field} 必须 ≥ ${spec.min}（收到 ${v}）` });
      if (spec.max !== undefined && v > spec.max) errors.push({ field, code: 'OUT_OF_RANGE', message: `${field} 必须 ≤ ${spec.max}（收到 ${v}）` });
    }
    if (typeof v === 'string') {
      if (spec.minLength !== undefined && v.length < spec.minLength) errors.push({ field, code: 'TOO_SHORT', message: `${field} 长度必须 ≥ ${spec.minLength}` });
      if (spec.maxLength !== undefined && v.length > spec.maxLength) errors.push({ field, code: 'TOO_LONG', message: `${field} 长度必须 ≤ ${spec.maxLength}（收到 ${v.length}）` });
      if (spec.pattern && !new RegExp(spec.pattern).test(v)) errors.push({ field, code: 'PATTERN_MISMATCH', message: `${field} 不匹配格式 ${spec.pattern}` });
    }
    if (Array.isArray(v)) {
      if (spec.minItems !== undefined && v.length < spec.minItems) errors.push({ field, code: 'TOO_FEW_ITEMS', message: `${field} 至少 ${spec.minItems} 项` });
      if (spec.maxItems !== undefined && v.length > spec.maxItems) errors.push({ field, code: 'TOO_MANY_ITEMS', message: `${field} 最多 ${spec.maxItems} 项` });
      if (spec.items) {
        const bad = v.findIndex((it) => !checkType(it, spec.items.type) || (spec.items.enum && !spec.items.enum.includes(it)));
        if (bad >= 0) errors.push({ field, code: 'ITEM_INVALID', message: `${field}[${bad}] 类型或取值不合法` });
      }
    }
  }

  return { ok: errors.length === 0, errors, value: errors.length === 0 ? value : {} };
}
