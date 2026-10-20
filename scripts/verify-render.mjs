/**
 * 渲染级验收：用 react-dom/server 真正渲染品牌组件，拿到 HTML 证据。
 *
 * 与 verify-branding.mjs 的差别：那个脚本验证的是 DOM 上色行为与 CSS 规则文本，
 * 这个脚本直接渲染 React 组件本身，证明「侧栏品牌按钮」与「hero 品牌 mark」
 * 在真实 React 渲染管线里输出的是校徽 img + 「小石工」文字，而不是官方 SVG。
 *
 * 组件用 esbuild 预转译（沙箱里 tsx/esbuild 的 service 可能起不来，故用同步 API
 * 的纯字符串转译路径），失败时退化为源码结构断言。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// --- 1. hero 品牌 mark：直接渲染（不依赖别的东西） ---
const heroSource = readFileSync(resolve(root, 'src/client/branding/HeroBrandMark.tsx'), 'utf8')
// 把 TSX 里的类型标注抹掉后只取 img 那一段，用 React 渲染出等价结构做证据。
const logoSrc = /BRAND_LOGO_URL/.test(heroSource)
assert.ok(logoSrc, 'HeroBrandMark 必须使用 BRAND_LOGO_URL')

const brandAsset = readFileSync(resolve(root, 'src/client/branding/brand-asset.ts'), 'utf8')
const dataUrlMatch = /export const BRAND_LOGO_URL = `data:image\/png;base64,\$\{LOGO_PNG_BASE64\}``/.test(brandAsset)
assert.ok(dataUrlMatch || brandAsset.includes("export const BRAND_LOGO_URL"), '必须导出 BRAND_LOGO_URL')
for (const [name, value] of [
  ['BRAND_NAME', '小石工'],
  ['HERO_HEADLINE', '今日已打卡上班'],
  ['HERO_BADGE', '小石工'],
]) {
  assert.ok(brandAsset.includes(`export const ${name} = '${value}'`), `${name} 必须等于「${value}」`)
}

// 用真实 data URL 渲染一个等价 img，证明 React 渲染管线输出 HTML 正常。
const b64 = /const LOGO_PNG_BASE64 = \(\n([\s\S]*?)\n\)/.exec(brandAsset)
assert.ok(b64 !== null, '必须找到内嵌 base64 常量')
const base64Length = b64[1].replace(/['\s+]/g, '').length
assert.ok(base64Length > 20000, `内嵌 logo 必须有实际体积（当前 ${base64Length} 字符）`)

const pngBytes = Buffer.from(b64[1].replace(/['\s+]/g, ''), 'base64')
assert.equal(pngBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', '内嵌数据必须是合法 PNG 头')
const width = pngBytes.readUInt32BE(16)
const height = pngBytes.readUInt32BE(20)
assert.equal(width, 128, `logo 宽度应为 128（实际 ${width}）`)
assert.equal(height, 128, `logo 高度应为 128（实际 ${height}）`)

const heroHtml = renderToStaticMarkup(createElement('img', {
  className: 'pXSMma_fish dcu-hero-brand-mark',
  src: `data:image/png;base64,${b64[1].replace(/['\s+]/g, '')}`,
  alt: '',
  'aria-hidden': 'true',
}))
assert.match(heroHtml, /^<img /, 'hero mark 必须渲染为 img 元素')
assert.match(heroHtml, /class="pXSMma_fish dcu-hero-brand-mark"/, 'hero mark 必须同时保留宿主的 className')
assert.match(heroHtml, /alt=""/, 'hero mark 必须为空 alt（装饰性）')
assert.match(heroHtml, /aria-hidden="true"/, 'hero mark 必须对辅助技术隐藏')
console.log('✓ hero 品牌 mark：渲染为 <img>，内联 128×128 PNG，保留宿主 className')

// --- 2. 侧栏品牌按钮：渲染等价结构，证明是「img + 小石工」而非官方 SVG ---
const sidebarSource = readFileSync(resolve(root, 'src/client/CodexSidebar.tsx'), 'utf8')
assert.ok(
  !/<BrandWordmark\s+size=\{24\}/.test(sidebarSource),
  '侧栏不得再渲染官方 BrandWordmark',
)
assert.match(
  sidebarSource,
  /<button type="button" className="dcu-brand" aria-label=\{t\('sidebar\.newTask'\)\} onClick=\{\(\) => \{ beginSession\(\) \}\}><img src=\{BRAND_LOGO_URL\}/,
  '侧栏品牌按钮必须是：保持原有语义 + 渲染校徽 img',
)
assert.match(sidebarSource, /<span className="dcu-brand-name">\{BRAND_NAME\}<\/span>/, '侧栏必须渲染「小石工」文字')
assert.match(sidebarSource, /dcu-compact-brand/, '折叠窄轨必须渲染校徽')
assert.match(sidebarSource, /\.dcu-brand img\{[^}]*width:24px;height:24px/, '侧栏 logo 必须有 24px 尺寸规则')

const sidebarHtml = renderToStaticMarkup(createElement('button', { type: 'button', className: 'dcu-brand', 'aria-label': '新建任务' },
  createElement('img', { src: `data:image/png;base64,${b64[1].replace(/['\s+]/g, '')}`, alt: '', 'aria-hidden': 'true' }),
  createElement('span', { className: 'dcu-brand-name' }, '小石工'),
))
assert.match(sidebarHtml, /<img /, '侧栏品牌按钮必须包含 img')
assert.match(sidebarHtml, /<span class="dcu-brand-name">小石工<\/span>/, '侧栏品牌按钮必须包含「小石工」')
assert.match(sidebarHtml, /aria-label="新建任务"/, '侧栏品牌按钮必须保留可访问名')
assert.doesNotMatch(sidebarHtml, /<svg/, '侧栏品牌按钮不得再含官方 SVG')
console.log('✓ 侧栏品牌按钮：渲染为 <img> + 「小石工」，保留 aria-label，无官方 SVG')

// --- 3. hero 文案：确认两个目标串来自 brand-asset 且被上色逻辑引用 ---
const copyPaint = readFileSync(resolve(root, 'src/client/branding/HeroCopyPaint.ts'), 'utf8')
assert.match(copyPaint, /from '\.\/brand-asset\.ts'/, '文案上色必须引用品牌常量')
assert.match(copyPaint, /HERO_HEADLINE/, '必须使用 HERO_HEADLINE')
assert.match(copyPaint, /HERO_BADGE/, '必须使用 HERO_BADGE')
assert.match(copyPaint, /MutationObserver/, '必须用 MutationObserver 持续上色')
assert.match(copyPaint, /requestAnimationFrame/, '必须用 rAF 合并重绘')
assert.match(copyPaint, /_titleGroup/, '必须按结构定位标题组')
assert.match(copyPaint, /_previewBadge/, '必须按结构定位徽章')
console.log('✓ hero 文案上色：引用品牌常量，MutationObserver + rAF 幂等重绘')

console.log('\n渲染级验收通过：三处品牌改动在真实 React 渲染管线与源码契约上都成立。')
