/**
 * 失焦即时校验（需求）。
 *
 * ## 需求
 *
 * 「输入过程中，当输入框失去焦点的时候，就应该自动判断，然后在输入框下方
 * 显示错误提示，而不是点击保存的时候」。
 *
 * ## 设计
 *
 * 规则全部写在 `local-student-schema.ts` 的 `pattern` / `patternHint` /
 * `extraCheck` 里，前端 `field-check.ts` 和后端 `local-store.ts` **共用同一份**。
 *
 * 这样保证：
 *   - 失焦时给的提示，和点保存时报的错**完全一致**
 *   - 加字段只改一处，不会出现「界面放行、后端拒绝」
 *
 * 校验放前端做（不发请求）：规则是纯字符串判断，失焦发请求会让输入发顿，
 * 断网还会失效。后端仍然要校验（前端可绕过），前端只是「提前告知」。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkField } from '../src/client/field-check.ts'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

// ---- 一、规则本身（逐条对照需求给的清单） ----

const cases: [string, string, string, boolean][] = [
  // [说明, 字段, 值, 是否应通过]
  ['学号 纯数字通过', 'studentNo', '2025001', true],
  ['学号 字母数字通过', 'studentNo', 'abc123', true],
  ['学号 带横线拒绝', 'studentNo', '2025-001', false],
  ['学号 空拒绝', 'studentNo', '', false],

  ['姓名 两汉字通过', 'name', '张三', true],
  ['姓名 带间隔符通过', 'name', '阿依古丽·买买提', true],
  ['姓名 单字拒绝', 'name', '张', false],
  ['姓名 含字母拒绝', 'name', '张三abc', false],

  ['曾用名 空通过（可留空）', 'formerName', '', true],
  ['曾用名 单字拒绝', 'formerName', '李', false],

  ['身份证 18位通过', 'idCard', '650102200501011234', true],
  ['身份证 末位X通过', 'idCard', '65010220050101123X', true],
  ['身份证 17位拒绝', 'idCard', '65010220050101123', false],

  ['手机号 138通过', 'phone', '13800138000', true],
  ['手机号 199通过', 'phone', '19912345678', true],
  ['手机号 第二位2拒绝', 'phone', '12345678901', false],

  ['微信 字母开头通过', 'wechat', 'wxid_abc123', true],
  ['微信 数字开头拒绝', 'wechat', '1abcde', false],
  ['微信 空通过', 'wechat', '', true],

  ['QQ 5位通过', 'qq', '12345', true],
  ['QQ 0开头拒绝', 'qq', '01234', false],

  ['抖音 小写通过', 'douyin', 'abc_123', true],
  ['抖音 大写拒绝', 'douyin', 'ABC123', false],

  ['小红书 6位通过', 'xiaohongshu', 'abc_123', true],
  ['小红书 5位拒绝', 'xiaohongshu', 'abc12', false],

  ['中学校名 4汉字以上通过', 'middleSchool', '乌鲁木齐市第一中学', true],
  ['中学校名 2字拒绝', 'middleSchool', '一中', false],

  ['入学分数 整数通过', 'enrollScore', '432', true],
  ['入学分数 浮点通过', 'enrollScore', '432.5', true],
  ['入学分数 非数字拒绝', 'enrollScore', 'abc', false],

  ['考生号 字母数字通过', 'examNo', '2565010215000A', true],
  ['考生号 带横线拒绝', 'examNo', '2565-01', false],

  ['派出所 含分局通过', 'policeStation', '天山区公安分局xx派出所', true],
  ['派出所 不含关键词拒绝', 'policeStation', '某某路1号', false],

  ['银行卡 19位通过', 'bankCard', '6222021234567890123', true],
  ['银行卡 16位通过', 'bankCard', '6222021234567890', true],
  ['银行卡 3位拒绝', 'bankCard', '123', false],

  ['行号 12位通过', 'bankNo', '102100099996', true],
  ['行号 11位拒绝', 'bankNo', '10210009999', false],

  ['开户行 6汉字通过', 'bankName', '中国工商银行', true],
  ['开户行 2字拒绝', 'bankName', '工商', false],

  ['政治面貌 空通过（可留空）', 'political', '', true],
  ['备注 空通过', 'note', '', true],
]

let bad = 0
for (const [desc, key, value, shouldPass] of cases) {
  const issue = checkField(key, value)
  const passed = issue === undefined
  if (passed !== shouldPass) {
    console.log(`  ✗ ${desc}：期望${shouldPass ? '通过' : '拒绝'}，实际${passed ? '通过' : `拒绝(${issue?.message})`}`)
    bad += 1
  }
}
assert.equal(bad, 0, `${bad} 条规则与需求不符`)
t(`${cases.length} 条字段规则核对通过（逐条对照需求清单）`)

// ---- 二、失焦即校验的接线 ----

const form = read('client/StudentFormPanel.tsx')
const view = read('client/StudentProfileView.tsx')

// 表单要在失焦时回调上层
assert.match(form, /onBlurField: \(key: StudentFieldKey, value: string\) => void/, '表单要接收失焦校验回调')
const blurCount = (form.match(/onBlur=/g) ?? []).length
assert.ok(blurCount >= 6, `至少要有 6 处 onBlur 接线（实际 ${blurCount}）`)
t(`失焦接线：${blurCount} 个控件都挂了 onBlur（input/select/date/textarea/ComboSelect）`)

// 上层收到后立刻写进 fieldErrors
assert.match(view, /onBlurField=\{\(key, value\) => \{/, '页面要实现 onBlurField')
/*
 * 校验用的是**清理过空格**的值。
 *
 * 空格清理本身在 StudentFormPanel 里做（那里能把清理后的值回写到输入框），
 * 页面这边只负责拿清理后的值去校验 —— 否则「  张三  」会因首尾空格
 * 被判不合格，而数据本身是好的。
 */
