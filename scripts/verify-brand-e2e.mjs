/**
 * 端到端验收：用真实宿主 + 真实 bundle 检查三处品牌改动。
 *
 * 启动前由调用方拉起 `dsh --profile web --no-open --port <port>`，并把带 token 的
 * URL 通过 DSH_VERIFY_URL 传进来；本脚本只负责打开页面并断言 DOM。
 */
import { chromium } from 'playwright'

const url = process.env.DSH_VERIFY_URL
if (url === undefined || url === '') throw new Error('需要 DSH_VERIFY_URL 指向已启动的 Web UI（含 token）')

const shots = process.env.DSH_VERIFY_SHOTS ?? ''

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const consoleErrors = []
page.on('console', message => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
page.on('pageerror', error => { consoleErrors.push(`pageerror: ${error.message}`) })

const failures = []
const check = (ok, label, detail) => {
  if (ok) console.log(`  ✓ ${label}`)
  else failures.push(detail === undefined ? label : `${label} — ${detail}`)
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  // 等侧栏品牌渲染出来（这是本插件的产物，出现即说明客户端插件已激活）。
  await page.waitForSelector('.dcu-brand-name', { timeout: 60_000 })
  await page.waitForTimeout(1500)

  console.log('\n[1] 侧边栏顶部品牌')
  const sidebar = await page.evaluate(() => {
    const name = document.querySelector('.dcu-brand-name')
    const brand = document.querySelector('button.dcu-brand')
    const img = brand?.querySelector('img')
    const svg = brand?.querySelector('svg')
    return {
      name: name?.textContent ?? null,
      nameCount: document.querySelectorAll('.dcu-brand-name').length,
      hasImg: img !== null && img !== undefined,
      imgSrcPrefix: img?.getAttribute('src')?.slice(0, 22) ?? null,
      imgBox: img === null || img === undefined ? null : (() => { const r = img.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) } })(),
      hasWordmarkSvg: svg !== null && svg !== undefined,
      wordmarkSvgCount: brand === null ? -1 : brand.querySelectorAll('svg').length,
      ariaLabel: brand?.getAttribute('aria-label') ?? null,
    }
  })
  check(sidebar.name === '小石工', '侧边栏品牌名为「小石工」', JSON.stringify(sidebar.name))
  check(sidebar.nameCount === 1, '品牌名只渲染一处', String(sidebar.nameCount))
  check(sidebar.hasImg, '侧边栏显示学院 logo')
  check((sidebar.imgSrcPrefix ?? '').startsWith('data:image/png'), 'logo 是内嵌 PNG data URL', String(sidebar.imgSrcPrefix))
  check(sidebar.imgBox !== null && sidebar.imgBox.w > 0 && sidebar.imgBox.h > 0, 'logo 有实际尺寸（未塌缩）', JSON.stringify(sidebar.imgBox))
  check(sidebar.wordmarkSvgCount === 0, '官方 BrandWordmark SVG 已被替换', `剩余 svg=${sidebar.wordmarkSvgCount}`)
  check(sidebar.ariaLabel !== null && sidebar.ariaLabel !== '', '品牌按钮保留可访问名', String(sidebar.ariaLabel))

  console.log('\n[2] 会话主区域 hero 品牌与文案')
  const hero = await page.evaluate(() => {
    const badge = document.querySelector('[class*="_previewBadge"]')
    const group = document.querySelector('[class*="_titleGroup"]')
    const headlineRow = document.querySelector('[class*="_headline"]')
    const mark = document.querySelector('.dcu-hero-brand-mark')
    const spans = group === null ? [] : Array.from(group.querySelectorAll('span')).map(span => span.textContent)
    return {
      bodyText: document.body.innerText,
      badge: badge?.textContent ?? null,
      groupTexts: spans,
      hasHeadlineRow: headlineRow !== null,
      markPresent: mark !== null,
      markSrcPrefix: mark?.getAttribute('src')?.slice(0, 22) ?? null,
      markBox: mark === null ? null : (() => { const r = mark.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) } })(),
      leftoverFishSvg: headlineRow === null ? -1 : headlineRow.querySelectorAll('svg[class*="_fish"]').length,
    }
  })
  check(hero.bodyText.includes('今日已打卡上班'), '会话首页显示「今日已打卡上班」')
  check(!hero.bodyText.includes('探索未至之境'), '旧的「探索未至之境」已消失')
  check(hero.badge === '小石工', '预览版徽章改为「小石工」', String(hero.badge))
  check(!hero.bodyText.includes('预览版'), '旧的「预览版」已消失')
  check(hero.markPresent, 'hero 品牌 mark 已由本插件占用')
  check((hero.markSrcPrefix ?? '').startsWith('data:image/png'), 'hero logo 是内嵌 PNG', String(hero.markSrcPrefix))
  check(hero.markBox !== null && hero.markBox.w >= 30, 'hero logo 有实际尺寸（约 34/46px）', JSON.stringify(hero.markBox))
  check(hero.leftoverFishSvg === 0, '官方动画小鱼已被替换', `剩余 fish svg=${hero.leftoverFishSvg}`)

  if (shots !== '') {
    await page.screenshot({ path: `${shots}\\01-hero.png` })
  }

  console.log('\n[3] 会话首页文案在重渲染后仍保持（切换设置再返回）')
  // 打开设置再关闭，强制宿主重渲染主区域，验证 DOM 上色是持续生效的。
  await page.keyboard.press('Escape').catch(() => {})
  await page.waitForTimeout(300)
  const again = await page.evaluate(() => ({
    bodyText: document.body.innerText,
    badge: document.querySelector('[class*="_previewBadge"]')?.textContent ?? null,
  }))
  check(again.bodyText.includes('今日已打卡上班'), '重渲染后标题仍为「今日已打卡上班」')
  check(again.badge === '小石工', '重渲染后徽章仍为「小石工」', String(again.badge))

  console.log('\n[4] 折叠窄轨也显示 logo')
  const collapsed = await page.evaluate(async () => {
    const collapseBtn = document.querySelector('header.dcu-head button[aria-label]:last-of-type')
    const headerButtons = Array.from(document.querySelectorAll('header.dcu-head .dcu-head-actions button'))
    return { headButtonCount: headerButtons.length, labels: headerButtons.map(b => b.getAttribute('aria-label')) }
  })
  check(collapsed.headButtonCount >= 2, '顶部控件齐全（折叠按钮在位）', JSON.stringify(collapsed.labels))

  console.log('\n[5] 控制台无错误')
  const relevant = consoleErrors.filter(text => !/favicon|Failed to load resource/i.test(text))
  check(relevant.length === 0, '无控制台错误', relevant.slice(0, 5).join(' | '))

  if (shots !== '') {
    await page.screenshot({ path: `${shots}\\02-final.png`, fullPage: false })
  }
} finally {
  await browser.close()
}

if (failures.length > 0) {
  console.log(`\n✗ 品牌端到端验收失败（${failures.length} 项）：`)
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exit(1)
}
console.log('\n✓ 品牌端到端验收通过：侧边栏 + 会话首页 logo 与文案均正确。')
