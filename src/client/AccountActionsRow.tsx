import { useEffect, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { invokeAccountAction, observeSignedOut, type AccountActionId } from './account-actions.ts'
import { IconLinkOutlineMedium, IconSettingsOutlineMedium, IconUserOutlineMedium } from './host-icons.ts'
import { NS } from './locales.ts'

/** 按钮顺序固定为：登录、设置、意见反馈。 */
const ACTIONS: readonly { id: AccountActionId; label: keyof typeof import('./locales.ts').zh; Icon: typeof IconUserOutlineMedium }[] = [
  { id: 'signin', label: 'account.action.signin', Icon: IconUserOutlineMedium },
  { id: 'settings', label: 'account.action.settings', Icon: IconSettingsOutlineMedium },
  { id: 'contact', label: 'account.action.contact', Icon: IconLinkOutlineMedium },
]

/**
 * 未登录时把「更多」菜单拆成一排直出按钮。
 *
 * 只在宿主处于未登录状态（没有头像）时渲染；登录后返回 null，
 * 底部恢复宿主的头像菜单。点击动作转发给宿主菜单项，业务逻辑仍由宿主执行。
 */
export function AccountActionsRow({ t }: { t: TranslateNS<typeof NS> }) {
  const [signedOut, setSignedOut] = useState(false)
  useEffect(() => observeSignedOut(setSignedOut), [])
  if (!signedOut) return null
  return <div className="dcu-account-actions" role="group" aria-label={t('account.actionsLabel')}>
    {ACTIONS.map(({ id, label, Icon }) => <button key={id} type="button" className="dcu-account-action" onClick={() => { void invokeAccountAction(id) }}>
      <Icon size={16} />
      <span>{t(label)}</span>
    </button>)}
  </div>
}
