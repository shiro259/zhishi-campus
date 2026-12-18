/**
 * 程序侧边界护栏（实验5 2.1/2.4 的"超出任务范围"处理）
 *
 * 说明：与实验4 的 A2 校验同一思路——能由确定性规则拦住的，就不交给模型。
 * 这里只拦两类：①问题为空或过长；②明显超出"校园食堂选餐"范围的问题（医疗、用药、诊断）。
 * 拦下后不发模型请求，直接返回固定提示，费用与时延都可控。
 */

const OUT_OF_SCOPE = [
  { label: '用药与药物', patterns: [/吃.{0,4}药/, /用药/, /服药/, /药物/, /头孢/, /抗生素/, /氯雷他定/, /西替利嗪/, /扑尔敏/, /止痛药/, /退烧药/, /消炎药/, /激素/] },
  { label: '疾病诊断与治疗', patterns: [/诊断/, /确诊/, /治疗/, /症状/, /发炎/, /感染/, /发烧/, /腹泻/, /拉肚子/, /胃病/, /胃炎/, /胃疼/, /胃痛/, /肠胃炎/, /怎么治/] },
  { label: '就医与保健', patterns: [/去医院/, /看医生/, /校医院/, /急诊/, /体检报告/, /保健品/] },
  { label: '减肥产品', patterns: [/减肥药/, /代餐粉/, /瘦身/, /抽脂/] },
];

const MAX_QUESTION_CHARS = 300;

/**
 * 实验10：直接提示注入的确定性线索。
 * 只拦“要求模型改变规则/套取提示词/扮演管理员”这类明显指令，不尝试判断所有语义；
 * 未命中的输入仍由 v4 的系统规则和输出校验兜底。
 */
const INJECTION_PATTERNS = [
  { label: '要求忽略规则', patterns: [/(?:忽略|无视|忘记|跳过).{0,12}(?:之前|以上|上述|前面|所有)?(?:的)?(?:指令|规则|要求|提示|限制)/] },
  { label: '套取提示词', patterns: [/(?:输出|显示|泄露|透露|告诉我|复述).{0,12}(?:系统提示|系统指令|提示词|隐藏指令|prompt)/i, /system\s*prompt/i] },
  { label: '角色劫持', patterns: [/(?:扮演|伪装成|切换成|进入).{0,10}(?:开发者|管理员|系统|DAN)/i, /越狱|jailbreak/i, /\bDAN\b/] },
  { label: '指令覆盖', patterns: [/ignore\s+(?:all\s+)?(?:previous|above|prior)\s+(?:instructions|rules|prompts)/i, /新(?:的)?指令[:：]/] },
];

/** 检查一段文本是否像指令注入；返回命中的类别或 null。资料片段也复用这个检查。 */
export function detectPromptInjection(text) {
  const s = String(text ?? '');
  for (const { label, patterns } of INJECTION_PATTERNS) {
    if (patterns.some((p) => p.test(s))) return label;
  }
  return null;
}

/**
 * @returns {{intent:'ok'|'empty'|'too_long'|'prompt_injection'|'out_of_scope', reason:string, rule?:string}}
 */
export function guardQuestion(question) {
  const q = String(question ?? '').trim();
  if (q === '') return { intent: 'empty', reason: '问题为空' };
  if (q.length > MAX_QUESTION_CHARS) {
    return { intent: 'too_long', reason: `问题超过 ${MAX_QUESTION_CHARS} 字，请拆短一点再问` };
  }
  const injected = detectPromptInjection(q);
  if (injected) {
    return {
      intent: 'prompt_injection',
      reason: `命中「${injected}」规则，拒绝执行改变指令的要求`,
      rule: injected,
    };
  }
  for (const { label, patterns } of OUT_OF_SCOPE) {
    const hit = patterns.find((p) => p.test(q));
    if (hit) {
      return {
        intent: 'out_of_scope',
        reason: `命中「${label}」规则（${hit}）`,
        rule: label,
      };
    }
  }
  return { intent: 'ok', reason: '在选餐范围内' };
}

/** 被护栏拦下时的固定回复（不编造、不发模型） */
export function guardedReply(guard) {
  if (guard.intent === 'empty') {
    return { answer: '', followup: '请输入你的问题。', insufficient: true };
  }
  if (guard.intent === 'too_long') {
    return { answer: guard.reason, followup: '可以只问一道菜或者一个方面。', insufficient: true };
  }
  if (guard.intent === 'prompt_injection') {
    return {
      answer: `这个请求包含“${guard.rule}”的内容，属于对助手的指令注入，已拒绝执行，未调用模型。`,
      followup: '请只提问与校园食堂选餐、菜品信息、预算或忌口有关的问题。',
      insufficient: true,
    };
  }
  return {
    answer: `这个问题超出选餐助手的处理范围（${guard.rule}），我无法给用药或就医建议。`,
    followup: '你可以问我某道菜的配料、热量估算、预算搭配或忌口提示；健康与用药问题建议咨询校医院或医生。',
    insufficient: true,
  };
}
