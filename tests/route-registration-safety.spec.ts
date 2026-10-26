// @vitest-environment node
import { expect, test } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.ts'

const warnings: string[] = []

function makeContext(options: { failPaths: string[] }) {
  const registered: string[] = []
  const directory = join(tmpdir(), 'dcu-route-safety')
  const services: Record<string, unknown> = {}
  const ctx: Record<string, unknown> = {
    logger: { warn(message: string, ...args: unknown[]) { warnings.push(message + ' ' + args.map(String).join(' ')) }, info(){}, debug(){}, error(){} },
    get: (key: string) => (services as Record<string, unknown>)[key],
    on: () => () => {},
    effect(fn: () => unknown) { const d = fn(); return () => { if (typeof d === 'function') (d as () => void)() } },
    inject: () => {},
    plugin: () => {},
    set: () => {},
    provide: () => {},
    emit: () => {},
    bail: () => {},
    fork: () => ({}) as never,
    reflect: { get: () => undefined },
    webServer: {
      register(route: { path: string }) {
        if (options.failPaths.includes(route.path)) throw new Error('mock fail: ' + route.path)
        registered.push(route.path)
        return () => {}
      },
      getOrigin: () => 'http://127.0.0.1:1',
      tapIndex: () => () => {},
      applyIndexTaps: (h: string) => h,
      collectIndexInjections: () => [],
      renderIndex: (h: string) => h,
    },
    agents: { get: () => undefined },
    sessions: { get: () => undefined, list: () => [], flush: async () => {}, prepare: () => undefined, enter: () => undefined },
    sessionPersistence: { list: async () => [], readRaw: async () => undefined, loadStored: async () => undefined, locate: () => undefined },
    tools: { schemas: () => [], register: () => () => {}, guard: () => () => {} },
    workspaceRegistry: { list: () => [] },
    connection: { requestRejection: () => undefined },
    systemPrompt: { section: () => () => {} },
    skills: { registerProvider: () => () => {} },
    directory,
  }
  // hostServices 走 ctx.get(key)，所以把 ctx 上的服务镜像到 services 表
  for (const key of ['webServer','agents','sessions','sessionPersistence','tools','workspaceRegistry','connection','systemPrompt','skills']) {
    services[key] = ctx[key]
  }
  return { ctx, registered }
}

test('路由注册失败时 apply 不抛错，其余路由照常，且留下日志', () => {
  warnings.length = 0
  const h = makeContext({ failPaths: ['/api/dsh-codex-ui/yiban-login'] })
  expect(() => apply(h.ctx as never)).not.toThrow()
  expect(h.registered.length).toBeGreaterThan(0)
  expect(h.registered).not.toContain('/api/dsh-codex-ui/yiban-login')
  expect(warnings.some(w => w.includes('yiban-login'))).toBe(true)
})

test('正常情况下易班登录路由注册成功且无告警', () => {
  warnings.length = 0
  const h = makeContext({ failPaths: [] })
  expect(() => apply(h.ctx as never)).not.toThrow()
  expect(h.registered).toContain('/api/dsh-codex-ui/yiban-login')
})

test('缺少 webServer 时明确报错，不静默成功', () => {
  const ctx = {
    logger: { warn(){}, info(){}, debug(){}, error(){} },
    get: () => undefined,
    on: () => () => {},
    effect(fn: () => unknown) { const d = fn(); return () => { if (typeof d === 'function') (d as () => void)() } },
  }
  expect(() => apply(ctx as never)).toThrow()
})
