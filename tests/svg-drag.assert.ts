/** 验证 translateElement 在各种元素上不会跳。 */
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

import { parseTranslate, translateElement } from '../src/client/svg-drag.ts'

const dom = new JSDOM('<!DOCTYPE html><body></body>')
const doc = dom.window.document

function make(tag: string): Element {
  return doc.createElementNS('http://www.w3.org/2000/svg', tag)
}

console.log('=== 1. 没有 transform 的元素 ===')
{
  const rect = make('rect')
  rect.setAttribute('x', '300')
  rect.setAttribute('y', '200')

  translateElement(rect, 20, 10)
  assert.equal(rect.getAttribute('transform'), 'translate(20,10)')
  /* x/y 不动 —— 位置靠 transform 叠加 */
  assert.equal(rect.getAttribute('x'), '300')
  assert.equal(rect.getAttribute('y'), '200')
  console.log('  ✅ rect 加了 translate(20,10)，x/y 保持原值')
}

console.log()
console.log('=== 2. 连续拖动是累加的 ===')
{
  const rect = make('rect')
  translateElement(rect, 20, 10)
  translateElement(rect, 5, 3)
  translateElement(rect, -2, -1)
  assert.equal(rect.getAttribute('transform'), 'translate(23,12)')
  console.log('  ✅ 20+5-2=23, 10+3-1=12')
}

console.log()
console.log('=== 3. text 靠 transform 定位（原本会跳的情况）===')
{
  const text = make('text')
  text.setAttribute('transform', 'translate(200,150)')
  text.textContent = '研究思路'

  /* 拖 10px */
  translateElement(text, 10, 10)
  assert.equal(text.getAttribute('transform'), 'translate(210,160)')
  console.log('  ✅ 从 (200,150) 移到 (210,160) —— 不再跳到 (10,10)')
}

console.log()
console.log('=== 4. path 没有 x/y（原本会跳的情况）===')
{
  const path = make('path')
  path.setAttribute('d', 'M100,100 L200,200')

  translateElement(path, 15, 5)
  assert.equal(path.getAttribute('transform'), 'translate(15,5)')
  /* d 完全不动 */
  assert.equal(path.getAttribute('d'), 'M100,100 L200,200')
  console.log('  ✅ path 加了 translate，d 属性原封不动')
}

console.log()
console.log('=== 5. 带 rotate 的元素，rotate 要保留 ===')
{
  const rect = make('rect')
  rect.setAttribute('x', '100')
  rect.setAttribute('y', '100')
  rect.setAttribute('transform', 'rotate(45, 125, 125)')

  translateElement(rect, 10, 0)
  assert.equal(rect.getAttribute('transform'), 'translate(10,0) rotate(45, 125, 125)')
  console.log('  ✅ translate 在前，rotate 保留')
}

console.log()
console.log('=== 6. 已有 translate + rotate，只替换 translate ===')
{
  const rect = make('rect')
  rect.setAttribute('transform', 'translate(50,60) rotate(30)')

  translateElement(rect, 5, 5)
  assert.equal(rect.getAttribute('transform'), 'translate(55,65) rotate(30)')
  console.log('  ✅ translate(50,60)+5 = translate(55,65)，rotate(30) 保留')
}

console.log()
console.log('=== 7. translate 只有一个参数 ===')
{
  const rect = make('rect')
  rect.setAttribute('transform', 'translate(40)')
  translateElement(rect, 10, 5)
  assert.equal(rect.getAttribute('transform'), 'translate(50,5)')
  console.log('  ✅ translate(40) 认为是 (40,0)，加 (10,5) 得 (50,5)')
}

console.log()
console.log('=== 8. 浮点数两位小数 ===')
{
  const rect = make('rect')
  translateElement(rect, 1.23456, 7.89012)
  assert.equal(rect.getAttribute('transform'), 'translate(1.23,7.89)')
  console.log('  ✅ 保留两位小数')
}

console.log()
console.log('=== 9. parseTranslate ===')
{
  assert.deepEqual(parseTranslate('translate(10,20)'), [10, 20])
  assert.deepEqual(parseTranslate('translate(10 20)'), [10, 20])
  assert.deepEqual(parseTranslate('translate(-5.5, 3)'), [-5.5, 3])
  assert.deepEqual(parseTranslate('translate(40)'), [40, 0])
  assert.deepEqual(parseTranslate('rotate(45)'), [0, 0])
  assert.deepEqual(parseTranslate(''), [0, 0])
  console.log('  ✅ 6 种写法都解析正确')
}

console.log()
console.log('✅ 全部通过')
