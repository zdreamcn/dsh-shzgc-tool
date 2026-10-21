import assert from "node:assert/strict"
import { fitSize, fitToViewport, readViewport, defaultPosition, FLOATING_GUTTER } from "../src/client/timetable-geometry.ts"

const preferred = { width: 720, height: 480 }

// 正常视口：用偏好尺寸
assert.deepEqual(fitSize(preferred, { width: 1920, height: 1080 }), { width: 720, height: 480 })

// 关键回归：视口比偏好尺寸小，必须缩到视口内，绝不能撑出滚动条
const narrow = fitSize(preferred, { width: 500, height: 400 })
assert.ok(narrow.width <= 500 - FLOATING_GUTTER, `窄视口宽度必须 ≤ 视口-留白，实际 ${narrow.width}`)
assert.ok(narrow.height <= 400 - FLOATING_GUTTER, `窄视口高度必须 ≤ 视口-留白，实际 ${narrow.height}`)

// 极窄视口：此前 Math.max(360, ...) 会撑出滚动条，现在必须严格不超出
const tiny = fitSize(preferred, { width: 320, height: 240 })
assert.ok(tiny.width <= 320, `320 宽视口下宽度不得超限，实际 ${tiny.width}`)
assert.ok(tiny.height <= 240, `240 高视口下高度不得超限，实际 ${tiny.height}`)
assert.ok(tiny.width > 0 && tiny.height > 0, "宽高必须为正")

// 视口异常（0）时不能算出 0 或负数
const zero = fitSize(preferred, { width: 0, height: 0 })
assert.ok(zero.width > 0 && zero.height > 0, "视口为 0 时必须退回可用尺寸")

// 尺寸配合位置钳制后，窗口必须完全落在视口内
for (const viewport of [{ width: 1920, height: 1080 }, { width: 500, height: 400 }, { width: 320, height: 240 }]) {
  const size = fitSize(preferred, viewport)
  const pos = defaultPosition(size, viewport)
  assert.ok(pos.x >= 0 && pos.x + size.width <= viewport.width, `${viewport.width}x${viewport.height} 横向越界`)
  assert.ok(pos.y >= 0 && pos.y + size.height <= viewport.height, `${viewport.width}x${viewport.height} 纵向越界`)
  const after = fitToViewport({ x: 99999, y: 99999 }, size, viewport)
  assert.ok(after.x + size.width <= viewport.width, "拖到极远处也必须夹住")
  assert.ok(after.y + size.height <= viewport.height, "拖到极远处也必须夹住")
}

// readViewport 在无 window 的 Node 环境必须安全返回 0，而不是崩溃
const vp = readViewport()
assert.equal(vp.width, 0, '无 window 环境宽度应为 0')
assert.equal(vp.height, 0, '无 window 环境高度应为 0')
// 视口为 0 时 fitSize 仍要给出可用尺寸，不能算出 0 宽高
const fallback = fitSize(preferred, vp)
assert.ok(fallback.width > 0 && fallback.height > 0, '无 window 环境也必须能得到可用尺寸')

console.log("✓ 浮层自适应：任意视口下都不超出边界，不会产生滚动条")
