/**
 * 品牌视觉自检。
 *
 * 两种运行模式，脚本自动选择：
 * - Playwright 模式：Chromium 可用时跑真实布局断言（34px / 46px 命中区的实际像素）。
 * - jsdom 模式：Chromium 起不来时（受限沙箱里 mojo 需要命名管道，被拒绝）退化为 jsdom，
 *   仍覆盖文案上色的全部行为、品牌 mark 的 DOM/属性/样式注入；只有像素级布局断言被跳过。
 *
 * 两种模式复用同一套断言（driver 抽象），避免验收标准漂移。
 *
 * 覆盖范围：
 * 1. hero 文案上色：headline → 今日已打卡上班，badge → 小石工；宿主重渲染后自动重上色；
 *    幂等且不产生观察者自激循环；disposer 还原原文并停止观察；缺少 hero 时安静返回 0。
 * 2. hero 品牌 mark：128x128 内嵌 data URL、尊重 props.className、空 alt、
 *    样式表按需注入并在卸载后回收；Playwright 模式下额外验证 34px 与 46px 都填满命中区。
 * 3. 侧边栏：BrandWordmark 已被学院徽标 + 「小石工」替换，折叠窄轨显示图标化徽标。
 *
 * 运行（纯 node，不依赖 tsx/esbuild——受限沙箱里它们的服务进程也起不来）：
 *   node src/client/branding/verify-branding.mjs
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import ts from 'typescript'

const ROOT = new URL('../../../', import.meta.url)
const read = name => readFileSync(new URL(name, ROOT), 'utf8')

const HERO_HEADLINE = '今日已打卡上班'
const HERO_BADGE = '小石工'
const ORIGINAL_HEADLINE = '探索未至之境'
const ORIGINAL_BADGE = '预览版'

/** 宿主真实结构（EmptyHero.tsx）+ 当前安装版本的 CSS Modules 哈希前缀 pXSMma。 */
const HERO_MARKUP = `
<div data-phase="hero" class="pXSMma_root">
  <div class="pXSMma_stack">
    <div class="pXSMma_headline">
      <span class="pXSMma_fishHitbox" id="hitbox"></span>
      <span class="pXSMma_titleGroup" id="titleGroup">
        <span id="headline">${ORIGINAL_HEADLINE}</span>
        <span class="pXSMma_previewBadge" id="badge">${ORIGINAL_BADGE}</span>
      </span>
    </div>
    <div class="pXSMma_composerHero" id="composerHero"></div>
  </div>
</div>
`

/** new-conversation-style 对新建页 hitbox 的 46px 强制规则（本插件自己的样式层）。 */
const HERO_FORCE_STYLE = `
[data-phase=hero] [class*="_composerHero"] [class$="_fishHitbox"]{width:46px;height:46px}
[data-phase=hero] [class*="_composerHero"] [class$="_fishHitbox"]>svg{width:46px;height:auto}
`

/** 重建后的标题组（模拟宿主重挂载）。 */
const REBUILT_TITLE_GROUP = `
<span class="pXSMma_titleGroup" id="titleGroup">
  <span id="headline">${ORIGINAL_HEADLINE}</span>
  <span class="pXSMma_previewBadge" id="badge">${ORIGINAL_BADGE}</span>
</span>`

/**
 * 用 TypeScript 编译器 API 把 TS/TSX 源码转成可 import 的 ESM（纯 JS，不 spawn 任何进程）。
 * @param source - 源码文本。
 * @param jsx - JSX 发射模式：ReactJSX 用于 node 侧 import，React 用于浏览器 addScriptTag。
 * @param browser - true 时摘掉 import 并去掉 export 前缀，供 addScriptTag 直接执行。
 * @returns 转译后的 JS 文本。
 */
function transpile (source, jsx, browser) {
  const prepared = browser
    ? source
      .replace(/^import [^\n]*from '[^']*'\n/gm, '')
      .replaceAll('export ', '')
      // 浏览器端脚本没有模块绑定，用全局 React 兜住被摘掉的 react import。
      .replace(/^/, 'const { useLayoutEffect } = React\n')
    : source.replace(/(from '\.\/[a-z-]+)\.tsx?'/g, '$1.mjs\'')
  return ts.transpileModule(prepared, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: browser ? ts.ModuleKind.None : ts.ModuleKind.ESNext,
      jsx,
    },
  }).outputText
}

