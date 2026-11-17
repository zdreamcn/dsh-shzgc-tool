/**
 * 字典管理删除 + 下拉框全部来自云端（需求）。
 *
 * ## 需求原文
 *
 *   「学生资料的『本地自建数据』，字典管理整个功能去掉，
 *     新增、筛选的下拉框来自云端」
 *
 *   ① 民族、入学年级上云（A）
 *   ② 字典只能在数据库里改（A）
 *   ③ 采集功能一起删掉（A）
 *   ④ 改名「小石工云端数据」
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const exists = (p: string): boolean => existsSync(new URL(`../src/${p}`, import.meta.url))

const index = read('index.ts')
const view = read('client/StudentProfileView.tsx')
const locales = read('client/locales.ts')

// ① 字典管理整个功能删掉
assert.equal(exists('client/DictManager.tsx'), false, 'DictManager.tsx 应已删除')
assert.equal(exists('client/CollectPreviewDialog.tsx'), false, '采集预览框应已删除')
/* 只查「引用/渲染」，注释里提到文件名是正常的（解释类型搬到哪了） */
assert.doesNotMatch(view, /import .*DictManager/, '界面不再 import 字典管理')
assert.doesNotMatch(view, /<DictManager/, '界面不再渲染字典管理')
assert.doesNotMatch(view, /data-dcu-sp-dict-open/, '「字典管理」按钮已移除')
assert.doesNotMatch(index, /mode === 'dict-add'/, 'dict-add 路由已删除')
assert.doesNotMatch(index, /mode === 'dict-remove'/, 'dict-remove 路由已删除')
assert.doesNotMatch(index, /mode === 'node-add'/, 'node-add 路由已删除')
assert.doesNotMatch(index, /mode === 'node-remove'/, 'node-remove 路由已删除')
t('字典管理：组件、按钮、四个增删路由全部删除')

// ② 采集功能删掉
assert.doesNotMatch(index, /mode === 'node-collect-preview'/, '采集预览路由已删除')
assert.doesNotMatch(index, /mode === 'node-collect-apply'/, '采集应用路由已删除')
assert.doesNotMatch(index, /mode === 'student-sync-owner'/, '归属同步路由已删除')
assert.doesNotMatch(view, /collectNodes|confirmCollect|setCollectPreview/, '界面不再有采集逻辑')
t('采集：预览、应用、归属同步全部删除')

// ③ 民族/入学年级上云
assert.match(index, /cloudListDictValues\(\)/, '扁平字典从云端读')
assert.doesNotMatch(index, /listAllDicts\(localStoreDb\)/, '不再读本机扁平字典')
t('字典来源：民族/入学年级也上云')

// ④ 改名为「小石工云端数据」
// 键名也一并统一：数据早就不在本机了，键名再叫 tabLocal 只会误导后来的人。
assert.match(locales, /'student\.tabCloud': '小石工云端数据'/, '标签已改名')
assert.doesNotMatch(locales, /'student\.tabCloud': '本地自建数据'/, '旧名字已去掉')
assert.doesNotMatch(locales, /'student\.tabLocal'/, '键名不得再叫 tabLocal（数据在云端）')
t('改名：本地自建数据 → 小石工云端数据（键名 tabLocal → tabCloud）')

// ⑤ 后端有扁平字典表和接口
const schema = readFileSync(new URL('../../shzgc-server/schema.sql', import.meta.url), 'utf8')
assert.match(schema, /CREATE TABLE dict_value/, 'dict_value 表已建')
const dicts = readFileSync(new URL('../../shzgc-server/app/api/dicts.py', import.meta.url), 'utf8')
assert.match(dicts, /@router\.get\('\/values'\)/, 'GET /api/dict/values 已加')
assert.match(dicts, /@router\.post\('\/values'\)/, 'POST /api/dict/values 已加')
t('后端：dict_value 表 + 值列表读写接口')

console.log('\n✓ 字典管理已删除，下拉框全部来自云端，民族/年级上云，改名完成')
