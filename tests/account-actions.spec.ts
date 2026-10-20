// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { findMenuItem, invokeAccountAction } from '../src/client/account-actions.ts'

/** 造一个「未登录 + 宿主菜单」的 DOM；菜单只有点开触发按钮才渲染（与宿主一致）。 */
function setup(items: readonly { text: string; id?: string }[]) {
  document.body.innerHTML = '<div id="seat"><button aria-haspopup="menu" data-signed-out="true" aria-expanded="false" style="display:none">更多</button></div>'
  const trigger = document.querySelector<HTMLButtonElement>('[data-signed-out="true"]')!
  const clicked: string[] = []
  trigger.addEventListener('click', () => {
    const open = trigger.getAttribute('aria-expanded') === 'true'
    trigger.setAttribute('aria-expanded', String(!open))
    document.getElementById('host-menu')?.remove()
    if (!open) {
      const menu = document.createElement('div')
      menu.id = 'host-menu'
      menu.setAttribute('role', 'menu')
      for (const item of items) {
        const button = document.createElement('button')
        button.setAttribute('role', 'menuitem')
        button.textContent = item.text
        button.addEventListener('click', () => { clicked.push(item.id ?? item.text) })
        menu.append(button)
      }
      document.body.append(menu)
    }
  })
  return { trigger, clicked }
}

test('宿主菜单未打开时不存在任何菜单项（这是必须转发点击的原因）', () => {
  setup([{ text: '设置', id: 'settings' }])
  expect(findMenuItem('settings')).toBeUndefined()
})

test('设置项带快捷键后缀时仍能命中', async () => {
  // 宿主会给带快捷键的项额外渲染一段快捷键文本，textContent 变成 "设置Ctrl+,"
  const { trigger, clicked } = setup([
    { text: '设置Ctrl+,', id: 'settings' },
    { text: '意见反馈', id: 'contact' },
    { text: '登录', id: 'signin' },
  ])
  trigger.click()
  expect(findMenuItem('settings')?.textContent).toBe('设置Ctrl+,')
  trigger.click()
  const ok = await invokeAccountAction('settings')
  expect(ok).toBe(true)
  expect(clicked).toEqual(['settings'])
})

test('不带快捷键时三个动作都能命中', async () => {
  const { clicked } = setup([
    { text: '设置', id: 'settings' },
    { text: '意见反馈', id: 'contact' },
    { text: '登录', id: 'signin' },
  ])
  expect(await invokeAccountAction('settings')).toBe(true)
  expect(await invokeAccountAction('contact')).toBe(true)
  expect(await invokeAccountAction('signin')).toBe(true)
  expect(clicked).toEqual(['settings', 'contact', 'signin'])
})

test('英文界面同样可用', async () => {
  const { clicked } = setup([
    { text: 'Settings Ctrl+,', id: 'settings' },
    { text: 'Feedback', id: 'contact' },
    { text: 'Sign in', id: 'signin' },
  ])
  expect(await invokeAccountAction('settings')).toBe(true)
  expect(clicked).toEqual(['settings'])
})

test('未登录触发按钮不存在时安全失败', async () => {
  document.body.innerHTML = ''
  expect(await invokeAccountAction('settings')).toBe(false)
})
