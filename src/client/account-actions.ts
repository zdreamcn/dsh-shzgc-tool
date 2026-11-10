/**
 * 未登录时底部账号区的一排按钮：【登录】【设置】【意见反馈】。
 *
 * 本文件只负责界面与点击转发，不重写任何业务动作。
 * 「登录」要发起 OAuth、「意见反馈」要拼设备信息后开表单，这些都在宿主账号插件
 * `@deepseek-ai/dsh-client-ui-settings-account` 的闭包里，第三方没有公开入口。
 * 宿主自己的 Menu 在关闭时不渲染菜单项（`if (!open || !portal) return`），
 * 所以这里画自己的按钮，点击时把动作转发给宿主菜单项执行。
 */

/** 未登录时宿主账号按钮的选择器；data-signed-out 只在未登录出现。 */
export const ACCOUNT_TRIGGER_SELECTOR = '[aria-haspopup="menu"][data-signed-out="true"]'

export type AccountActionId = 'signin' | 'settings' | 'contact' | 'signout'

/** 中文与英文界面下宿主菜单项的标签，命中任意一个即视为该动作。 */
const ACTION_LABELS: Record<AccountActionId, readonly string[]> = {
  signin: ['登录', 'Sign in'],
  settings: ['设置', 'Settings'],
  contact: ['意见反馈', 'Feedback'],
  /*
   * 「退出登录」。只在宿主已经登录时存在（未登录时菜单里是「登录 / 设置 / 意见反馈」）。
   * 文案按宿主中英文两套，前缀匹配即可 —— 它后面不带快捷键。
   */
  signout: ['退出登录', 'Sign out', 'Log out'],
}

function nextFrame(): Promise<void> {
  return new Promise(resolve => { window.requestAnimationFrame(() => { resolve() }) })
}

function menuItems(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]')]
}

/**
 * 按文案匹配宿主菜单项。
 *
 * 注意不能用精确相等：宿主会给带快捷键的菜单项额外渲染一段快捷键文本
 * （「设置」项在没有快捷键时是「设置」，有快捷键时变成「设置Ctrl+,」之类），
 * 精确比较会漏掉它，导致点击设置毫无反应。因此用前缀匹配。
 */
export function findMenuItem(id: AccountActionId): HTMLButtonElement | undefined {
  const labels = ACTION_LABELS[id]
  return menuItems().find(item => {
    const text = (item.textContent ?? '').trim()
    return labels.some(label => text === label || text.startsWith(label))
  })
}

/** 宿主是否处于「未登录」状态（存在 data-signed-out 的触发按钮）。 */
export function isSignedOut(): boolean {
  return document.querySelector(ACCOUNT_TRIGGER_SELECTOR) !== null
}

/**
 * 已登录时宿主菜单触发按钮的选择器。
 *
 * 与「未登录」相反：那时按钮带 `data-signed-out="true"` 且显示「登录」；
 * 登录之后同一个位置的按钮变成头像菜单，**没有** data-signed-out 属性。
 * 所以用 `:not([data-signed-out="true"])` 来认它。
 */
export const ACCOUNT_MENU_SELECTOR = '[aria-haspopup="menu"]:not([data-signed-out="true"])'

/**
 * 把动作转发给宿主：菜单已开就直接点，否则先点触发按钮渲染菜单，再点到目标项。
 *
 * @param id 目标动作。
 * @param selector 用哪个触发按钮；「退出登录」只在已登录菜单里，要传 `ACCOUNT_MENU_SELECTOR`。
 * @returns 是否成功触达宿主菜单项。
 */
export async function invokeAccountAction(
  id: AccountActionId,
  selector: string = ACCOUNT_TRIGGER_SELECTOR,
): Promise<boolean> {
  const direct = findMenuItem(id)
  if (direct !== undefined) {
    direct.click()
    return true
  }
  const trigger = document.querySelector<HTMLButtonElement>(selector)
  if (trigger === null) return false
  trigger.click()
  await nextFrame()
  const target = findMenuItem(id)
  if (target === undefined) {
    if (trigger.getAttribute('aria-expanded') === 'true') trigger.click()
    return false
  }
  target.click()
  return true
}

/**
 * 持续观察是否处于未登录状态。
 * @param onChange - 登录状态变化时通知，用于切换底部的两种布局。
 * @returns 清理函数。
 */
export function observeSignedOut(onChange: (signedOut: boolean) => void): () => void {
  let last: boolean | undefined
  const read = (): void => {
    const next = isSignedOut()
    if (next === last) return
    last = next
    onChange(next)
  }
  read()
  const observer = new MutationObserver(read)
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-signed-out', 'hidden', 'aria-expanded'],
  })
  return () => { observer.disconnect() }
}
