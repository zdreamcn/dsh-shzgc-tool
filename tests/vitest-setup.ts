// vitest-setup.ts

// React 18/19 在 act() 之外更新状态时会打印「environment not configured to support act」。
// jsdom 下没有真实浏览器，需要显式声明这是 act 环境，否则每个 spec 都刷一片告警。
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

if (typeof window !== 'undefined') {
  const store = new Map<string, string>()
  const mockStorage: Storage = {
    length: 0,
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => store.delete(key),
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
  }
  Object.defineProperty(window, 'localStorage', {
    value: mockStorage,
    writable: true,
  })
}
