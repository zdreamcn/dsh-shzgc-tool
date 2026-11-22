/**
 * 批量抓易班验证码样本。
 *
 * ## 用法
 *
 *     node --import tsx scripts/fetch-captcha.mts 100
 *
 * 图片存到 `C:/Users/55185/Desktop/yzm2/`。
 *
 * ## 接口返回什么
 *
 * 实测 `/gaut/captcha` 直接返回 **JPEG 二进制**（不是 JSON）——
 * 所以直接存字节就行，不用 base64 解码。
 *
 * ## 为什么要人工标注
 *
 * 验证码的答案只有服务器知道。抓下来必须人眼看一遍才能当样本。
 */

import { mkdir, writeFile } from 'node:fs/promises'

const OUT_DIR = 'C:/Users/55185/Desktop/yzm2'
const BASE = 'https://yiban.shzvce.cn/gaut'
const COUNT = Number(process.argv[2] ?? 50)

async function fetchCaptcha(cookie: string): Promise<{ bytes: Uint8Array, cookie: string }> {
  const response = await fetch(`${BASE}/captcha`, {
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      accept: 'image/jpeg,image/png,*/*',
      ...(cookie === '' ? {} : { cookie }),
    },
  })

  const setCookie = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : []
  const merged = setCookie.length > 0
    ? setCookie.map(item => item.split(';')[0]!.trim()).join('; ')
    : cookie

  const buffer = new Uint8Array(await response.arrayBuffer())
  if (buffer.byteLength === 0) throw new Error('返回空内容')

  /* 校验是图片：JPEG 以 FF D8 开头，PNG 以 89 50 4E 47 开头 */
  const isJpeg = buffer[0] === 0xFF && buffer[1] === 0xD8
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50
  if (!isJpeg && !isPng) {
    throw new Error(`返回的不是图片（前 4 字节: ${[...buffer.slice(0, 4)].map(b => b.toString(16)).join(' ')}）`)
  }

  return { bytes: buffer, cookie: merged }
}

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true })

  console.log(`=== 抓 ${COUNT} 张验证码 ===`)
  console.log(`  输出目录: ${OUT_DIR}`)
  console.log()

  let cookie = ''
  let ok = 0
  let failed = 0

  for (let index = 1; index <= COUNT; index += 1) {
    try {
      const result = await fetchCaptcha(cookie)
      cookie = result.cookie

      const isJpeg = result.bytes[0] === 0xFF && result.bytes[1] === 0xD8
      const ext = isJpeg ? 'jpg' : 'png'
      const name = `cap-${String(index).padStart(3, '0')}.${ext}`
      await writeFile(`${OUT_DIR}/${name}`, result.bytes)

      ok += 1
      process.stdout.write(`\r  已抓 ${ok}/${COUNT}`)

      await new Promise(resolve => setTimeout(resolve, 120))
    } catch (error) {
      failed += 1
      if (failed <= 3) {
        console.log(`\n  ⚠️ 第 ${index} 次失败: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  console.log()
  console.log()
  console.log(`完成：成功 ${ok} 张，失败 ${failed} 次`)
  console.log()
  console.log('下一步：人工看一遍，把答案写进 answers.txt（一行一个）：')
  console.log('  cap-001.jpg 4kk8')
  console.log('  cap-002.jpg c6m5')
}

void main()
