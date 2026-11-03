// @vitest-environment jsdom
/**
 * 渲染 DatePicker 并 spy console.error，看初始化是否抛错。
 *
 * 走 vite 转换（和真实构建同源的 rolldown 但源码路径），
 * 如果这里 console.error 出现，说明初始化确实失败。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { DatePicker } from '../src/client/DatePicker.tsx'

test('DatePicker 初始化不抛错（spy console.error）', async () => {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => {
    root.render(createElement(DatePicker, {
      value: '', mode: 'date', label: '测试日期', onChange: () => {},
    }))
  })

  // 等 useEffect 跑完
  await new Promise(r => setTimeout(r, 50))

  // 如果 resolveFlatpickr 抛错，console.error 会被调用
  const initError = errorSpy.mock.calls.find(call =>
    String(call[0]).includes('[DatePicker]'))
  expect(initError, `初始化抛错: ${initError?.map(String).join(' ')}`).toBeUndefined()

  // 点击看面板
  const input = container.querySelector('.dcu-date-input') as HTMLInputElement
  act(() => {
    input.focus()
    input.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await new Promise(r => setTimeout(r, 50))
  const calendar = document.querySelector('.flatpickr-calendar')
  expect(calendar, '点击后应弹出日历面板').not.toBeNull()

  errorSpy.mockRestore()
  act(() => root.unmount())
  container.remove()
})
