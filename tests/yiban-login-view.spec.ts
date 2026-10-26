// @vitest-environment jsdom
/**
 * 请假审批登录界面。
 *
 * 关键点：验证码必须真的显示出来并放大 —— 学校原图只有 75×30，
 * 不放大用户根本认不出。同时「换一张」要在同一会话内重新取图。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, beforeEach } from 'vitest'
import { YibanLoginDialog } from '../src/client/YibanLoginDialog.tsx'
import { LeaveApprovalView } from '../src/client/LeaveApprovalView.tsx'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

/** 1×1 的透明 PNG，够用作图片 src 断言。 */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

type Call = { action: string; sessionId?: string; username?: string; password?: string; captcha?: string; remember?: boolean }

/** 记录调用顺序，便于断言「换一张复用了同一会话」。 */
let calls: Call[] = []

function installFetch(options: {
  loginOk?: boolean
  loginError?: string
  status?: { loggedIn: boolean; username: string; hasSavedPassword: boolean }
} = {}): () => void {
  const original = globalThis.fetch
  calls = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('yiban-login')) {
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET') {
        const s = options.status ?? { loggedIn: false, username: '张老师', hasSavedPassword: true }
        return new Response(JSON.stringify({ ok: true, ...s, loggedInAt: '' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as Call
      calls.push(body)
      if (body.action === 'captcha') {
        return new Response(JSON.stringify({ ok: true, sessionId: 'S1', image: PIXEL }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (body.action === 'refresh') {
        return new Response(JSON.stringify({ ok: true, sessionId: body.sessionId, image: PIXEL }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (body.action === 'login') {
        return new Response(JSON.stringify(options.loginOk === true
          ? { ok: true, username: body.username }
          : { ok: false, error: options.loginError ?? '您输入的验证码错误！' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return () => { globalThis.fetch = original }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve() })
}

function render(element: React.ReactElement): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(element) })
  return { container, unmount: () => { act(() => root.unmount()); container.remove() } }
}

/** 给受控输入框赋值并触发 React 的 onChange。 */
function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => { window.localStorage.clear() })

test('登录弹窗：打开时自动取验证码并显示为图片', async () => {
  const restore = installFetch()
  const view = render(createElement(YibanLoginDialog, {
    t, initialUsername: '', hasSavedPassword: false, onClose: () => {}, onSuccess: () => {},
  }))
  try {
    await settle()
    // 必须自动请求了一张验证码
    expect(calls.some(call => call.action === 'captcha')).toBe(true)
    const img = view.container.querySelector('[data-dcu-yiban-captcha]') as HTMLImageElement
    expect(img, '必须把验证码渲染成图片').not.toBeNull()
    expect(img.src).toBe(PIXEL)
  } finally {
    view.unmount()
    restore()
  }
})

test('登录弹窗：「换一张」复用同一会话，不新建', async () => {
  const restore = installFetch()
  const view = render(createElement(YibanLoginDialog, {
    t, initialUsername: '', hasSavedPassword: false, onClose: () => {}, onSuccess: () => {},
  }))
  try {
    await settle()
    const refresh = view.container.querySelector('[data-dcu-yiban-refresh]') as HTMLButtonElement
    expect(refresh, '必须有「换一张」按钮').not.toBeNull()
    await act(async () => { refresh.click() })
    await settle()

    const refreshCall = calls.find(call => call.action === 'refresh')
    expect(refreshCall, '点「换一张」应走 refresh 而不是重新 captcha').toBeDefined()
    // 换图必须带原会话，否则验证码与 session 不匹配
    expect(refreshCall!.sessionId).toBe('S1')
    expect(calls.filter(call => call.action === 'captcha')).toHaveLength(1)
  } finally {
    view.unmount()
    restore()
  }
})

test('登录弹窗：必填校验，缺项不发请求', async () => {
  const restore = installFetch()
  const view = render(createElement(YibanLoginDialog, {
    t, initialUsername: '', hasSavedPassword: false, onClose: () => {}, onSuccess: () => {},
  }))
  try {
    await settle()
    const submit = view.container.querySelector('[data-dcu-yiban-submit]') as HTMLButtonElement
    await act(async () => { submit.click() })
    await settle()
    // 没填任何东西，不应发出 login 请求
    expect(calls.some(call => call.action === 'login')).toBe(false)
    expect(view.container.querySelector('[data-dcu-yiban-msg]')?.textContent).toContain('用户名')
  } finally {
    view.unmount()
    restore()
  }
})

test('登录弹窗：提交后把账号密码验证码与「记住」一并送出', async () => {
  const restore = installFetch({ loginOk: true })
  const successes: string[] = []
  const view = render(createElement(YibanLoginDialog, {
    t, initialUsername: '张老师', hasSavedPassword: true, onClose: () => {},
    onSuccess: name => { successes.push(name) },
  }))
  try {
    await settle()
    await act(async () => { typeInto(view.container.querySelector('[data-dcu-yiban-password]') as HTMLInputElement, 'pw123456') })
    await act(async () => { typeInto(view.container.querySelector('[data-dcu-yiban-captcha-input]') as HTMLInputElement, 'ab12') })
    const submit = view.container.querySelector('[data-dcu-yiban-submit]') as HTMLButtonElement
    await act(async () => { submit.click() })
    await settle()

    const loginCall = calls.find(call => call.action === 'login')
    expect(loginCall).toBeDefined()
    expect(loginCall!.username).toBe('张老师')
    expect(loginCall!.password).toBe('pw123456')
    expect(loginCall!.captcha).toBe('ab12')
    expect(loginCall!.remember).toBe(true)
    expect(successes).toEqual(['张老师'])
  } finally {
    view.unmount()
    restore()
  }
})

test('登录弹窗：失败时显示服务端原因，并自动换一张验证码', async () => {
  const restore = installFetch({ loginOk: false, loginError: '您输入的验证码错误！' })
  const view = render(createElement(YibanLoginDialog, {
    t, initialUsername: '张老师', hasSavedPassword: false, onClose: () => {}, onSuccess: () => {},
  }))
  try {
    await settle()
    await act(async () => { typeInto(view.container.querySelector('[data-dcu-yiban-password]') as HTMLInputElement, 'pw') })
    await act(async () => { typeInto(view.container.querySelector('[data-dcu-yiban-captcha-input]') as HTMLInputElement, 'zzzz') })
    await act(async () => { (view.container.querySelector('[data-dcu-yiban-submit]') as HTMLButtonElement).click() })
    await settle()

    // 错误信息原样展示，不能吞掉服务端的说明
    expect(view.container.querySelector('[data-dcu-yiban-msg]')?.textContent).toContain('验证码错误')
    // 失败后验证码已失效，应自动换一张
    expect(calls.some(call => call.action === 'refresh')).toBe(true)
  } finally {
    view.unmount()
    restore()
  }
})

test('请假审批：未登录进入时自动弹出登录框', async () => {
  const restore = installFetch({ status: { loggedIn: false, username: '张老师', hasSavedPassword: true } })
  const view = render(createElement(LeaveApprovalView, { t }))
  try {
    await settle()
    // 需求：点开请假审批时若未登录，直接弹模态框，而不是先给一个空壳
    const dialog = view.container.querySelector('[data-dcu-yiban-login]')
    expect(dialog, '未登录时必须自动弹出登录模态框').not.toBeNull()
    // 弹窗里应有验证码输入
    expect(view.container.querySelector('[data-dcu-yiban-captcha]')).not.toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('请假审批：已登录进入时不弹登录框', async () => {
  const restore = installFetch({ status: { loggedIn: true, username: '张老师', hasSavedPassword: true } })
  const view = render(createElement(LeaveApprovalView, { t }))
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-yiban-login]'), '已登录不应弹登录框').toBeNull()
    expect(view.container.querySelector('[data-dcu-yiban-logout]')).not.toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('请假审批：手动关闭弹窗后不再自动重弹', async () => {
  const restore = installFetch({ status: { loggedIn: false, username: '', hasSavedPassword: false } })
  const view = render(createElement(LeaveApprovalView, { t }))
  try {
    await settle()
    const dialog = view.container.querySelector('[data-dcu-yiban-login]')
    expect(dialog).not.toBeNull()
    // 关掉弹窗
    const close = dialog!.querySelector('.dcu-exp-close') as HTMLButtonElement
    await act(async () => { close.click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-yiban-login]'), '关闭后不应立刻再弹').toBeNull()

    // 点刷新也不该重新弹（用户已经明确关过）
    const refresh = [...view.container.querySelectorAll('button')]
      .find(node => node.textContent?.includes('刷新')) as HTMLButtonElement
    await act(async () => { refresh.click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-yiban-login]'), '刷新也不应重弹').toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('请假审批：页面说明账号管理在设置里', async () => {
  const restore = installFetch({ status: { loggedIn: true, username: '张老师', hasSavedPassword: true } })
  const view = render(createElement(LeaveApprovalView, { t }))
  try {
    await settle()
    const where = view.container.querySelector('[data-dcu-yiban-where]')
    expect(where, '必须说明账号管理位置').not.toBeNull()
    expect(where!.textContent).toContain('设置')
  } finally {
    view.unmount()
    restore()
  }
})

test('登录页：未登录显示登录入口，已登录显示账号与退出', async () => {
  let restore = installFetch({ status: { loggedIn: false, username: '张老师', hasSavedPassword: true } })
  let view = render(createElement(LeaveApprovalView, { t }))
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-yiban-open]'), '未登录必须有登录按钮').not.toBeNull()
    expect(view.container.querySelector('[data-dcu-yiban-logout]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }

  restore = installFetch({ status: { loggedIn: true, username: '张老师', hasSavedPassword: true } })
  view = render(createElement(LeaveApprovalView, { t }))
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-yiban-logout]'), '已登录必须有退出按钮').not.toBeNull()
    expect(view.container.querySelector('[data-dcu-yiban-account]')?.textContent).toContain('张老师')
    // 已登录时不应再显示登录按钮
    expect(view.container.querySelector('[data-dcu-yiban-open]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

/*
 * 这条原来断言「业务未实现，必须说明待对接」。
 * 现在请假列表已经接上（只读），那句话自然不该再出现 ——
 * 改成反向断言：不能再留「待对接」的占位说明，而且必须真的渲染出列表区。
 */
test('登录页：业务已接上，不得再留「待对接」占位说明', async () => {
  const restore = installFetch({ status: { loggedIn: true, username: '张老师', hasSavedPassword: true } })
  const view = render(createElement(LeaveApprovalView, { t }))
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-yiban-pending]'), '占位说明应已移除').toBeNull()
    expect(view.container.textContent ?? '').not.toContain('待对接')
    // 已登录就要有请假列表区
    expect(view.container.querySelector('[data-dcu-leave]')).not.toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})
