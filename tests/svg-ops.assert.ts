/** svg-ops 单测：位置读写、撤销栈。 */
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

import { getPosition, HistoryStack, setPosition } from '../src/client/svg-ops.ts'

const dom = new JSDOM('<!DOCTYPE html><body></body>')
const doc = dom.window.document

/** 造一个 SVG 元素。 */
function make(tag: string): Element {
  return doc.createElementNS('http://www.w3.org/2000/svg', tag)
}

/* ---------------- getPosition ---------------- */

{
  const rect = make('rect')
  rect.setAttribute('x', '50')
  rect.setAttribute('y', '40')
  assert.deepEqual(getPosition(rect), { x: 50, y: 40 }, 'rect 读 x/y')
}

{
  const rect = make('rect')
  assert.deepEqual(getPosition(rect), { x: 0, y: 0 }, 'rect 缺属性当 0')
}

{
  const circle = make('circle')
  circle.setAttribute('cx', '100')
  circle.setAttribute('cy', '60')
  assert.deepEqual(getPosition(circle), { x: 100, y: 60 }, 'circle 读 cx/cy')
}

{
  const ellipse = make('ellipse')
  ellipse.setAttribute('cx', '10.5')
  ellipse.setAttribute('cy', '20.5')
  assert.deepEqual(getPosition(ellipse), { x: 10.5, y: 20.5 }, 'ellipse 读 cx/cy')
}

{
  const line = make('line')
  line.setAttribute('x1', '1')
  line.setAttribute('y1', '2')
  line.setAttribute('x2', '3')
  line.setAttribute('y2', '4')
  assert.deepEqual(getPosition(line), { x: 1, y: 2, x2: 3, y2: 4 }, 'line 读四个坐标')
}

{
  const path = make('path')
  path.setAttribute('transform', 'translate(30,40)')
  assert.deepEqual(getPosition(path), { x: 30, y: 40 }, 'path 读 translate')
}

{
  const path = make('path')
  path.setAttribute('transform', 'rotate(45) translate(7,8)')
  assert.deepEqual(getPosition(path), { x: 7, y: 8 }, 'path 从混合 transform 里读 translate')
}

{
  const group = make('g')
  assert.deepEqual(getPosition(group), { x: 0, y: 0 }, 'g 没 transform 当 0')
}

/* ---------------- setPosition ---------------- */

{
  const rect = make('rect')
  setPosition(rect, { x: 10.123, y: 20.456 })
  assert.equal(rect.getAttribute('x'), '10.12', 'rect 写 x，保留两位')
  assert.equal(rect.getAttribute('y'), '20.46', 'rect 写 y，保留两位')
}

{
  const circle = make('circle')
  setPosition(circle, { x: 5, y: 6 })
  assert.equal(circle.getAttribute('cx'), '5', 'circle 写 cx')
  assert.equal(circle.getAttribute('cy'), '6', 'circle 写 cy')
}

{
  const line = make('line')
  setPosition(line, { x: 1, y: 2, x2: 3, y2: 4 })
  assert.equal(line.getAttribute('x1'), '1', 'line 写 x1')
  assert.equal(line.getAttribute('x2'), '3', 'line 写 x2')
}

{
  const path = make('path')
  path.setAttribute('transform', 'rotate(45)')
  setPosition(path, { x: 10, y: 20 })
  assert.equal(
    path.getAttribute('transform'), 'translate(10,20) rotate(45)',
    'path 写 translate，保留 rotate，translate 在前',
  )
}

{
  const path = make('path')
  path.setAttribute('transform', 'translate(5,5) scale(2)')
  setPosition(path, { x: 100, y: 200 })
  assert.equal(
    path.getAttribute('transform'), 'translate(100,200) scale(2)',
    'path 替换旧 translate，保留 scale',
  )
}

/* ---------------- HistoryStack ---------------- */

{
  /*
   * `commit()` 存的是「操作前」的状态。模拟真实流程：
   *
   *   初始状态 A
   *   → 要做操作了，commit('A')
   *   → 操作完状态变 B
   *   → 又要做操作了，commit('B')
   *   → 操作完状态变 C
   *
   *   此时 undo(当前='C') 应回到 'B'（最后一个操作前的状态）
   */
  const stack = new HistoryStack(5)
  assert.equal(stack.canUndo, false, '空栈不能撤销')
  assert.equal(stack.canRedo, false, '空栈不能重做')

  stack.commit('A')
  stack.commit('B')
  assert.equal(stack.canUndo, true, '有记录能撤销')

  assert.equal(stack.undo('C'), 'B', '撤销回到最后一个操作前的状态 B')
  assert.equal(stack.canRedo, true, '撤销后能重做')
  assert.equal(stack.undo('B'), 'A', '再撤销一步回到 A')
  assert.equal(stack.redo('A'), 'B', '重做回到 B')
  assert.equal(stack.redo('B'), 'C', '再重做回到 C')
}

{
  /* 同一个快照连续 commit 两次，栈里只留一个 —— 避免「点一下没动」也占历史 */
  const stack = new HistoryStack(5)
  stack.commit('A')
  stack.commit('A')
  assert.equal(stack.undo('A'), 'A', '重复 commit 只记一次，撤销仍返回 A')
  assert.equal(stack.canUndo, false, '重复 commit 只占一格')
}

{
  /* 限长 3：push 4 个后最早的被挤掉 */
  const stack = new HistoryStack(3)
  stack.commit('A')
  stack.commit('B')
  stack.commit('C')
  stack.commit('D')
  assert.equal(stack.undo('E'), 'D', '撤销到 D')
  assert.equal(stack.undo('D'), 'C', '撤销到 C')
  assert.equal(stack.undo('C'), 'B', '撤销到 B')
  assert.equal(stack.undo('B'), undefined, 'A 已被挤出，不能再撤')
}

{
  const stack = new HistoryStack(5)
  stack.commit('A')
  stack.undo('B')
  stack.commit('C')
  assert.equal(stack.canRedo, false, 'commit 后 redo 分支被清空')
}

{
  const stack = new HistoryStack(5)
  stack.commit('A')
  stack.clear()
  assert.equal(stack.canUndo, false, 'clear 清空')
  assert.equal(stack.canRedo, false, 'clear 清空 redo')
}

console.log('✓ svg-ops：位置读写 8 项、写位置 5 项、撤销栈 6 项，全部通过')
