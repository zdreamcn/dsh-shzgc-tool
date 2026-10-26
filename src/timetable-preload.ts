/**
 * 课表预加载。
 *
 * 目的：让用户点进课表时直接命中缓存，而不是等几秒。
 *
 * 关键设计决定：**直接在进程内调用 jwSession，不走本机 HTTP 路由**。
 *
 * 原因：业务路由的认证依赖请求头（Host / Origin / sec-fetch-site），
 * 由宿主的 connection.requestRejection 校验。进程内自己发请求要伪造这些头，
 * 既脆弱又可能被安全策略拒绝。而预热的目的只是把数据灌进缓存，
 * 直接调取数函数更直接，也不需要经过认证 —— 这是进程内部的正当调用。
 *
 * 预热失败静默：预热只是优化，失败不能让用户看到错误、也不能拖慢启动。
 */
import type { Context } from '@deepseek-ai/cordis'
import { TimetableCache, cacheKeyFrom } from './timetable-cache.ts'

/** 启动后延迟多久开始预热。留出时间让宿主先把界面渲染出来。 */
export const PRELOAD_DELAY_MS = 8_000

/** 预热时使用的取数函数集合（由 index.ts 注入，避免这里反向依赖 jw-session 的细节）。 */
export type PreloadSources = {
  /** 教师课表名册（不带 jgh）。 */
  teacherRoster: () => Promise<unknown>
  /** 班级课表列表。 */
  classList: () => Promise<unknown>
  /** 场地课表列表。 */
  roomList: () => Promise<unknown>
}

/** 预热时写入缓存用的键：与路由里 cacheKeyFrom(scope, 空参数) 保持一致。 */
function preloadKey(scope: string): string {
  return cacheKeyFrom(scope, new URLSearchParams())
}

/**
 * 安排一次课表预加载。
 *
 * 串行执行，不并发：教务接口对并发敏感，预热是后台任务，
 * 慢一点无所谓，抢资源反而拖慢用户正在做的事。
 *
 * @returns 取消函数，插件卸载时调用
 */
export function scheduleTimetablePreload(
  ctx: Context,
  cache: TimetableCache,
  sources: PreloadSources,
): () => void {
  let cancelled = false

  const run = async (): Promise<void> => {
    const tasks: { label: string; scope: string; load: () => Promise<unknown> }[] = [
      { label: '教师课表名册', scope: 'teacher', load: sources.teacherRoster },
      { label: '班级课表列表', scope: 'class', load: sources.classList },
      { label: '场地课表列表', scope: 'room', load: sources.roomList },
    ]
    for (const task of tasks) {
      if (cancelled) return
      try {
        const payload = await task.load()
        if (cancelled) return
        // 与路由写入的键一致，这样用户第一次进入就能命中
        cache.set(preloadKey(task.scope), payload)
        ctx.logger.debug(`课表预热完成：${task.label}`)
      } catch (error) {
        /*
         * 预热失败只记 debug：
         * 用户没有主动请求过这些数据，不该看到任何错误；
         * 未登录教务时这里必然失败，属于正常情况，不值得 warn。
         */
        ctx.logger.debug(`课表预热跳过（${task.label}）：%s`, error)
      }
    }
  }

  const timer = setTimeout(() => {
    if (cancelled) return
    void run()
  }, PRELOAD_DELAY_MS)

  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}
