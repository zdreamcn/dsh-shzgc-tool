/**
 * 学籍证明申请表：生成结果的结构回归测试。
 *
 * 重点不是「有没有生成」，而是**排版对不对** —— 这张表要盖章交上去。
 * 学校要的名单格式是每名学生一行、带自己的辅导员：
 *
 *     学生姓名：李丹娜，辅导员：古丽尼尕尔·阿迪力江
 *     学生姓名：李 xx，辅导员：古丽尼尕尔·阿迪力江
 *
 * 全程 Node（jszip 读 docx），不依赖 Word / Python。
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

/** 每个段落的纯文字（按文档顺序）。 */
async function paragraphsOf(data: Uint8Array): Promise<string[]> {
  const xml = await documentXml(data)
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(match => {
    const body = match[0]
    return [...body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map(m => m[1] ?? '')
      .join('')
  })
}

describe('学籍证明申请表', () => {
  test('占位符全部填掉，没有残留', async () => {
    const form = await buildApplicationForm(
      [student(), student({ name: '李四' })], new Date(2026, 11, 6), readTemplate)
    const all = (await paragraphsOf(form.data)).join('\n')
    expect(all).not.toMatch(/\{@[^}@]*@\}/)
  })

  test('数量、学院、日期写进对应位置', async () => {
    const form = await buildApplicationForm(
      [student(), student({ name: '李四' }), student({ name: '王五' })],
      new Date(2026, 11, 6),
      readTemplate,
    )
    const all = (await paragraphsOf(form.data)).join('\n')

    expect(all).toContain('信息工程学院')
    expect(all).toContain('2026年12月6日')
    /* 模板里「在学证明 N 个」和「在学证明：N个」两处都要填 */
    expect(all).toContain('在学证明')
    expect(all).toContain('3')
    expect(all).toContain('在学证明：3个')
  })

  /*
   * 核心需求（用户截图确认的格式）：**每名学生一行，带自己的辅导员**。
   * 同班同辅导员时看起来重复，跨班时自然分开 —— 这才和学校模板对得上。
   */
  test('每名学生一行，姓名和自己的辅导员配对', async () => {
    const form = await buildApplicationForm(
      [
        student({ name: '李丹娜', counselor: '古丽' }),
        student({ name: '李小明', counselor: '古丽' }),
        student({ name: '张伟强', counselor: '王强' }),
      ],
      new Date(2026, 11, 6),
      readTemplate,
    )
    const paragraphs = await paragraphsOf(form.data)
    const rows = paragraphs.filter(text => text.includes('学生姓名：'))

    expect(rows).toEqual([
      '学生姓名：李丹娜，辅导员：古丽',
      '学生姓名：李小明，辅导员：古丽',
      '学生姓名：张伟强，辅导员：王强',
    ])
  })

  test('单个学生也只出一行', async () => {
    const form = await buildApplicationForm(
      [student({ name: '独苗', counselor: '古丽' })], new Date(2026, 11, 6), readTemplate)
    const rows = (await paragraphsOf(form.data)).filter(text => text.includes('学生姓名：'))
    expect(rows).toEqual(['学生姓名：独苗，辅导员：古丽'])
  })

  test('预毕业证明数量留空（模板那行是未勾选的空框）', async () => {
    const form = await buildApplicationForm([student()], new Date(2026, 11, 6), readTemplate)
    const all = (await paragraphsOf(form.data)).join('\n')
    /* 占位符消失，且没有填 0 */
    expect(all).not.toContain('{@预毕业证明数量@}')
    expect(all).toContain('预毕业证明')
    expect(all).not.toContain('预毕业证明 0')
  })

  test('跨学院时 colleges 返回全部，表里只填第一个', async () => {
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

    const all = (await paragraphsOf(form.data)).join('\n')
    expect(all).toContain('信息工程学院')
    expect(all).not.toContain('机电工程学院')
  })

  test('没填辅导员时标记 missingCounselor，名单行仍成立', async () => {
    const form = await buildApplicationForm(
      [student({ name: '张三', counselor: '' })], new Date(2026, 11, 6), readTemplate)
    expect(form.missingCounselor).toBe(true)

    const rows = (await paragraphsOf(form.data)).filter(text => text.includes('学生姓名：'))
    expect(rows).toEqual(['学生姓名：张三，辅导员：'])
  })

  test('文件名带人数', async () => {
    const form = await buildApplicationForm(
      [student(), student({ name: '李四' })], new Date(2026, 11, 6), readTemplate)
    expect(form.name).toBe('学籍证明申请表-2人.docx')
  })

  test('模板确实在包里', () => {
    expect(APPLICATION_TEMPLATE_FILE).toBe('学籍证明申请表.docx')
    expect(readTemplate(APPLICATION_TEMPLATE_FILE).length).toBeGreaterThan(1000)
  })
})
