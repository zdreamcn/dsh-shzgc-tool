/**
 * 唯一性约束（需求）。
 *
 * ## 需求
 *
 * 学号、身份证号、本人联系方式、微信号、QQ号、抖音号、小红书、考生号、
 * 通知书编号、本人社保卡/银行卡号 —— 这 10 个字段**不可重复**，
 * 重复时点保存要给具体提示。
 *
 * ## 两个容易做错的地方
 *
 * ### 一、空值不能互相冲突
 *
 * 如果用普通唯一索引，空字符串会被当成一个值 —— **第二个没填微信的学生
 * 就存不进去了**。所以用**部分索引**（`WHERE 列 <> ''`），只约束非空值。
 *
 * ### 二、编辑时要排除自己
 *
 * 改一条记录时，它自己的学号本来就在库里。不排除的话「只改个姓名」
 * 也会报「学号已被使用」，让人没法编辑。
 *
 * ## 为什么应用层还要再查一次
 *
 * 数据库唯一索引报的是 `UNIQUE constraint failed: student.studentNo`，
 * 用户看不懂是哪一列、跟谁重复。应用层先查一遍，能说出
 * 「学号「2025001」已被 张三（学号 2025001）使用」。
 * 索引仍然保留，作为并发和绕过应用时的最后一道防线。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const schema = read('local-student-schema.ts')
const store = read('local-store.ts')
const db = read('local-db.ts')

// ① 正好这 10 个字段标了唯一
const uniqueKeys = [...schema.matchAll(/\{ key: '(\w+)'[^}]*unique: true/g)].map(m => m[1])
assert.deepEqual(
  uniqueKeys.sort(),
  ['bankCard', 'douyin', 'examNo', 'idCard', 'noticeNo', 'phone', 'qq', 'studentNo', 'wechat', 'xiaohongshu'].sort(),
  `唯一字段应正好是需求列的 10 个，实际：${uniqueKeys.join(',')}`,
)
t(`唯一字段：${uniqueKeys.length} 个（学号/身份证/电话/微信/QQ/抖音/小红书/考生号/通知书/银行卡）`)

// ② 数据库层：部分索引（不是普通唯一索引）
assert.match(db, /CREATE UNIQUE INDEX IF NOT EXISTS uniq_\$\{field\.key\}/, '要建唯一索引')
assert.match(db, /WHERE \$\{field\.key\} <> ''/, '必须是部分索引 —— 否则空值会互相冲突')
assert.match(db, /if \(field\.unique !== true\) continue/, '只为标记了 unique 的字段建索引')
t('数据库：部分唯一索引（只约束非空值），空值可多条共存')

// ③ 应用层给出可读提示
assert.match(store, /function checkUnique\(/, '要有应用层唯一性检查')
assert.match(store, /export function checkUniqueFields/, '要能一次查出所有冲突字段')
assert.match(store, /已被 \$\{who\}\$\{no\} 使用/, '提示要说清「跟谁重复了」')
assert.match(store, /AND id <> \?/, '编辑时必须排除自己')
t('应用层：提示「XX 已被 张三（学号 xxx）使用」，编辑时排除自己')

// ④ add / update 都要查
const addBlock = store.slice(store.indexOf('export function addStudent'), store.indexOf('export function addStudent') + 1400)
assert.match(addBlock, /checkUniqueFields\(db, fields\)/, '新增要查唯一性')
const updBlock = store.slice(store.indexOf('export function updateStudent'), store.indexOf('export function updateStudent') + 1600)
assert.match(updBlock, /checkUniqueFields\(db, merged, id\)/, '更新要查唯一性并排除自己')
t('新增和编辑都做唯一性检查')

// ⑤ 唯一性错误要随 fieldErrors 返回，界面才能定位到字段
assert.match(store, /return \{ error: `\$\{firstUnique\}。`, fieldErrors: uniqueErrors \}/, '唯一性错误要带字段定位')
t('错误定位：重复时能具体指出是哪个字段，界面标在对应输入框下')

console.log('\n✓ 唯一性约束：10 个字段不重复、空值不冲突、编辑排除自己、提示可读')
