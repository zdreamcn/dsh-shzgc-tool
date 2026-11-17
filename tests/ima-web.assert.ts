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
 * 现在改成实时计算，这里锁几条断言防止又改回硬编码。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const backend = (path: string): string =>
  readFileSync(new URL(`../../shzgc-server/app/${path}`, import.meta.url), 'utf8')

const source = backend('ima_web.py')

/* ---------------- bkn 算法 ---------------- */

assert.match(source, /def compute_bkn\(token: str\) -> str:/, '要有 compute_bkn 函数')
assert.match(source, /hash_value = 5381/, '初始值 5381（腾讯标准 bkn）')
assert.match(
  source,
  /hash_value \+= \(hash_value << 5\) \+ ord\(ch\)/,
  '算法是 hash * 33 + 字符码',
)
assert.match(source, /return str\(hash_value & 0x7fffffff\)/, '取低 31 位转字符串')
t('bkn：由 IMA-TOKEN 计算，算法是腾讯标准的 hash * 33 + c')

/* ---------------- 不许再硬编码 ---------------- */

assert.match(
  source,
  /'x-ima-bkn': compute_bkn\(session\.token\)/,
  '请求头里的 bkn 必须用**当前 token** 实时算',
)
assert.doesNotMatch(source, /IMA_BKN_DEFAULT|IMA_BKN_QA/,
  '不能再保留硬编码的 bkn 常量')
assert.doesNotMatch(source, /_headers\([^)]*bkn=/,
  '_headers 不该再有 bkn 参数 —— 内部自己算')
t('bkn：不许硬编码、不许分接口传，全由 token 决定')

/* ---------------- content-type 按接口区分 ---------------- */

assert.match(
  source,
  /'content-type': 'text\/plain;charset=UTF-8' if sse else 'application\/json'/,
  '问答用 text/plain，其它接口用 application/json',
)
t('content-type：按接口区分（用错会返回「参数错误」）')

/* ---------------- cookie 不能自己拼 IMA-IUA ---------------- */

assert.match(source, /IMA-IUA=\$,|IMA-IUA=\{iua\}/,
  '原始 cookie 串优先，避免 IMA-IUA 的分号切断 cookie')
t('cookie：优先用原始串（IMA-IUA 里含分号）')

/* ---------------- 流式 ---------------- */

const api = backend('api/ima_web_api.py')
assert.match(api, /StreamingResponse/, '/ask 要用 StreamingResponse')
assert.match(api, /event: \{name\}\\ndata:/, '要按 SSE 格式输出事件')
assert.match(source, /async def ask_stream/, '要有 ask_stream 生成器')
t('问答：流式输出（status / query / reading / delta / references / done）')

console.log('\n✓ 校内问答：bkn 计算、接口约定、流式 全部到位')
