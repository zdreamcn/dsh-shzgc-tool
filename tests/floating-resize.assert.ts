import assert from "node:assert/strict"
import { resizeByEdge, type Size, type Point } from "../src/client/timetable-geometry.ts"

const vp = { width: 1920, height: 1080 }
const min = { width: 320, height: 240 }
const origin = { position: { x: 400, y: 300 }, size: { width: 900, height: 620 } }

// 向东拉宽：左边不动，宽度增加
let r = resizeByEdge(origin, "e", { x: 200, y: 0 }, vp, min)
assert.equal(r.position.x, 400, "东边拉宽不得移动左边界")
assert.equal(r.size.width, 1100)

// 向南拉高
r = resizeByEdge(origin, "s", { x: 0, y: 100 }, vp, min)
assert.equal(r.position.y, 300, "南边拉高不得移动上边界")
assert.equal(r.size.height, 720)

// 向西拉宽：右边界固定，左边界左移，宽度增加
r = resizeByEdge(origin, "w", { x: -150, y: 0 }, vp, min)
assert.equal(r.size.width, 1050, "向西拉宽宽度应增加")
assert.equal(r.position.x, 250, "左边界应随之左移")
assert.equal(r.position.x + r.size.width, 400 + 900, "右边界必须保持不动")

// 向北拉高：下边界固定
r = resizeByEdge(origin, "n", { x: 0, y: -100 }, vp, min)
assert.equal(r.size.height, 720)
assert.equal(r.position.y, 200)
assert.equal(r.position.y + r.size.height, 300 + 620, "下边界必须保持不动")

// 缩到最小：不能小于 min，且左边向右拉时原点不得越过右边界
r = resizeByEdge(origin, "w", { x: 10000, y: 0 }, vp, min)
assert.equal(r.size.width, min.width, "宽度不得小于下限")
assert.ok(r.position.x + r.size.width <= 400 + 900 + 1, "缩到最小时右边界不得被推走")

// 放大不得超过视口
r = resizeByEdge(origin, "e", { x: 99999, y: 0 }, vp, min)
assert.ok(r.position.x + r.size.width <= vp.width, "不得超出视口右边")

r = resizeByEdge(origin, "s", { x: 0, y: 99999 }, vp, min)
assert.ok(r.position.y + r.size.height <= vp.height, "不得超出视口下边")

// 西北角同时调整两边，且都不越界
r = resizeByEdge(origin, "nw", { x: -100, y: -80 }, vp, min)
assert.equal(r.size.width, 1000)
assert.equal(r.size.height, 700)
assert.equal(r.position.x, 300)
assert.equal(r.position.y, 220)
assert.equal(r.position.x + r.size.width, 1300, "右边界保持")
assert.equal(r.position.y + r.size.height, 920, "下边界保持")

// 东南角放大
r = resizeByEdge(origin, "se", { x: 100, y: 60 }, vp, min)
assert.equal(r.size.width, 1000)
assert.equal(r.size.height, 680)
assert.equal(r.position.x, 400, "左上角不动")
assert.equal(r.position.y, 300, "左上角不动")

// 极端小视口：结果必须仍在视口内且不小于下限之外不越界
const tinyVp = { width: 400, height: 300 }
r = resizeByEdge(origin, "se", { x: 500, y: 500 }, tinyVp, min)
assert.ok(r.position.x + r.size.width <= tinyVp.width, "小视口不得横向溢出")
assert.ok(r.position.y + r.size.height <= tinyVp.height, "小视口不得纵向溢出")

console.log("✓ 调整大小：方向正确、对边固定、最小/最大尺寸与视口边界都成立")
