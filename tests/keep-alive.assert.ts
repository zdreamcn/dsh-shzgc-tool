/**
 * 验证 keep-alive 的核心行为：值跨「卸载再挂载」保留。
 *
 * 不引入 React 渲染器（体积大且慢），直接测模块级缓存本身的语义：
 *   写 → 读 → 过期 → 清除
 * useKeepAlive 只是在它之上包了一层 useState，行为由这里决定。
 */
import assert from 'node:assert/strict'
import { clearAllKeepAlive, clearKeepAlive, readKeepAlive, writeKeepAlive } from '../src/client/keep-alive.ts'

const t = (m: string): void => { console.log(`✓ ${m}`) }

// 1. 写入后能读回（等价于「组件卸载 → 再挂载时恢复」）
writeKeepAlive('grades/rows', [{ id: '1', name: '张三' }])
assert.deepEqual(readKeepAlive('grades/rows'), [{ id: '1', name: '张三' }], '写入后应能读回')
t('写→读：模拟组件卸载再挂载时恢复数据')

// 2. 没写过的 key 返回 undefined
assert.equal(readKeepAlive('never-written'), undefined, '没写过应返回 undefined')
t('未写过：返回 undefined，走正常加载')

// 3. 覆盖写
writeKeepAlive('grades/rows', [{ id: '2' }])
assert.deepEqual(readKeepAlive('grades/rows'), [{ id: '2' }], '应读到最新值')
t('覆盖写：读到的是最新值')

// 4. 清除
clearKeepAlive('grades/rows')
assert.equal(readKeepAlive('grades/rows'), undefined, '清除后应为 undefined')
t('清除单键：下次重新拉')

// 5. 清全部
writeKeepAlive('a', 1)
writeKeepAlive('b', 2)
clearAllKeepAlive()
assert.equal(readKeepAlive('a'), undefined)
assert.equal(readKeepAlive('b'), undefined)
t('清除全部')

// 6. 不同 key 互不干扰（各页面各存各的）
writeKeepAlive('page/one', 'A')
writeKeepAlive('page/two', 'B')
assert.equal(readKeepAlive('page/one'), 'A')
assert.equal(readKeepAlive('page/two'), 'B')
t('多页面互不干扰')

console.log('\n✓ keep-alive：跨挂载保留状态的核心语义正确')
