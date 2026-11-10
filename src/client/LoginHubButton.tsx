/**
 * 侧栏底部的**统一登录按钮**：一行三盏灯 + 「登录」。
 *
 * ## 为什么是三盏灯，不是一个数字角标
 *
 * 以前只在右侧挂一个数字角标（「2 个系统尚未登录」）。但数字只回答了「几个」，
 * 回答不了「哪几个」—— 用户还得点开弹窗才知道是易班掉了还是教务掉了。
 *
 * 现在改成三个固定位置的灯，一个系统一个，位置和弹窗里的选项卡顺序一致：
 *
 *     ● ● ●  登录
 *     ↑ ↑ ↑
 *     深 易 教
 *
 *   绿 = 已登录   黄 = 过期（登录过、现在失效）   红 = 未登录
 *
 * 固定位置比数字好读：眼睛扫一眼就知道哪个是红的，不用心算。
 * 灯旁边仍保留 tooltip，逐盏说明是哪个系统、什么状态。
 *
 * ## 为什么收进窄轨时变竖排
 *
 * 窄轨只有 56px，横排放不下三盏灯加图标。竖排三盏灯刚好占一列，
 * 和窄轨里其他圆形按钮的高度也接近。
 */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { IconUserOutlineMedium } from './host-icons.ts'
import { loginLights, openLoginHub, signedOutServices, useLoginHub, type LoginLight, type LoginServiceId } from './login-hub.ts'

/** 灯颜色对应的文案键（tooltip 用）。 */
const LIGHT_KEYS: Record<LoginLight, 'loginHub.light.in' | 'loginHub.light.expired' | 'loginHub.light.out'> = {
  in: 'loginHub.light.in',
  expired: 'loginHub.light.expired',
  out: 'loginHub.light.out',
}

/** 系统名对应的文案键，和选项卡标题同一套。 */
const NAME_KEYS: Record<
  LoginServiceId,
  'loginHub.tab.deepseek' | 'loginHub.tab.yiban' | 'loginHub.tab.jw' | 'loginHub.tab.xiaoshigong'
> = {
  deepseek: 'loginHub.tab.deepseek',
  yiban: 'loginHub.tab.yiban',
  jw: 'loginHub.tab.jw',
  xiaoshigong: 'loginHub.tab.xiaoshigong',
}

export function LoginHubButton({ t, compact }: { t: TranslateNS<typeof NS>; compact: boolean }) {
  const hub = useLoginHub()
  const lights = loginLights(hub)
  const count = signedOutServices(hub).length
  const label = t('loginHub.sidebarLabel')
  /**
   * 无障碍名称要把三盏灯都念出来：读屏用户看不到颜色，
   * 只说「登录」等于把状态藏起来。格式：「登录，DeepSeek 已登录，学校易班 未登录，…」。
   */
  const summary = lights
    .map(({ id, light }) => `${t(NAME_KEYS[id])} ${t(LIGHT_KEYS[light])}`)
    .join('，')
  const ariaLabel = `${label}，${summary}`

  if (compact) {
    return <button
      type="button"
      className="dcu-compact-login"
      aria-label={ariaLabel}
      title={ariaLabel}
      data-dcu-login-button="compact"
      data-count={count}
      onClick={() => { openLoginHub() }}
    >
      <span className="dcu-compact-login-stack" aria-hidden="true">
        {lights.map(({ id, light }) => <span key={id} className="dcu-login-light" data-light={light} data-service={id} />)}
      </span>
    </button>
  }

  return <button
    type="button"
    className="dcu-login-hub-entry"
    aria-label={ariaLabel}
    title={ariaLabel}
    data-dcu-login-button="wide"
    data-count={count}
    onClick={() => { openLoginHub() }}
  >
    <IconUserOutlineMedium size={16} />
    <span>{label}</span>
    {/* 三盏灯放右侧，位置与「原来的角标」一致，视觉重量差不多。 */}
    <span className="dcu-login-lights" aria-hidden="true">
      {lights.map(({ id, light }) => <span key={id} className="dcu-login-light" data-light={light} data-service={id} />)}
    </span>
  </button>
}
