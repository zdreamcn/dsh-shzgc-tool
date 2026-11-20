/**
 * 电信通讯 vCard 导出的格式断言。
 *
 * ## 为什么要有这份断言
 *
 * vCard 的「正确格式」不是一份标准说了算 —— 要看**手机能不能导入**。
 * 这一路踩了很多坑，每次都以为改好了，换个机型又不行：
 *
 *     ① X-LABEL 标注号码  → 安卓部分机型整条联系人丢掉
 *     ② 折行（75 字节续行）→ 安卓解析失败
 *     ③ NOTE 里混「电话无」→ 混合号码的学生导不进
 *     ④ vCard 3.0 + BOM   → **iOS 直接拒绝整个文件**
 *
 * 最后能同时进安卓和 iOS 的只有：**vCard 2.1 + 无 BOM + 不折行 + 留空**。
 *
 * 这份断言把结论锁死，免得以后有人「优化」回 3.0 又炸一次。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildVcf, classPrefix, studentsToContacts } from '../src/telecom-vcf.ts'

const source = readFileSync(new URL('../src/telecom-vcf.ts', import.meta.url), 'utf8')

/* ---------------- 生成样本 ---------------- */

const { contacts } = studentsToContacts([
  {
    name: '李司桐宇',
    className: '大数据高25-1班',
    phone: '18160598597',
    guardianPhone: '13325591225',
    motherPhone: '13325591225',
  },
  {
    name: '张豪',
    className: '大数据高25-1班',
    phone: '17609010758',
  },
])

const vcf = buildVcf(contacts)
const bytes = new TextEncoder().encode(vcf)

/* ---------------- 必须先说的是 2.1 ---------------- */

assert.match(vcf, /^BEGIN:VCARD\r\n/, '必须以 BEGIN:VCARD 开头（不能有任何前缀）')
assert.match(vcf, /\r\nVERSION:2\.1\r\n/, '必须是 vCard 2.1')

assert.ok(
  !vcf.includes('VERSION:3.0'),
  '不能再写 3.0 —— 和 BOM 一起用会让 iOS 拒绝整个文件',
)

/* ---------------- 绝不能有 BOM ---------------- */

assert.ok(
  !(bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF),
  '不能有 UTF-8 BOM —— iOS 会把 BOM 当成字段名的一部分，'
  + '第一行变成 \\uFEFFBEGIN:VCARD 就认不出来了',
)

assert.equal(bytes[0], 0x42, '首字节必须是 "B"（0x42），不是 BOM 的 0xEF')

/* ---------------- 编码声明 ---------------- */

assert.match(vcf, /N;CHARSET=UTF-8:/, 'N 字段要标 CHARSET=UTF-8')
assert.match(vcf, /FN;CHARSET=UTF-8:/, 'FN 字段要标 CHARSET=UTF-8')
assert.match(vcf, /NOTE;CHARSET=UTF-8:/, 'NOTE 字段要标 CHARSET=UTF-8')

/*
 * 2.1 时代没有默认 UTF-8 的约定，不标 CHARSET 有些实现会按 Latin-1
 * 解成乱码。这一条不能省。
 */
assert.ok(
  !/^N:/m.test(vcf),
  'N 字段不能是裸的 `N:`（2.1 要带 CHARSET）',
)

/* ---------------- 电话语法 ---------------- */

assert.match(vcf, /TEL;CELL:18160598597/, 'TEL 要用 2.1 语法 `TEL;CELL:`')

assert.ok(
  !vcf.includes('TEL;TYPE='),
  '不能写 `TEL;TYPE=CELL:` —— 那是 3.0 的语法',
)

assert.ok(
  !vcf.includes('X-LABEL'),
  '不能用 X-LABEL 标注号码 —— 安卓部分机型解析不了这一行，'
  + '会把整条联系人都丢掉',
)

/* ---------------- 备注：没填的留空 ---------------- */

assert.match(
  vcf,
  /NOTE;CHARSET=UTF-8:监护人：13325591225；爸：；妈：13325591225；/,
  '没填的家长电话要留空（`爸：；`）',
)

assert.ok(
  !vcf.includes('电话无'),
  '不能写「电话无」—— 实测三个号码「有的填了有的没填」这种混合情况，'
  + '写「电话无」会导致该学生导不进某些安卓机',
)

assert.ok(
  vcf.includes('NOTE;CHARSET=UTF-8:监护人：；爸：；妈：；'),
  '三个家长号码全空的，备注是三个空值',
)

/* ---------------- 不能折行 ---------------- */

const lines = vcf.split('\r\n').filter(line => line !== '')

for (const line of lines) {
  const length = new TextEncoder().encode(line).length
  assert.ok(
    length <= 1000,
    `单行不能太长（实际 ${length} 字节）：${line.slice(0, 40)}`,
  )
}

/*
 * vCard 标准要求 75 字节折行、续行以空格开头。
 * 但**很多安卓机的通讯录导入不认续行**，遇到就解析失败。
 * 所以本模块把阈值放到 1000，实际永远不折。
 */
assert.ok(
  !lines.some(line => line.startsWith(' ') && line.trim() !== ''),
  '不能有折行续行（以空格开头的行）',
)

/* ---------------- 换行符 ---------------- */

assert.ok(vcf.includes('\r\n'), '必须用 CRLF 换行')
assert.ok(!/[^\r]\n/.test(vcf), '不能有裸 LF —— 有些解析器只认 CRLF')

/* ---------------- 结构完整性 ---------------- */

const beginCount = (vcf.match(/BEGIN:VCARD/g) ?? []).length
const endCount = (vcf.match(/END:VCARD/g) ?? []).length
const versionCount = (vcf.match(/VERSION:2\.1/g) ?? []).length

assert.equal(beginCount, 2, '两个联系人 → 两个 BEGIN:VCARD')
assert.equal(endCount, 2, '两个联系人 → 两个 END:VCARD')
assert.equal(versionCount, 2, '每条都要有 VERSION')

/* ---------------- 班级前缀 ---------------- */

assert.equal(classPrefix('大数据高25-1班'), '大251', '前缀 = 第一个字 + 所有数字')
assert.equal(classPrefix('网络五22班'), '网22', '前缀 = 第一个字 + 所有数字')
assert.equal(classPrefix('智能高26-2班'), '智262', '前缀 = 第一个字 + 所有数字')
assert.equal(classPrefix(''), '无班级', '没班级时用「无班级」')

assert.match(vcf, /FN;CHARSET=UTF-8:大251李司桐宇/, '名字要带班级前缀')

/* ---------------- 没电话的学生也要导出 ---------------- */

const noPhone = studentsToContacts([
  { name: '李司桐宇', className: '大数据高25-1班' },
])
assert.equal(noPhone.contacts.length, 1, '没电话的学生也要生成联系人')
assert.equal(noPhone.skipped, 0, '不该被跳过')

const noPhoneVcf = buildVcf(noPhone.contacts)
assert.ok(
  !noPhoneVcf.includes('TEL'),
  '没电话就不写 TEL 行（空 TEL 会变成空记录）',
)

/* ---------------- 关键行为必须在源码里留注释 ---------------- */

assert.match(
  source,
  /不加 BOM|不能有 BOM|不加.*BOM/,
  '源码里要说明「为什么不能加 BOM」—— 否则以后有人会「优化」掉',
)

assert.match(
  source,
  /折行|foldLine/,
  '源码里要保留折行相关的说明',
)

console.log('✓ 电信通讯 vCard 格式：vCard 2.1、无 BOM、不折行、留空，全部符合')
