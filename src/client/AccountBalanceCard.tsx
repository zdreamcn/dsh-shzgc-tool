import { useEffect, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { BALANCE_REFRESH_MS, fetchBalance, formatBalance, balanceTone, type AccountRemote, type BalanceState } from './account-balance.ts'
import { NS } from './locales.ts'

/**
 * 侧栏底部、头像上方的余额卡片。
 *
 * 只在宿主提供 accountController 时轮询；未登录/接口失败显示占位，
 * 不抛错、不占位撑高侧栏。金额颜色由 balanceTone 决定。
 */
export function AccountBalanceCard({ account, t }: { account?: AccountRemote; t: TranslateNS<typeof NS> }) {
  const [state, setState] = useState<BalanceState>({ kind: 'loading' })

  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    const tick = async (): Promise<void> => {
      const next = await fetchBalance(account)
      if (disposed) return
      // 宿主没有该服务：停止轮询，避免每 30 秒空转一次。
      if (next === undefined) {
        setState({ kind: 'unavailable' })
        return
      }
      setState(next)
      timer = window.setTimeout(() => { void tick() }, BALANCE_REFRESH_MS)
    }
    void tick()
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [account])

  const tone = state.kind === 'ready' ? balanceTone(state.amount) : undefined
  return <div className="dcu-balance" data-tone={tone} role="status" aria-live="polite">
    <span className="dcu-balance-label">{t('balance.label')}</span>
    {state.kind === 'ready'
      ? <span className="dcu-balance-amount" data-tone={tone}>{t('balance.amount').replace('{amount}', formatBalance(state.amount))}</span>
      : <span className="dcu-balance-amount dcu-balance-pending">{state.kind === 'loading' ? t('balance.loading') : t('balance.unavailable')}</span>}
  </div>
}
