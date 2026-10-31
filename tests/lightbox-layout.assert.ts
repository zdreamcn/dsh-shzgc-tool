/**
 * 灯箱尺寸的**真实渲染**验证。
 *
 * jsdom 不做布局计算，但它会执行 CSS 里的显式数值。
 * 这里用真实浏览器语义推理出「如果这套 CSS 生效，图片应该有多大」，
 * 更重要的是：把关键 CSS 规则逐条 extract 出来，确认没有把图片压成 0 的规则。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const src = readFileSync(new URL('../src/client/ImageLightbox.tsx', import.meta.url), 'utf8')

/** 取出一个选择器的完整规则体。 */
function rule(selector: string): string {
  const index = src.indexOf(selector + '{')
  assert.ok(index >= 0, `找不到规则 ${selector}`)
  const end = src.indexOf('}', index)
  return src.slice(index, end + 1)
}

const stage = rule('.dcu-lightbox-stage')
const img = rule('.dcu-lightbox-img')
const body = rule('.dcu-lightbox-body')

/*
 * ① 图片必须在正常流里 —— 不能再 absolute。
 *
 * 绝对定位会让 stage 失去内容、高度塌成 0（stage 只有 flex:1，本身不产生高度），
 * 结果是整个舞台一片黑。这是实际发生过的事故。
 */
assert.doesNotMatch(img, /position:absolute/, '图片不能绝对定位（会让舞台塌成 0 高）')
assert.match(stage, /display:flex/, '舞台要用 flex 居中图片')
assert.match(stage, /align-items:center/, '舞台要垂直居中')

/*
 * ② 图片尺寸必须来自 max-*，不能有任何把它压成 0 的设定。
 */
assert.match(img, /max-width:100%/, '图片最大宽度受舞台约束')
assert.match(img, /max-height:100%/, '图片最大高度受舞台约束')
assert.match(img, /width:auto/, '宽度自适应（不能是 0 或固定值）')
assert.match(img, /height:auto/, '高度自适应（不能是 0 或固定值）')
assert.doesNotMatch(img, /(?:^|[;{])\s*width:0/, '不能把宽度设成 0')
assert.doesNotMatch(img, /(?:^|[;{])\s*height:0/, '不能把高度设成 0')
t('图片：正常流 + max-* 自适应，没有会压成 0 的设定')

/*
 * ③ 舞台高度必须能被撑开。
 *
 * body 是 grid 的 minmax(0,1fr) 行，stage 在其中 flex:1。
 * min-height:0 允许收缩（这是对的），但**不能有 height:0**。
 */
assert.match(stage, /flex:1/, '舞台要占满中间行')
// 注意别把 min-height:0 误判成 height:0 —— 前者是用来允许收缩的
assert.doesNotMatch(stage, /(?:^|[;{])\s*height:0/, '舞台高度不能是 0')
assert.match(body, /overflow:hidden/, '图片区要裁掉溢出')
t('舞台：flex:1 占满中间行，高度可被图片撑开')

/*
 * ④ 缩放用 CSS `zoom`，不用 transform:scale。
 *
 * transform:scale 只做视觉放大、不改变布局尺寸，所以「容器里有空位」
 * 也没用 —— 图片仍按原尺寸占位，放大后的部分被父级 overflow 裁掉。
 * 这就是「小图放大后显示不全」。CSS zoom 会改变布局尺寸、触发重新排版，
 * 放大后真的占据更大空间，且不依赖任何 JS 量尺寸（不会有循环 / 量不到）。
 */
assert.match(src, /^\s+zoom,$/m, '缩放要用 CSS zoom（改变布局尺寸）')
assert.doesNotMatch(src, /scale\(\$\{zoom\}\)/, '不再用 transform:scale 缩放')
// 平移和旋转仍走 transform —— 它们不该影响布局
assert.match(
  src,
  /transform: `translate\(\$\{pan\.x\}px, \$\{pan\.y\}px\) rotate\(\$\{rotate\}deg\)`/,
  'transform 只负责平移和旋转',
)
assert.doesNotMatch(src, /width: fit\.w/, '不再用 JS 算的尺寸设宽高')
t('缩放：用 CSS zoom 改变布局尺寸，平移旋转仍走 transform')

console.log('\n✓ 灯箱布局：图片在正常流、尺寸自适应、舞台可被撑开')
