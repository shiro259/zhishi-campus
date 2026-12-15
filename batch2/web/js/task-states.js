/**
 * 实验8 任务状态机（2.3）：界面上的状态与合法转换集中在这里，页面与测试共用同一份定义。
 *
 *   idle ──提交──▶ processing ──模型返回──▶ success
 *                      │                    ├── 保存记录 ──▶ saved
 *                      ├── 模型不可用 ──▶ degraded（降级为规则摘录，仍可用）
 *                      ├── 用户取消/断开 ──▶ cancelled（迟到结果丢弃）
 *                      └── 输入/检索错误 ──▶ failed
 *   任意终态都可以"重试/重新提问"回到 processing；"放弃"回到 idle。
 */

export const STATES = {
  IDLE: 'idle',
  PROCESSING: 'processing',
  SUCCESS: 'success',
  DEGRADED: 'degraded',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
  SAVED: 'saved',
};

export const LABELS = {
  idle: '未开始',
  processing: '处理中',
  success: '已完成',
  degraded: '已降级（规则摘录）',
  cancelled: '已取消',
  failed: '失败',
  saved: '已保存到今日记录',
};

/** 合法转换表：不在这里的组合一律拒绝（避免出现"已取消还显示成功"这类状态错乱） */
export const TRANSITIONS = {
  idle: ['processing'],
  processing: ['success', 'degraded', 'failed', 'cancelled'],
  success: ['processing', 'saved', 'idle'],
  degraded: ['processing', 'saved', 'idle'],
  failed: ['processing', 'idle'],
  cancelled: ['processing', 'idle'],
  saved: ['processing', 'idle'],
};

export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to);
}

/** 终态：只有终态才允许刷新后恢复/提示 */
export const TERMINAL = ['success', 'degraded', 'cancelled', 'failed', 'saved'];

/** 任务记录保存在 sessionStorage：刷新后能提示"上次任务被中断"，不做假恢复 */
const KEY = 'zs:ragTask';

export function saveTask(task) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...task, updatedAt: new Date().toISOString() }));
  } catch { /* 隐私模式下不可用则跳过 */ }
}

export function loadTask() {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearTask() {
  try {
    sessionStorage.removeItem(KEY);
  } catch { /* ignore */ }
}
