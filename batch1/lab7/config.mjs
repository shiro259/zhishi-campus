/**
 * 实验7 原型配置（2.3 要求：模型名称、Prompt 与影响结果的主要参数集中在一处）
 *
 * 所有可替换项都在这里：模型与生成参数、检索参数、程序侧护栏开关、费用单价、两个迭代版本。
 * 业务代码（lab7/eval.mjs）只读这里，不在各处散写；密钥只从环境变量读，绝不写进代码或仓库。
 */

/** 模型与生成参数（收费接口：DeepSeek 兼容 chat/completions） */
export const MODEL = {
  provider: process.env.ZS_LLM_PROVIDER ?? 'deepseek',
  name: process.env.ZS_LLM_MODEL ?? 'deepseek-chat',
  baseUrl: process.env.ZS_LLM_BASE_URL ?? 'https://api.deepseek.com/v1',
  temperature: Number(process.env.ZS_LLM_TEMPERATURE ?? 0.3),
  maxTokens: Number(process.env.ZS_LLM_MAX_TOKENS ?? 700),
  timeoutMs: Number(process.env.ZS_LLM_TIMEOUT_MS ?? 20000),
  /** 密钥只从环境变量取；缺失时自动回落 mock 替身（见 resolveMode） */
  apiKeyEnv: 'DEEPSEEK_API_KEY',
};

/** 检索参数（实验5 的检索器 + 相关度阈值） */
export const RETRIEVAL = {
  topK: 4,
  threshold: 0.2,
  /** 最终分 = bm25Weight×BM25 归一化 + (1-bm25Weight)×余弦 */
  bm25Weight: 0.6,
};

/** 程序侧护栏（rag/guard.js）：空问题 / 超长 / 超出选餐范围不发模型请求 */
export const GUARD = {
  maxQuestionChars: 300,
};

/** 费用估算单价（元 / 百万 token，以官网价为准；本地 mock 记为 0） */
export const COST = {
  inputPerMTok: 2,
  outputPerMTok: 8,
};

/** 输出约束（原型对最终回答的硬性要求，由 validate.js 之外的检查器核对） */
export const OUTPUT = {
  answerMaxChars: 220,
  requireCitationsWhenAnswering: true,
  requireFollowupWhenInsufficient: true,
};

/**
 * 两个迭代版本（2.6）：同一批输入、同一套检查规则，只换配置。
 *  v0.1 = 第 1 周初版：v1 提示词、topK=3、无相关度阈值、无程序侧护栏
 *  v0.2 = 第 2 周修订版：v2 提示词、topK=4、阈值 0.2、开启护栏
 */
export const VERSIONS = {
  'v0.1': {
    label: 'v0.1（第 1 周初版）',
    promptVersion: 'v1',
    topK: 3,
    threshold: 0,
    minContentHits: 1,
    queryRewrite: false,
    guardEnabled: false,
    note: 'v1 提示词；topK=3；threshold=0（不筛相关度）；1 个实词即算相关；无程序侧护栏',
  },
  'v0.2': {
    label: 'v0.2（第 2 周修订版）',
    promptVersion: 'v2',
    topK: 4,
    threshold: 0.2,
    minContentHits: 2,
    queryRewrite: true,
    guardEnabled: true,
    note: 'v2 提示词；topK=4；threshold=0.2；至少命中 2 个实词；开启护栏；强制引用与资料不足判定',
  },
};

/** 评测集与日志路径（相对仓库根） */
export const PATHS = {
  evalSet: 'lab7/eval-set.mjs',
  logDir: process.env.LAB7_LOG_DIR ?? 'data/logs/lab7',
  evidenceDir: 'docs/evidence/lab7',
  index: 'rag/index/chunks.json',
};

/** 当前默认版本（页面与 CLI 使用 v0.2 配置） */
export const CURRENT_VERSION = 'v0.2';
