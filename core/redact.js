/**
 * 实验10：共享脱敏工具（服务端日志、发送给模型前的提问字段共用）。
 *
 * 日志只应保留排查问题需要的字段。手机号、邮箱、Bearer token、sk- 密钥等即使出现在
 * 用户提问或错误信息里，也不应原样落到本地日志文件，也不应随提示词发给外部模型。
 * 这里做递归字符串替换，不改变对象结构。
 */
const RULES = [
  { name: 'bearer', pattern: /Bearer\s+[A-Za-z0-9._-]{8,}/gi, replacement: 'Bearer ***' },
  { name: 'sk-key', pattern: /\bsk-[A-Za-z0-9_-]{8,}\b/g, replacement: 'sk-***' },
  { name: 'phone', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g, replacement: '1**********' },
  { name: 'email', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, replacement: '[email]' },
  { name: 'aws-key', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, replacement: 'AKIA***' },
];

export function redactText(value) {
  let s = String(value ?? '');
  for (const { pattern, replacement } of RULES) s = s.replace(pattern, replacement);
  return s;
}

export function redactSensitive(value) {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactSensitive(v)]));
  }
  return value;
}

export { RULES as REDACTION_RULES };
