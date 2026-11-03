/**
 * 弹层层级必须集中管理（需求：弹窗要在最上层）。
 *
 * ## 出过什么事
 *
 * 在「新增学生」弹框里点保存失败，错误提示**被弹框压在下面**，
 * 用户以为点了没反应。原因是各处各写数字：
 *
 * | 浮层 | 旧值 |
 * |---|---|
 * | 下拉建议面板 | 60 |
 * | 正方登录 / 通用弹框 | 1200 |
 * | 学生新增弹框 | 1240 |
 * | 字典管理 | 1250 |
 * | 图片灯箱 | 1300 |
 *
 * 保存失败提示用的是「通用弹框」（1200）→ 被 1240 压住。
 *
 * ## 现在的约定
 *
 * 所有浮层都从 `dialog-style.ts` 的 `Z` 表取值，禁止再写死数字。
 * 这样「谁盖谁」一眼能看出来，加新浮层也不会再撞。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/client/${p}`, import.meta.url), 'utf8')

const dialog = read('dialog-style.ts')

// 层级表存在且有序
assert.match(dialog, /export const Z = \{/, '要有集中的层级表')
for (const key of ['combo', 'dialog', 'dialogNested', 'lightbox', 'alert']) {
  assert.ok(dialog.includes(`${key}:`), `层级表要有 ${key}`)
}
// 顺序：combo < dialog < dialogNested < lightbox < alert
const order = ['combo', 'dialog', 'dialogNested', 'lightbox', 'alert']
const values = order.map(key => {
  const match = new RegExp(`${key}:\\s*(\\d+)`).exec(dialog)
  assert.ok(match !== null, `解析不到 ${key}`)
  return Number(match![1])
})
for (let i = 1; i < values.length; i += 1) {
  assert.ok(values[i]! > values[i - 1]!, `${order[i]} 必须大于 ${order[i - 1]}`)
}
t(`层级表：${order.map((k, i) => `${k}=${values[i]}`).join(' < ')}`)

// 保存失败提示必须用最高层
assert.match(dialog, /\.dcu-exp-mask\[data-layer=alert\]\{z-index:\$\{Z\.alert\}\}/, '要有「更高层」变体')
const view = read('StudentProfileView.tsx')
assert.match(view, /data-layer="alert"/, '保存失败提示要挂 data-layer="alert"')
assert.match(view, /data-dcu-sp-savefail/, '保存失败提示还在')
t('保存失败提示：挂 alert 层，盖在新增弹框之上')

// 学生新增弹框用嵌套层
assert.match(view, /\.dcu-sp-modal-mask\{[^}]*z-index:\$\{Z\.dialogNested\}/, '新增弹框用 dialogNested 层')
t('新增弹框：用 dialogNested 层（高于通用弹框）')

/*
 * 禁止再写死这些层级数字。
 * 允许 `Z.x` 引用，也允许 0/1/2/3 这类小的局部叠放（表格表头 sticky 等）。
 */
const offenders: string[] = []
for (const file of ['ComboSelect.tsx', 'DictManager.tsx', 'ImageLightbox.tsx',
  'StudentProfileView.tsx', 'JwCredentialDialog.tsx', 'dialog-style.ts']) {
  const src = read(file)
  for (const match of src.matchAll(/z-index:(\d+)/g)) {
    const value = Number(match[1])
    if (value >= 50) offenders.push(`${file} z-index:${value}`)
  }
}
assert.deepEqual(offenders, [], `仍有写死的浮层层级：${offenders.join(', ')}`)
t('所有浮层都从 Z 表取值，不再写死数字')

console.log('\n✓ 浮层层级：集中管理，弹窗在最上层')