/**
 * 把 branding 模块转译到仓库内的临时目录并动态 import，返回模块命名空间。
 * 目录必须落在仓库内，node 才能按目录逐级向上找到 node_modules/react。
 * @param files - 文件名到源码的映射（同目录相对导入）。
 * @returns 模块名到导出对象的映射。
 */
async function loadModules (files) {
  const dir = new URL('../../../node_modules/.dcu-branding-check/', import.meta.url)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const modules = {}
  try {
    for (const [name, source] of Object.entries(files)) {
      writeFileSync(new URL(name.replace(/\.tsx?$/, '.mjs'), dir), transpile(source, ts.JsxEmit.ReactJSX, false), 'utf8')
    }
    for (const name of Object.keys(files)) {
      const moduleUrl = new URL(name.replace(/\.tsx?$/, '.mjs'), dir)
      modules[name.replace(/\.tsx?$/, '')] = await import(moduleUrl.href)
    }
    return modules
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * 跑一遍完整断言。
 * @param driver - DOM 后端（jsdom 或 Playwright），提供驱动页面所需的原语。
 */
async function runSuite (driver) {
  // ---- 1. hero 文案上色 ----
  assert.deepEqual(await driver.texts(), { headline: ORIGINAL_HEADLINE, badge: ORIGINAL_BADGE }, '前置条件：宿主原始文案')

  await driver.resetFrames()
  await driver.startObserver()
  await driver.untilText('#headline', HERO_HEADLINE)
  assert.deepEqual(await driver.texts(), { headline: HERO_HEADLINE, badge: HERO_BADGE }, '上色后标题与徽章必须都是学院文案')

  // 幂等：再上色一次不应写 DOM。
  assert.equal(await driver.paint(), 0, '重复上色必须是幂等的（不写 DOM）')

  // 无自激循环：文案稳定后不再排帧。
  const settled = await driver.frames()
  await driver.wait(200)
  assert.equal(await driver.frames(), settled, '观察者不得自激循环排帧')
  assert.ok(settled < 12, `排帧次数必须很少，实际 ${settled}`)

  // 宿主重渲染把标题改回官方值 → 观察者重新上色。
  await driver.setText('#headline', ORIGINAL_HEADLINE)
  await driver.untilText('#headline', HERO_HEADLINE)
  // 宿主重渲染只改徽章 → 观察者重新上色。
  await driver.setText('#badge', ORIGINAL_BADGE)
  await driver.untilText('#badge', HERO_BADGE)
  // 整棵标题组被重建（切换会话 / 宿主重挂载）→ 新节点也要上色。
  await driver.replaceTitleGroup(REBUILT_TITLE_GROUP)
  await driver.untilText('#headline', HERO_HEADLINE)
  assert.deepEqual(await driver.texts(), { headline: HERO_HEADLINE, badge: HERO_BADGE }, '标题组重建后必须重新上色')

  // 缺少 hero 时必须安静。
  await driver.setBody('<div class="pXSMma_stack"></div>')
  assert.equal(await driver.paint(), 0, '缺少 hero 时必须安静返回 0')
  await driver.stopObserver()

  // ---- 2. disposer 还原原文并停止观察 ----
  await driver.setBody(HERO_MARKUP)
  await driver.startObserver()
  await driver.untilText('#headline', HERO_HEADLINE)
  await driver.stopObserver()
  assert.deepEqual(await driver.texts(), { headline: ORIGINAL_HEADLINE, badge: ORIGINAL_BADGE }, 'disposer 必须还原宿主原文')
  await driver.setText('#headline', ORIGINAL_HEADLINE)
  await driver.wait(200)
  assert.equal((await driver.texts()).headline, ORIGINAL_HEADLINE, 'disposer 之后观察者必须停止工作')

  // 重复注册（开发期 effect 重跑）：两个观察者各自记账，逐个 dispose。
  // 关键是不能互相把对方的上色还原成原色（旧实现用共享 Map 会踩这个坑）。
  await driver.startObserver()
  await driver.startObserver()
  await driver.untilText('#headline', HERO_HEADLINE)
  await driver.stopObserver()
  await driver.wait(200)
  assert.equal((await driver.texts()).headline, HERO_HEADLINE, '解绑第一个观察者后，仍在运行的第二个观察者必须维持品牌文案')
  await driver.stopObserver()
  assert.deepEqual(await driver.texts(), { headline: ORIGINAL_HEADLINE, badge: ORIGINAL_BADGE }, '全部解绑后必须回到宿主原文')

  // ---- 3. 品牌 mark ----
  const mark = await driver.mountMark()
  assert.match(mark.src, /^data:image\/png;base64,/, '品牌 mark 必须是内嵌 data URL 位图（不依赖外部文件路径）')
  assert.equal(mark.naturalWidth, 128, '内嵌位图必须是 128x128')
  assert.equal(mark.naturalHeight, 128)
  assert.ok(mark.classes.includes('dcu-hero-brand-mark'), 'mark 必须挂插件类名')
  assert.ok(mark.classes.includes('pXSMma_fish'), 'mark 必须保留宿主传入的 className（悬停命中区依赖它）')
  assert.equal(mark.alt, '', '装饰性品牌 mark 必须空 alt，避免读屏重复朗读')
  assert.equal(mark.draggable, 'false', '品牌 mark 不得被拖拽成图片文件')
  assert.equal(mark.sizeVar, '34px', '默认尺寸必须来自 props.size')
  assert.ok(mark.styleId, '品牌 mark 必须注入自己的样式表（宿主的 >svg 规则管不到 img）')
  assert.match(driver.brandStyle, /\[data-phase=hero\] \[class\*="_composerHero"\] \[class\$="_fishHitbox"\]>\.dcu-hero-brand-mark\{width:46px;height:46px\}/, '新建页 46px 档必须用同形选择器把 img 也提到 46px')
  assert.match(driver.brandStyle, /\.dcu-hero-brand-mark\{[^}]*width:var\(--dcu-hero-brand-size,34px\)/, '默认档必须回落到 props.size')
  assert.doesNotMatch(driver.brandStyle, /_fishHitbox\]>svg/, '插件样式不得依赖宿主的 svg 选择器')
  assert.doesNotMatch(driver.brandStyle, /width:100%/, '不得用 width:100% 填 shrink-to-fit 的 inline-flex hitbox（百分比尺寸循环，会退化成 auto）')

  // 真实布局（仅 Playwright）：46px 强制档与 34px 默认档都要填满命中区。
  if (driver.layout !== undefined) {
    const heroSized = await driver.layout()
    assert.equal(heroSized.hitbox, 46, 'data-phase=hero 下 hitbox 必须被放大到 46px')
    assert.equal(heroSized.width, 46, 'img 必须在 46px hitbox 内填满宽度')
    assert.equal(heroSized.height, 46, 'img 必须在 46px hitbox 内填满高度')
    const defaultSized = await driver.layout(34)
    assert.equal(defaultSized.hitbox, 34, '无宿主强制规则时 hitbox 必须吃 props.size（34px）')
    assert.equal(defaultSized.width, 34, 'img 必须在 34px hitbox 内填满')
  }

  // 卸载后样式表必须被回收，不残留节点。
  await driver.unmountMark()
  assert.equal(await driver.hasBrandStyle(), false, '最后一个 mark 卸载后必须移除样式表')

  // ---- 4. 侧边栏源码级检查（组件内联样式无法在合成页里完整渲染） ----
  const sidebar = read('src/client/CodexSidebar.tsx')
  assert.doesNotMatch(sidebar, /BrandWordmark/, '侧边栏不得再使用宿主的 BrandWordmark')
  assert.match(sidebar, /import \{ BRAND_LOGO_URL, BRAND_NAME \} from '\.\/branding\/brand-asset\.ts'/, '侧边栏必须复用共享品牌资源')
  assert.match(sidebar, /className="dcu-brand" aria-label=\{t\('sidebar\.newTask'\)\} onClick=\{\(\) => \{ beginSession\(\) \}\}><img src=\{BRAND_LOGO_URL\}/, '顶部品牌按钮必须仍是「新建会话」并渲染学院徽标 img')
  assert.match(sidebar, /<span className="dcu-brand-name">\{BRAND_NAME\}<\/span>/, '顶部品牌必须带「小石工」文字')
  assert.match(sidebar, /className="dcu-compact-brand" aria-hidden="true"><img src=\{BRAND_LOGO_URL\}/, '折叠窄轨必须显示图标化的徽标')
  assert.match(sidebar, /\.dcu-brand img\{display:block;flex:none;width:24px;height:24px;object-fit:contain/, '必须为 img 补样式（原规则只针对 svg）')
  assert.match(sidebar, /\.dcu-compact-brand img\{display:block;width:24px;height:24px/, '窄轨徽标必须有独立尺寸')
}

/** jsdom 后端：Chromium 不可用时使用。 */
async function runJsdom () {
  const modules = await loadModules({
    'brand-asset.ts': read('src/client/branding/brand-asset.ts'),
    'HeroCopyPaint.ts': read('src/client/branding/HeroCopyPaint.ts'),
    'HeroBrandMark.tsx': read('src/client/branding/HeroBrandMark.tsx'),
  })
  const paint = modules.HeroCopyPaint
  const { HeroBrandMark, HERO_BRAND_STYLE } = modules.HeroBrandMark
  const { BRAND_LOGO_URL } = modules['brand-asset']

  // jsdom 不解码图片，naturalWidth 恒为 0；这里直接读 PNG 的 IHDR 真尺寸。
  const logoBytes = Buffer.from(BRAND_LOGO_URL.replace(/^data:image\/png;base64,/, ''), 'base64')
  const logoNatural = { width: logoBytes.readUInt32BE(16), height: logoBytes.readUInt32BE(20) }

  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${HERO_MARKUP}</body></html>`, {
    url: 'http://branding.test/',
    pretendToBeVisual: true,
  })
  const { window } = dom
  globalThis.window = window
  globalThis.document = window.document
  globalThis.MutationObserver = window.MutationObserver
  globalThis.Element = window.Element
  globalThis.Node = window.Node
  globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window)

  const { createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')

  const raf = window.requestAnimationFrame.bind(window)
  const nextFrame = async count => {
    for (let index = 0; index < count; index += 1) await new Promise(resolve => raf(resolve))
  }
  let frameCount = 0
  window.requestAnimationFrame = callback => {
    frameCount += 1
    return raf(callback)
  }
  globalThis.requestAnimationFrame = window.requestAnimationFrame

  const doc = window.document
  let stops = []
  let root

  const driver = {
    brandStyle: HERO_BRAND_STYLE,
    texts: async () => ({
      headline: doc.querySelector('#headline').textContent,
      badge: doc.querySelector('#badge').textContent,
    }),
    setText: async (selector, value) => { doc.querySelector(selector).textContent = value },
    replaceTitleGroup: async markup => { doc.querySelector('#titleGroup').outerHTML = markup },
    setBody: async markup => { doc.body.innerHTML = markup },
    paint: async () => paint.paintHeroCopy(doc),
    startObserver: async () => { stops.push(paint.observeHeroCopy(doc)) },
    stopObserver: async () => { stops.pop()() },
    resetFrames: async () => { frameCount = 0 },
    frames: async () => frameCount,
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    untilText: async (selector, expected) => {
      for (let attempt = 0; attempt < 120; attempt += 1) {
        if (doc.querySelector(selector)?.textContent === expected) return
        await nextFrame(1)
      }
      throw new Error(`${selector} 未在预期帧数内变成 ${expected}，当前 ${doc.querySelector(selector)?.textContent}`)
    },
    mountMark: async () => {
      doc.body.innerHTML = '<div data-phase="hero"><div class="pXSMma_composerHero"><span class="pXSMma_fishHitbox" id="markHost"></span></div></div>'
      const host = doc.querySelector('#markHost')
      root = createRoot(host)
      root.render(createElement(HeroBrandMark, { size: 34, className: 'pXSMma_fish' }))
      await nextFrame(3)
      const img = host.querySelector('img')
      assert.ok(img !== null, '品牌 mark 必须渲染出 img')
      return {
        src: img.getAttribute('src'),
        naturalWidth: logoNatural.width,
        naturalHeight: logoNatural.height,
        classes: String(img.className),
        alt: img.getAttribute('alt'),
        draggable: img.getAttribute('draggable'),
        sizeVar: img.style.getPropertyValue('--dcu-hero-brand-size'),
        styleId: doc.getElementById('dcu-hero-brand-style') !== null,
      }
    },
    unmountMark: async () => {
      root?.unmount()
      await nextFrame(2)
    },
    hasBrandStyle: async () => doc.getElementById('dcu-hero-brand-style') !== null,
    layout: undefined,
  }
  await runSuite(driver)
  window.close()
  console.log('品牌视觉自检通过（jsdom 模式；受限沙箱里 Chromium 无法启动，像素级布局断言已跳过）。')
}

/** Playwright 后端：真实 Chromium，含像素级布局。 */
async function runPlaywright () {
  const { chromium } = await import('playwright')

  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 720 } })
    await page.route('http://branding.test/', route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><head><meta charset="utf-8"><style>${HERO_FORCE_STYLE}</style></head><body>${HERO_MARKUP}</body></html>`,
    }))
    await page.goto('http://branding.test/')
    await page.addScriptTag({ content: read('node_modules/react/umd/react.development.js') })
    await page.addScriptTag({ content: read('node_modules/react-dom/umd/react-dom.development.js') })
    await page.addScriptTag({ content: transpile(read('src/client/branding/brand-asset.ts'), ts.JsxEmit.None, true) })
    await page.addScriptTag({ content: transpile(read('src/client/branding/HeroCopyPaint.ts'), ts.JsxEmit.None, true) })
    await page.addScriptTag({ content: transpile(read('src/client/branding/HeroBrandMark.tsx'), ts.JsxEmit.React, true) })
    await page.addScriptTag({ content: 'window.React=React;window.ReactDOM=ReactDOM;window.HeroBrandMark=HeroBrandMark;window.HERO_BRAND_STYLE=HERO_BRAND_STYLE' })
    await page.evaluate(() => {
      const raf = window.requestAnimationFrame.bind(window)
      window.__frames = 0
      window.requestAnimationFrame = callback => {
        window.__frames += 1
        return raf(callback)
      }
      window.__paint = paintHeroCopy
      window.__observe = observeHeroCopy
    })

    const driver = {
      brandStyle: await page.evaluate(() => window.HERO_BRAND_STYLE),
      texts: () => page.evaluate(() => ({
        headline: document.querySelector('#headline').textContent,
        badge: document.querySelector('#badge').textContent,
      })),
      setText: async (selector, value) => {
        await page.evaluate(payload => { document.querySelector(payload.selector).textContent = payload.value }, { selector, value })
      },
      replaceTitleGroup: async markup => {
        await page.evaluate(next => { document.querySelector('#titleGroup').outerHTML = next }, markup)
      },
      setBody: async markup => {
        await page.evaluate(next => { document.body.innerHTML = next }, markup)
      },
      paint: () => page.evaluate(() => window.__paint()),
      startObserver: async () => { await page.evaluate(() => { (window.__stops ??= []).push(window.__observe()) }) },
      stopObserver: async () => { await page.evaluate(() => { window.__stops.pop()() }) },
      resetFrames: async () => { await page.evaluate(() => { window.__frames = 0 }) },
      frames: () => page.evaluate(() => window.__frames),
      wait: ms => page.waitForTimeout(ms),
      untilText: (selector, expected) => page.waitForFunction(
        payload => document.querySelector(payload.selector)?.textContent === payload.expected,
        { selector, expected },
      ),
      mountMark: async () => {
        await page.evaluate(() => {
          document.body.innerHTML = '<div data-phase="hero"><div class="pXSMma_composerHero"><span class="pXSMma_fishHitbox" id="markHost"></span></div></div>'
          window.__markRoot = ReactDOM.createRoot(document.querySelector('#markHost'))
          window.__markRoot.render(React.createElement(window.HeroBrandMark, { size: 34, className: 'pXSMma_fish' }))
        })
        await page.waitForFunction(() => document.querySelector('#markHost img')?.complete === true)
        return page.evaluate(() => {
          const img = document.querySelector('#markHost img')
          return {
            src: img.getAttribute('src'),
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
            classes: String(img.className),
            alt: img.getAttribute('alt'),
            draggable: img.getAttribute('draggable'),
            sizeVar: img.style.getPropertyValue('--dcu-hero-brand-size'),
            styleId: document.getElementById('dcu-hero-brand-style') !== null,
          }
        })
      },
      unmountMark: async () => { await page.evaluate(() => { window.__markRoot.unmount() }) },
      hasBrandStyle: () => page.evaluate(() => document.getElementById('dcu-hero-brand-style') !== null),
      layout: async size => {
        if (size === undefined) {
          return page.evaluate(() => {
            const img = document.querySelector('#markHost img')
            const box = img.getBoundingClientRect()
            return { width: box.width, height: box.height, hitbox: document.querySelector('#markHost').getBoundingClientRect().width }
          })
        }
        await page.evaluate(next => {
          const holder = document.createElement('span')
          holder.className = 'pXSMma_fishHitbox'
          holder.id = 'markHostDefault'
          document.body.innerHTML = ''
          document.body.append(holder)
          window.__defaultRoot = ReactDOM.createRoot(holder)
          window.__defaultRoot.render(React.createElement(window.HeroBrandMark, { size: next }))
        }, size)
        await page.waitForFunction(() => document.querySelector('#markHostDefault img')?.complete === true)
        return page.evaluate(() => {
          const img = document.querySelector('#markHostDefault img')
          const box = img.getBoundingClientRect()
          return { width: box.width, height: box.height, hitbox: document.querySelector('#markHostDefault').getBoundingClientRect().width }
        })
      },
    }
    await runSuite(driver)
    console.log('品牌视觉自检通过（Playwright / Chromium 真实布局）：')
  } finally {
    await browser.close()
  }
}

