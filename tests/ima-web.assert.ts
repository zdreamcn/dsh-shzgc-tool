/**
 * 校内问答（ima 网页端接口）的约定。
 *
 * ## 为什么要锁住 bkn 算法
 *
 * `x-ima-bkn` 最初被我当成固定值，从 HAR 里硬编码了两个数字
 *（`633021925` / `2025813061`）。隔一天全部失效 —— ima 回「服务繁忙」，
 * 前端显示「读取知识库失败：服务繁忙，请稍后重试」。
 *
 * 抓新 HAR 对比才发现：**每次登录 bkn 都变，且完全由 `IMA-TOKEN` 决定**
 *（腾讯标准 bkn：对 skey 做 `hash * 33 + c`，取低 31 位）。
 * 用 cookie 里的 `IMA-TOKEN` 代入，精确命中了 HAR 里的 `690984409`。
 *
 * ## 实现搬过家
 *
 * 原来是后端 `app/ima_web.py`（733 行），现在在插件
 * `src/ima-web-client.ts` —— token 是老师自己的不该流经服务器，
 * 而且一次问答 17 秒，占服务器连接不划算。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const plugin = (path: string): string =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

const client = plugin('ima-web-client.ts')
const host = plugin('index.ts')

/* ---------------- bkn 算法 ---------------- */

assert.match(client, /export function computeBkn\(token: string\): string/,
  '要有 computeBkn 函数')
assert.match(client, /let hash = 5381/, '初始值 5381（腾讯标准 bkn）')
assert.match(client, /hash \+= \(hash << 5\) \+ token\.charCodeAt\(i\)/,
  '算法是 hash * 33 + 字符码')
assert.match(client, /hash & 0x7fffffff/, '取低 31 位转字符串')
t('bkn：由 IMA-TOKEN 计算，算法是腾讯标准的 hash * 33 + c')

/* ---------------- 不许再硬编码 ---------------- */

assert.match(client, /'x-ima-bkn': computeBkn\(session\.token\)/,
  '请求头里的 bkn 必须用**当前 token** 实时算')
assert.doesNotMatch(client, /IMA_BKN_DEFAULT|IMA_BKN_QA/,
  '不能再保留硬编码的 bkn 常量')
/*
 * 旧的硬编码值只允许出现在**注释里**（那里在解释历史原因）。
 * 所以先剥掉注释再查。
 */
const clientCode = client
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
assert.doesNotMatch(clientCode, /633021925|2025813061/,
  '代码里不能出现旧的硬编码 bkn 值')
t('bkn：不许硬编码、不许分接口传，全由 token 决定')

/* ---------------- content-type 按接口区分 ---------------- */

/*
 * `;charset=UTF-8` **不能省**。
 *
 * 我第一版写成 `text/plain`（没 charset），ima 直接回「服务繁忙」——
 * 让人以为是 bkn 算错了，其实只是少了 charset（踩过）。
 */
assert.match(client, /'content-type': sse \? 'text\/plain;charset=UTF-8' : 'application\/json'/,
  '问答用 text/plain;charset=UTF-8，其它用 application/json')
assert.match(client, /'accept': sse \? 'text\/event-stream' : 'application\/json'/,
  'accept 也要按接口区分')
t('content-type：按接口区分（charset 不能省，缺了会「服务繁忙」）')

/* ---------------- cookie 字段名必须和网页端一致 ---------------- */

assert.match(client, /if \(session\.rawCookie !== ''\) return session\.rawCookie/,
  '原始 cookie 串优先，避免 IMA-IUA 的分号切断 cookie')
assert.match(client, /UA\.replace\(\/;\/g, ','\)/,
  '自己拼时 IMA-IUA 的分号要换成逗号')

/*
 * 字段名不能想当然。
 *
 * 我第一版凭直觉写成 `IMA-UID` / `IMA-PLATFORM` / `IMA-QIMEI36` ……
 * 结果 ima 回 `code=41 服务繁忙`。真实的字段名是：
 *
 *     PLATFORM / CLIENT-TYPE / WEB-VERSION      不带 IMA- 前缀
 *     IMA-Q36                                   不是 IMA-QIMEI36
 *     UID-TYPE / TOKEN-TYPE                     「-」不是「_」
 */
for (const field of ['PLATFORM=', 'CLIENT-TYPE=', 'WEB-VERSION=',
  'IMA-GUID=', 'IMA-Q36=', 'IMA-IUA=', 'IMA-UID=', 'IMA-TOKEN=',
  'IMA-REFRESH-TOKEN=', 'UID-TYPE=', 'TOKEN-TYPE=']) {
  assert.ok(client.includes(field), `cookie 要含 ${field}`)
}
// 注释里会解释「为什么不叫 IMA-QIMEI36」，先剥掉注释再查代码
assert.doesNotMatch(clientCode, /IMA-PLATFORM|`IMA-QIMEI36=/, '不能自己编字段名')
t('cookie：字段名和 ima 网页端一致（PLATFORM 不带 IMA-、Q36 不叫 QIMEI36）')

/* ---------------- 流式 ---------------- */

assert.match(client, /export async function\* askStream/, '要有 askStream 生成器')
// 模板串里是**真实换行**（`}` 后面直接回车），不是 `\n` 两个字符
assert.match(host, /event: \$\{name\}\s+data: \$\{JSON\.stringify\(event\)\}/,
  '要按 SSE 格式输出事件')
assert.doesNotMatch(host, /api\/ima-web\/\$\{action\}/,
  '/ask 不再转发给后端（本地直连 ima）')
t('问答：流式输出（status / query / reading / delta / references / done）')

/* ---------------- 事件类型对齐 ---------------- */

for (const type of ['blockMessage', 'fileList', 'fileContent', 'referenceIndexes']) {
  assert.ok(client.includes(type), `要处理 ima 的 ${type} 事件`)
}
assert.match(client, /'已浏览'/, '「已浏览」这种收尾提示要过滤掉')
t('事件：blockMessage / fileList / fileContent / referenceIndexes 都处理')

/* ---------------- 英文前言 ---------------- */

assert.match(client, /export function stripEnglishPreface/, '要能去掉英文前言')
assert.match(client, /text\.search\(\/\\\[\\\\u4e00-\\\\u9fa5\\\\\]\/\)|firstChinese/,
  '按「第一个中文字符」切，不按句号切')
t('答案：去掉开头英文前言，纯英文答案不动')

/* ---------------- 后端已不再持有协议细节 ---------------- */

const backendApi = readFileSync(
  new URL('../../shzgc-server/app/api/ima_web_api.py', import.meta.url), 'utf8')
// 文档串里会提到「ask 已经搬到插件」，那是在解释原因，先剥掉再查
const backendCode = backendApi
  .replace(/"""[\s\S]*?"""/g, '')
  .replace(/#[^\n]*/g, '')
assert.doesNotMatch(backendCode, /from \.\.ima_web import|ask_stream|compute_bkn/,
  '后端不该再 import 已删除的 ima_web 模块')
assert.match(backendApi, /ima-kb-moved-to-plugin/,
  '后端保留的 /knowledge-bases 要明确说「已搬到插件」')
t('后端：不再持有 ima 协议细节（bkn / cookie / 接口路径）')

console.log('\n✓ 校内问答：bkn 计算、接口约定、流式、后端已瘦身 全部到位')
