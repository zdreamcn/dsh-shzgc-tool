/**
 * 照片按身份证号命名（需求）。
 *
 * 三条规则：
 *   ① 上传时文件名 = 身份证号
 *   ② 改身份证号 → 照片跟着改名
 *   ③ 删学生 → 照片文件一起删
 *
 * 附带：换图片格式（png→jpg）时旧扩展名的文件要清掉，
 * 否则硬盘上会同时留 xxx.png 和 xxx.jpg。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../../shzgc-server/app/api/${p}`, import.meta.url), 'utf8')

const photos = read('photos.py')
const students = read('students.py')

// ① 文件名用身份证号
assert.match(photos, /key = f'\{student\.id_card or student_id\}\{ext\}'/,
  '上传时按身份证号命名（身份证为空才退回 id）')
t('上传：文件名 = 身份证号.png')

// 换格式时清旧文件
assert.match(photos, /if student\.photo and student\.photo != key:/,
  '扩展名变了要删旧文件')
assert.match(photos, /old_path\.unlink\(missing_ok=True\)/, '删除旧文件')
t('换格式：png→jpg 时旧 .png 会清掉')

// ② 改身份证号时照片改名
assert.match(students, /def _rename_photo_for_new_id_card/, '有改名函数')
assert.match(students, /if 'id_card' in user_fields and before\.get\('id_card'\) != student\.id_card and student\.photo:/,
  '只在身份证号真的变了才改名')
assert.match(students, /new_key = f'\{student\.id_card\}\{suffix\}'/, '新名字用新身份证号')
assert.match(students, /old_path\.replace\(new_path\)/, '真正的文件改名')
assert.match(students, /student\.photo = new_key/, '数据库里的 photo 字段同步更新')
t('改身份证：照片文件跟着改名，数据库同步')

// 改名的注释里要说明「失败不影响保存」
assert.match(students, /失败不影响保存/, '改名失败不该回滚整个保存')

// ③ 删学生时删照片
assert.match(students, /photo_key = student\.photo/, '删除前记下照片名')
assert.match(students, /def _remove_photo_file/, '有删除文件的函数')
assert.match(students, /db\.commit\(\)[\s\S]{0,200}_remove_photo_file\(photo_key\)/,
  '先提交数据库再删文件（反了会丢照片）')
t('删学生：数据库提交后再删照片文件')

// 迁移脚本存在且默认只预览
const migrate = readFileSync(
  new URL('../../shzgc-server/scripts/migrate_photos.py', import.meta.url), 'utf8')
assert.match(migrate, /--dry-run|只看不改/, '默认只预览')
assert.match(migrate, /--apply/, '要显式 --apply 才执行')
assert.match(migrate, /if new_path\.exists\(\):/, '目标已存在时不覆盖')
t('迁移脚本：默认预览，--apply 才改，不覆盖已有文件')

console.log('\n✓ 照片：按身份证号命名、改身份证自动改名、删学生删文件、存量可迁移')
