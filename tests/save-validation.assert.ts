/**
 * 保存校验的界面反馈（需求）。
 *
 * ## 两件事
 *
 * 1. **保存失败要弹框**，说明到底哪里不对（不能只闪一下或者静默失败）
 * 2. **输入框下面要有文字提示**，指出这个字段具体哪里不合规
 *
 * ## 为什么要逐字段返回
 *
 * 原来的 `validateRecord` 只回**第一条**错误。用户改完第一条再点保存，
 * 又冒出第二条 —— 来回试很挫败。现在用 `validateFields` 一次算全部，
 * 界面能同时标红所有出错的字段。
 *
 * ## 为什么要「在哪个选项卡」
 *
 * 71 个字段分 7 个选项卡，只说「学号未填写」用户还得自己翻页找。
 * 汇总框里带上选项卡名，点开就知道去哪一页改。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const store = read('local-store.ts')
const index = read('index.ts')
const source = read('client/student-source.ts')
const view = read('client/StudentProfileView.tsx')
const form = read('client/StudentFormPanel.tsx')

// ① Host：逐字段校验
assert.match(store, /export function validateFields/, '要有逐字段校验函数')
assert.match(
  store,
  /const errors: Record<string, string> = \{\}/,
  '校验结果按字段收集，不是只留第一条',
)
// 必填判断集中在 requiredError 里（validateFields 和前端都复用）
assert.match(store, /export function requiredError/, '要有必填判断函数')
assert.match(store, /return `\$\{field\.label\}未填写`/, '必填缺失要指出字段名')
// add/update 都要带 fieldErrors 回去
assert.match(store, /\{ error: string; fieldErrors\?: Record<string, string> \}/, 'add/update 要能返回字段级错误')
t('Host 校验：一次算出所有字段的错误，并随结果返回')

// 新增：规则写在 schema 里，前后端共用同一份
const schema = read('local-student-schema.ts')
assert.match(schema, /pattern\?: RegExp/, 'schema 要能声明正则')
assert.match(schema, /patternHint\?: string/, '正则不匹配时要有可读提示')
assert.match(schema, /extraCheck\?: \(value: string\) => string \| undefined/, '要有额外检查（正则表达不了的）')
t('规则集中：pattern / patternHint / extraCheck 都写在 schema 里')

// ② Host 路由把 fieldErrors 下发
assert.ok(
  (index.match(/fieldErrors: result\.fieldErrors/g) ?? []).length >= 2,
  'add 和 update 两条路由都要下发 fieldErrors',
)
t('Host 路由：add / update 都把 fieldErrors 回给前端')

// ③ 前端：专用错误类型，不丢掉 fieldErrors
assert.match(source, /export class LocalFieldError extends Error/, '要有字段级错误类型')
assert.match(source, /payload\.fieldErrors \?\? \{\}/, '400 时要把 fieldErrors 带出来')
t('前端：400 响应解析成 LocalFieldError，保留字段级信息')

// ④ 保存失败弹框
assert.match(view, /data-dcu-sp-savefail/, '要有保存失败弹框')
assert.match(view, /setSaveFailure\(\{/, '保存失败时要弹框')
assert.match(view, /在「\{item\.tab\}」/, '汇总里要标出字段所属选项卡')
assert.match(view, /item\.label/, '汇总里要列出字段名')
t('保存失败：弹框列出每条问题，并标出在哪个选项卡')

// ⑤ 输入框下的内联提示
assert.match(form, /fieldErrors: Record<string, string>/, '表单要接收字段级错误')
assert.match(form, /const errorFor = fieldErrors\[field\.key\] \?\? ''/, '按当前字段取错误')
assert.match(form, /data-dcu-stf-err=\{field\.key\}/, '错误要渲染在对应字段下')
// 错误文字的颜色随视觉调整变过（#c0392b → #d13438），断言只要求「是个红色系」
assert.match(form, /\.dcu-stf-err\{[^}]*color:#[cd][0-9a-f]{5}/i, '错误文字要标红')
t('输入框提示：每个字段下单独标红，定位到具体字段')

// ⑥ 改了就清错误，别一直红着
assert.match(view, /delete next\[key\]/, '用户修改某字段后要清掉它的报错')
t('交互：改动字段后对应报错立即消失')

console.log('\n✓ 保存校验：汇总弹框 + 字段内联提示都对')