assert.match(view, /const issue = checkField\(key, cleanFieldValue\(key, value\)\)/,
  '失焦校验要用清理后的值')
assert.match(view, /next\[key\] = issue\.message/, '有错就把提示写进 fieldErrors')
assert.match(view, /if \(issue === undefined\) delete next\[key\]/, '改对之后要把提示删掉')
t('失焦校验：错误立刻显示在输入框下，改对后立刻消失')

// ---- 三、前后端共用同一份规则 ----

const check = read('client/field-check.ts')
assert.match(check, /import \{ STUDENT_FIELD_BY_KEY/, '前端校验要读 schema')
assert.match(check, /field\.pattern\.test\(value\)/, '前端校验用 schema 里的 pattern')
const store = read('local-store.ts')
assert.match(store, /field\.pattern\.test\(value\)/, '后端校验也用同一份 pattern')
assert.match(store, /field\.extraCheck/, '后端也跑 extraCheck')
t('前后端同源：都用 schema 里的 pattern/extraCheck，提示不会打架')

// 校验不发请求（纯前端判断）
assert.doesNotMatch(check, /fetch\(/, '失焦校验不能发请求，否则输入会发顿')
t('性能：失焦校验纯前端判断，不发请求')

// ---- 四、保存前必须再全量校验一遍 ----
//
// 只靠 onBlur 是不够的：用户直接点保存时，最后一个输入框可能还有焦点，
// 从没触发过失焦，它的错误就没被记录下来 —— 那样脏数据会直接进库。
// 所以 save() 里要**重新算一遍所有字段**，有错就拦下，一个请求都不发。
assert.match(view, /const localErrors: Record<string, string> = \{\}/, '保存前要有前端全量校验')
assert.match(view, /for \(const field of STUDENT_FIELDS\) \{/, '要遍历全部字段重算')
assert.match(view, /if \(Object\.keys\(localErrors\)\.length > 0\) \{/, '有错要拦下')
// 拦下之后必须在发请求之前返回
const saveStart = view.indexOf('const save = async')
const saveBody = view.slice(saveStart, saveStart + 2600)
const guardIndex = saveBody.indexOf('if (Object.keys(localErrors).length > 0)')
const requestIndex = saveBody.indexOf('await addLocalStudent')
assert.ok(guardIndex > 0 && requestIndex > guardIndex, '全量校验必须在发请求之前')
t('保存前全量校验：不依赖失焦状态，有错就拦下不发请求')

// ---- 五、校区必须能取到值 ----
//
// 出过的问题：schema 写的是 dictCategory: 'campus'（读扁平字典表），
// 但字典管理界面早把校区改成层级节点了 —— 用户在 node 表里加，
// 表单却去 dict 表里读，下拉永远是空的。
/*
 * 校区的预置位置变过：字典从数据库搬到 data/dict.json 之后，
 * 「本校区」是在 local-dict-store.ts 的 buildSeed 里生成的
 *（从内置的 school-tree.json 读）。
 */
const schema2 = read('local-student-schema.ts')
assert.match(schema2, /key: 'campus'[^}]*nodeKind: 'campus'/, '校区要读层级节点表')
assert.doesNotMatch(schema2, /key: 'campus'[^}]*dictCategory/, '校区不能再读扁平字典')
const dictStore = read('local-dict-store.ts')
assert.match(dictStore, /newNode\('campus', campusName/, '字典初始化时要预置校区')
assert.match(dictStore, /SCHOOL_TREE/, '校区来自内置学校树')
t('校区：读层级节点，initialize 时从内置学校树预置')

console.log('\n✓ 失焦即时校验：规则齐全、接线到位、前后端同源、保存前兜底、校区有值')
