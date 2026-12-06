/**
 * 学籍证明申请表：生成结果的结构回归测试。
 *
 * 重点不是「有没有生成」，而是**排版对不对** —— 这张表要盖章交上去，
 * 名单/数量/日期错一个位置都不行。全程 Node（jszip 读 docx）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import JSZip from 'jszip'

import { buildApplicationForm, APPLICATION_TEMPLATE_FILE } from '../src/certificate-application.ts'
import type { CertificateStudent } from '../src/certificate.ts'

const TEMPLATE_DIR = join(process.cwd(), 'assets', 'templates', 'certificate')

function readTemplate(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(TEMPLATE_DIR, name)))
}

function student(patch: Partial<CertificateStudent> = {}): CertificateStudent {
  return {
    name: '张三',
    gender: '男',
    nation: '汉族',
    idCard: '650102200501011234',
    studentNo: '2025101',
    college: '信息工程学院',
    major: '大数据技术',
    schoolLength: '三年',
    enrollYear: '2025',
    enrollMonth: '9',
    enrollStatus: '在校',
    counselor: '古丽尼尕尔·阿迪力江',
    ...patch,
  }
}

async function documentXml(data: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(data)
  const file = zip.file('word/document.xml')
  if (file === null) throw new Error('没有 word/document.xml')
  return file.async('string')
}

/** 把 XML 里的 w:t 文字按顺序取出来。 */
async function textsOf(data: Uint8Array): Promise<string[]> {
  const xml = await documentXml(data)
  return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1] ?? '')
}

describe('学籍证明申请表', () => {
  test('占位符全部填掉，没有残留', async () => {
    const form = await buildApplicationForm(
      [student(), student({ name: '李四' })], new Date(2026, 11, 6), readTemplate)
    const texts = await textsOf(form.data)

    const leftovers = texts.filter(text => /\{@[^}@]*@\}/.test(text))
    expect(leftovers).toEqual([])
  })

  test('数量、学院、日期写进对应位置', async () => {
    const form = await buildApplicationForm(
      [student(), student({ name: '李四' }), student({ name: '王五' })],
      new Date(2026, 11, 6),
      readTemplate,
    )
    const joined = (await textsOf(form.data)).join('|')

    expect(joined).toContain('信息工程学院')
    expect(joined).toContain('2026年12月6日')
    /* 模板里「在学证明 N 个」和「在学证明：N个」两处都要填 */
    expect(joined).toContain(' 3 ')
    expect(joined).toContain('在学证明：3个')
  })

  test('学生名单每人一行（转换成 w:br 软换行）', async () => {
    const form = await buildApplicationForm(
      [student({ name: '张三' }), student({ name: '李四' }), student({ name: '王五' })],
      new Date(2026, 11, 6),
      readTemplate,
    )
    const xml = await documentXml(form.data)

    /* 三个名字被 w:br 隔开，而不是挤在一个 w:t 里 */
    expect(xml).toMatch(/<w:t[^>]*>张三<\/w:t><w:br\s*\/>(<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t[^>]*>李四<\/w:t>/)
    expect(xml).toContain('<w:br/>')
  })

  test('辅导员去重后用顿号连接', async () => {
    const form = await buildApplicationForm(
      [
        student({ name: '张三', counselor: '古丽' }),
        student({ name: '李四', counselor: '古丽' }),
        student({ name: '王五', counselor: '王强' }),
      ],
      new Date(2026, 11, 6),
      readTemplate,
    )
    const texts = await textsOf(form.data)
    const counselorLine = texts.find(text => text.includes('辅导员：'))
    expect(counselorLine).toBe('辅导员：古丽、王强')
  })

  test('预毕业证明数量留空（模板那行是未勾选的空框）', async () => {
    const form = await buildApplicationForm([student()], new Date(2026, 11, 6), readTemplate)
    const texts = await textsOf(form.data)
    /* 占位符消失，且没有填 0 */
    expect(texts.some(text => text.includes('{@预毕业证明数量@}'))).toBe(false)
    const around = texts.findIndex(text => text.includes('预毕业证明'))
    expect(around).toBeGreaterThanOrEqual(0)
    /* 紧跟的占位符段落应该是空的 */
    expect(texts[around + 1]?.trim() ?? '').toBe('')
  })

  test('跨学院时 colleges 返回全部，首个用于填表', async () => {
    const form = await buildApplicationForm(
      [
        student({ college: '信息工程学院' }),
        student({ name: '李四', college: '机电工程学院' }),
        student({ name: '王五', college: '信息工程学院' }),
      ],
      new Date(2026, 11, 6),
      readTemplate,
    )
    expect(form.colleges).toEqual(['信息工程学院', '机电工程学院'])

    const texts = await textsOf(form.data)
    /* 模板只有一个「二级单位」格，填第一个 */
    expect(texts).toContain('信息工程学院')
    expect(texts.some(text => text === '机电工程学院')).toBe(false)
  })

  test('没填辅导员时标记 missingCounselor', async () => {
    const form = await buildApplicationForm(
      [student({ counselor: '' })], new Date(2026, 11, 6), readTemplate)
    expect(form.missingCounselor).toBe(true)
    expect(form.colleges).toEqual(['信息工程学院'])
  })

  test('文件名带人数', async () => {
    const form = await buildApplicationForm(
      [student(), student({ name: '李四' })], new Date(2026, 11, 6), readTemplate)
    expect(form.name).toBe('学籍证明申请表-2人.docx')
  })

  test('模板文件名就是这个', () => {
    expect(APPLICATION_TEMPLATE_FILE).toBe('学籍证明申请表.docx')
    /* 模板确实在包里 */
    expect(readTemplate(APPLICATION_TEMPLATE_FILE).length).toBeGreaterThan(1000)
  })
})
