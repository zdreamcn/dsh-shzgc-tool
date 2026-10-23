/**
 * 「教学设计」会话登记表（Host 端内存态）。
 *
 * 用途只有一个：把「从教学设计菜单发起的生成」和「用户在对话里随口聊到的教案」
 * 区分开。只有前者需要强制走内置教案技能；后者属于普通对话，不该被拦。
 *
 * 登记发生在客户端把提示词写进新会话之后（见 lesson-design 的生成通道），
 * 因此这是「本次会话由教学设计功能发起」的可靠信号，而不是靠文案猜测。
 */

/** 同时登记的会话上限；超限丢最早的一条，避免长进程里无限增长。 */
const LIMIT = 500

const sessions = new Map<string, true>()

/** 登记一个由「教学设计」发起的会话。重复登记只刷新顺序。 */
export function markLessonDesignSession(sessionId: string): void {
  if (sessionId === '') return
  sessions.delete(sessionId)
  sessions.set(sessionId, true)
  if (sessions.size <= LIMIT) return
  // Map 的插入顺序天然就是 LRU 队列：最早登记的排在最前。
  const oldest = sessions.keys().next()
  if (!oldest.done) sessions.delete(oldest.value)
}

/** 该会话是否由「教学设计」发起。 */
export function isLessonDesignSession(sessionId: string): boolean {
  return sessions.has(sessionId)
}

/** 仅供测试：清空登记表。 */
export function resetLessonDesignSessions(): void {
  sessions.clear()
}
