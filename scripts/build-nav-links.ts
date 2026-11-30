/**
 * 重新抓一遍 nav.nobody.icu，把结果写成客户端的**内置快照**。
 *
 * 用法（Node ≥ 22.6 自带类型擦除，直接跑就行）：
 *
 *     cd shzgczyjsxy-tool
 *     node scripts/build-nav-links.ts
 *
 * 也可以用 `pnpm tsx scripts/build-nav-links.ts`。
 *
 * 产物是 `src/client/nav-links-data.ts`，随插件一起打包 ——
 * 首页首屏永远读本地快照，0 等待、断网也能用。
 * 老师日常更新链接不必发版：界面的「刷新」按钮走 Host 的
 * `POST /api/dsh-codex-ui/nav-links`，结果落在 `~/.dsh/` 的缓存里。
 *
 * 什么时候要重跑这个脚本：
 *   - 站点加了新分类/新链接，且希望**新装的机器**一打开就能看到；
 *   - 图标有更新（刷新接口不抓图标，见 `inheritIcons` 的注释）。
 */

import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scrapeNavCatalog } from '../src/nav-links.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const target = path.join(here, '..', 'src', 'client', 'nav-links-data.ts')

const started = Date.now()
let last = -1
const catalog = await scrapeNavCatalog({
  withIcons: true,
  onProgress: (done, total) => {
    /* 每 10 条打一行，别把终端刷满。 */
    const bucket = Math.floor((done / total) * 10)
    if (bucket !== last) {
      last = bucket
      console.log(`  解析中间页 ${done}/${total}`)
    }
  },
})

const body = `${JSON.stringify(catalog, null, 2)}\n`
const source = `/**
 * 首页导航的内置快照 —— **自动生成，请勿手改**。
 *
 * 生成命令：\`node scripts/build-nav-links.ts\`
 * 抓取时间：${catalog.updatedAt}
 * 来源站点：${catalog.source}
 *
 * 共 ${catalog.categories.length} 个分类 / ${catalog.categories.reduce((sum, item) => sum + item.links.length, 0)} 条链接。
 * 图标是 data URL，所以这个文件偏大，但首屏就不再发任何外部图片请求。
 */

import type { NavCatalog } from '../nav-links-types.ts'

export const NAV_CATALOG: NavCatalog = ${body.trimEnd()}
`
await writeFile(target, source, 'utf8')

const bytes = Buffer.byteLength(source, 'utf8')
console.log(`\n完成：${catalog.categories.length} 个分类 / ${catalog.categories.reduce((sum, item) => sum + item.links.length, 0)} 条链接`)
for (const category of catalog.categories) {
  console.log(`  ${category.title}: ${category.links.length}（有图标 ${category.links.filter(link => link.icon !== undefined).length}）`)
}
const alt = catalog.categories.flatMap(category => category.links).filter(link => link.alt !== undefined)
console.log(`  带备用地址 ${alt.length} 条`)
console.log(`  产物 ${path.relative(process.cwd(), target)} ≈ ${Math.round(bytes / 1024)} KB，耗时 ${Math.round((Date.now() - started) / 1000)}s`)
