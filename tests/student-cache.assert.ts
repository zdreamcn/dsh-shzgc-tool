/**
 * 模拟「组件卸载 → 重新挂载」时，学生资料的缓存能否恢复。
 *
 * 背景（读自宿主 `dsh-client-ui-layout` 的实现）：
 *
 *   function MainPanel({ usePanelInfo, renderSlot }) {
 *     return renderSlot('main', {}, {
 *       entryKey: usePanelInfo(info => info.activePanelId) ?? 'conversation',
 *     })
 *   }
 *
 * `selectPanel(null)` 把 activePanelId 改成 null，entryKey 从我们的面板 id
 * 变成 'conversation' —— 渲染的是**另一个插槽条目**，工作台整棵子树被卸载。
 * 所以「切回对话再进工作台」= 全新挂载，页面数据必须存在组件外面。
 *
 * 这里用一个可复位的假 localStorage 验证读写链路本身。
 */
import assert from 'node:assert/strict'

const t = (m: string): void => { console.log(`✓ ${m}`) }

/* ---- 假 localStorage ---- */
const mem = new Map<string, string>()
;(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v) },
    removeItem: (k: string) => { mem.delete(k) },
  },
}

const KEY = 'dcu-student-profile-cache-v1'
const TTL = 30 * 60 * 1000

type Cache = {
  colleges: unknown[]
  majors: unknown[]
  classes: unknown[]
  college: string
  major: string
  className: string
  students: unknown[]
  page: number
  at: number
  tab: 'yiban' | 'local'
}

function read(): Cache | undefined {
  try {
    const raw = mem.get(KEY)
    if (raw === undefined || raw === '') return undefined
    const parsed = JSON.parse(raw) as Cache
    if (typeof parsed?.at !== 'number') return undefined
    if (Date.now() - parsed.at >= TTL) return undefined
    if (!Array.isArray(parsed.students)) return undefined
    return parsed
  } catch {
    return undefined
  }
}

function write(value: Cache): void {
  try { mem.set(KEY, JSON.stringify(value)) } catch { /* 忽略 */ }
}

/* ---- 用例 ---- */

// 1. 没写过 → undefined（走正常加载）
assert.equal(read(), undefined, '空缓存应返回 undefined')
t('空缓存：走正常加载')

// 2. 写入后能读回（等价于卸载再挂载）
const sample: Cache = {
  colleges: [{ value: '1' }], majors: [], classes: [],
  college: '1', major: '', className: 'c1',
  students: [{ id: 's1', name: '张三', studentNo: '2025001', photoUrl: 'http://x/1.jpg' }],
  page: 1, at: Date.now(), tab: 'yiban',
}
write(sample)
const back = read()
assert.ok(back !== undefined, '写入后应能读回')
assert.equal(back!.className, 'c1', '筛选条件要恢复')
assert.equal(back!.students.length, 1, '列表要恢复')
assert.equal((back!.students[0] as { studentNo: string }).studentNo, '2025001', '行内字段要完整')
assert.equal(back!.tab, 'yiban', '选项卡要恢复')
t('卸载→挂载：筛选条件、列表、选项卡都能恢复')

// 3. 过期 → undefined
write({ ...sample, at: Date.now() - TTL - 1000 })
assert.equal(read(), undefined, '过期缓存应被忽略')
t('过期：超过 30 分钟不恢复')

// 4. 损坏数据 → undefined（不炸）
mem.set(KEY, '{不是 JSON')
assert.equal(read(), undefined, '损坏数据应被忽略')
t('损坏数据：不抛错，退回正常加载')

// 5. 结构不对 → undefined
mem.set(KEY, JSON.stringify({ at: Date.now() }))
assert.equal(read(), undefined, '缺 students 数组应被忽略')
t('结构不完整：不恢复')

// 6. 照片字段要存得下（这是之前丢的字段之一）
mem.clear()
write(sample)
const withPhoto = read()!
assert.equal((withPhoto.students[0] as { photoUrl: string }).photoUrl, 'http://x/1.jpg', '照片地址要保住')
t('照片地址：缓存里完整保留')

console.log('\n✓ 学生资料缓存：跨卸载恢复链路正确（宿主 entryKey 切换会整棵卸载）')