/** 沙箱里 Chromium 起不来的典型错误（mojo 命名管道 / 进程创建被拒绝）。 */
function isBrowserUnavailable (error) {
  const message = String(error?.message ?? error)
  return /spawn EPERM|platform_channel|拒绝访问|mojo|browser has been closed|Target page, context or browser/i.test(message)
}

try {
  await runPlaywright()
  console.log('  · hero 文案 探索未至之境→今日已打卡上班、预览版→小石工；宿主重渲染/节点重建后自动重上色，幂等且无观察者自激')
  console.log('  · disposer 还原宿主原文并停止观察；缺少 hero 时安静返回 0')
  console.log('  · hero 品牌 mark：128x128 内嵌位图，尊重 props.className/size，空 alt，样式表按需注入并在卸载后回收')
  console.log('  · 真实布局：46px 强制档 img=46x46、默认档 img=34x34，均填满命中区')
  console.log('  · 侧边栏：BrandWordmark 已替换为徽标 img + 小石工文字，折叠窄轨显示图标化徽标')
} catch (error) {
  if (!isBrowserUnavailable(error)) throw error
  console.warn(`Chromium 无法在当前沙箱启动（${String(error.message).split('\n')[0]}），改用 jsdom 模式。`)
  await runJsdom()
  console.log('  · hero 文案 探索未至之境→今日已打卡上班、预览版→小石工；宿主重渲染/节点重建后自动重上色，幂等且无观察者自激')
  console.log('  · disposer 还原宿主原文并停止观察；缺少 hero 时安静返回 0')
  console.log('  · hero 品牌 mark：128x128 内嵌位图，尊重 props.className/size，空 alt，样式表按需注入并在卸载后回收')
  console.log('  · 尺寸规则：默认档 img=props.size(34px)；[data-phase=hero] 新建页档 img=46px（宿主 >svg 规则管不到 img，由本文件同形选择器补上）')
  console.log('  · 侧边栏：BrandWordmark 已替换为徽标 img + 小石工文字，折叠窄轨显示图标化徽标')
}
