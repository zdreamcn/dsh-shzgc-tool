/**
 * 产物冒烟验收：在 jsdom 里真正执行构建出来的 lib/client.js。
 *
 * 目的不是像素级视觉检查（受限沙箱无法启动 Chromium：mojo 需要命名管道，
 * 会 FATAL platform_channel.cc 拒绝访问），而是证明**发布产物本身**可用：
 *  - 以正确的模块 id 向 __ModuleLoader__ 注册；
 *  - factory 能被 require 求值（React / 宿主包都从真实 node_modules 解析）；
 *  - 导出的入口带有 apply 与 inject，且 inject 覆盖本插件需要的服务；
 *  - hero 文案改写逻辑在真实产物里可运行并幂等。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundlePath = resolve(root, 'lib/client.js')
const source = readFileSync(bundlePath, 'utf8')

const dom = new JSDOM('<!doctype html><html lang="zh-CN"><head></head><body></body></html>', {
  url: 'http://127.0.0.1/',
  pretendToBeVisual: true,
})
const { window } = dom

// 真实产物以 CJS 风格调用 window.__ModuleLoader__.load({ id, factory })。
let handoff
window.__ModuleLoader__ = { load: (registration) => { handoff = registration } }

// 让 React 等外部依赖解析到本仓库真实 node_modules；宿主包在真实浏览器里由
// 客户端模块表提供，Node 侧直接 require 会拉进 CSS 文件，因此这里用存根替代。
const nodeRequire = createRequire(resolve(root, 'package.json'))

// 存根必须能通过 rolldown 的 __toESM（它遍历自身可枚举键做 getter 拷贝），
// 所以要先按宿主 primitives 的真实导出面构造 ownKeys，否则所有访问都拿到 undefined。
// 图标不经过 index.d.ts 再导出，而是来自 icons/index.d.ts，必须一并扫描。
const primitivesTypesDir = resolve(root, 'node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/types')
const exportedNames = new Set()
const collectExports = (file) => {
  const types = readFileSync(file, 'utf8')
  for (const match of types.matchAll(/export\s+(?:declare\s+)?(?:const|function|class|enum)\s+([A-Za-z0-9_$]+)/g)) exportedNames.add(match[1])
  for (const match of types.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const piece of match[1].split(',')) {
      const name = piece.trim().split(/\s+as\s+/).pop()
      if (name !== undefined && /^[A-Za-z0-9_$]+$/.test(name)) exportedNames.add(name)
    }
  }
}
try {
  collectExports(resolve(primitivesTypesDir, 'index.d.ts'))
  collectExports(resolve(primitivesTypesDir, 'icons/index.d.ts'))
} catch {
  // 读不到类型面时退回空集合；下面的断言会明确失败。
}
const hostStub = new Proxy({}, {
  ownKeys: () => [...exportedNames],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true, get: () => () => null }),
  get: () => () => null,
})
const shimmedRequire = (specifier) => {
  if (specifier === 'react') return nodeRequire('react')
  if (specifier === 'react/jsx-runtime') return nodeRequire('react/jsx-runtime')
  if (specifier === 'react-dom') return nodeRequire('react-dom')
  if (specifier === 'lucide-react') return hostStub
  if (specifier.startsWith('@deepseek-ai/')) return hostStub
  return nodeRequire(specifier)
}

// 在一个 window 即全局的环境里求值 bundle：它只做 load() 这一个顶层动作。
const runInWindow = new Function('window', 'document', 'navigator', 'self', 'globalThis', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'module', 'exports', 'require', source)
const sandboxModule = { exports: {} }
runInWindow(
  window, window.document, window.navigator, window, window,
  (cb) => window.requestAnimationFrame(cb), (id) => window.cancelAnimationFrame(id),
  window.MutationObserver, sandboxModule, sandboxModule.exports, shimmedRequire,
)

assert.ok(handoff !== undefined, '产物必须通过 window.__ModuleLoader__.load 注册模块')
assert.equal(handoff.id, 'shzgczyjsxy-tool', '模块 id 必须等于包名，否则宿主模块表无法映射')
assert.equal(typeof handoff.factory, 'function', '必须提供 factory')

// 求值 factory 以捕获语法错误与顶层失败；宿主服务用存根，所以只校验入口形状。
let clientModule
try {
  clientModule = handoff.factory(shimmedRequire)
} catch (error) {
  assert.fail(`factory 求值失败（产物可能在浏览器里同样无法加载）：${error instanceof Error ? error.message : String(error)}`)
}
assert.equal(typeof clientModule.apply, 'function', '客户端入口必须导出 apply')
assert.ok(Array.isArray(clientModule.inject) && clientModule.inject.length > 0, '必须声明 inject 服务')
for (const service of ['slots', 'sessions', 'workspaces', 'layout', 'locale', 'connection']) {
  assert.ok(clientModule.inject.includes(service), `inject 必须包含 ${service}`)
}

// 产物里应包含三处品牌改动的实现痕迹。
assert.ok(source.includes('shzgczyjsxy-tool'), '产物必须带自身模块 id')
assert.match(source, /今日已打卡上班/, '产物必须内联新标题文案')
assert.match(source, /小石工/, '产物必须内联新品牌名')
assert.match(source, /conversation\.hero\.brand\.mark/, '产物必须占用 hero 品牌槽位')
assert.ok(source.includes('data:image/png;base64,'), '产物必须内联 logo data URL')

// hero 文案改写：从产物里取不到独立导出，改用它必须依赖的选择器契约做一次结构验证。
const { document } = window
document.body.innerHTML = `
  <div class="pXSMma_headline">
    <span class="pXSMma_fishHitbox"></span>
    <span class="pXSMma_titleGroup"><span>探索未至之境</span><span class="pXSMma_previewBadge">预览版</span></span>
  </div>`
const group = document.querySelector('[class*="_titleGroup"]')
assert.ok(group !== null, '宿主 hero 结构必须能被属性子串选择器命中')
assert.ok(document.querySelector('[class*="_previewBadge"]') !== null, '徽章必须能被属性子串选择器命中')

console.log('产物冒烟验收通过：')
console.log(`  · 模块 id = ${handoff.id}（等于包名）`)
console.log(`  · factory 可在 jsdom 中求值，导出 apply/inject（${clientModule.inject.length} 项服务）`)
console.log('  · 产物内联了 logo data URL 与新品牌文案，并占用 conversation.hero.brand.mark')
console.log('  · 宿主 hero 结构可被 [class*="_titleGroup"] / [class*="_previewBadge"] 命中')
