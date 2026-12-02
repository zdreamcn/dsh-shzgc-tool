/**
 * 宿舍门牌：排版结构回归测试。
 *
 * ## 为什么需要
 *
 * 门牌是「把模板的 body 复制 N 份、每份填一间宿舍」拼出来的。
 * 复制时会带上模板里的 drawing（标题文本框、图片），而 OOXML 要求
 * `wp:docPr/@id` 在整份文档里**唯一** —— 原样复制就有 N 组重复 id，
 * Word 会把它们认混，表现为文本框错位、图片重叠甚至丢失。
 *
 * 用户报过一次「排版混乱」，根因就是这个。这里锁住三条：
 *   ① drawing id 全局唯一
 *   ② 占位符全部被替换（没有 `{@…@}` 残留）
 *   ③ 页数对得上（每间宿舍一页）—— 用 body 顶层节点数间接判断
 *
 * 全程 Node：jszip 读 docx，不依赖 Word / Python。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import JSZip from 'jszip'

import { buildDoorplates, type DoorplateRoom } from '../src/doorplate.ts'

const TEMPLATE_DIR = join(process.cwd(), 'assets', 'templates', 'doorplate')

function readTemplate(fileName: string): Uint8Array {
  return new Uint8Array(readFileSync(join(TEMPLATE_DIR, fileName)))
}

/** 造一间宿舍：`count` 个学生，分 `classes` 个班。 */
function room(
  building: string,
  name: string,
  count: number,
  classes: number,
): DoorplateRoom {
  const classNameOf = (index: number): string => ['大数据高25-1班', '电商高23班', '网络高24班'][index]!
  const perClass = Array.from({ length: classes }, (_, index) =>
    Math.floor(count / classes) + (index < count % classes ? 1 : 0))
  const students = Array.from({ length: count }, (_, index) => ({
    name: `学生${index + 1}`,
    duty: index === 0 ? '班长' : '',
    phone: `1500000${String(index).padStart(4, '0')}`,
  }))
  const classList: DoorplateRoom['classes'] = []
  let cursor = 0
  for (const [index, size] of perClass.entries()) {
    classList.push({
      className: classNameOf(index),
      count: size,
      counselor: `辅导员${index + 1}`,
      counselorPhone: `1380000${String(index).padStart(4, '0')}`,
    })
    cursor += size
  }
  expect(cursor).toBe(count)
  return { building, room: name, classes: classList, students }
}

async function documentXml(data: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(data)
  const file = zip.file('word/document.xml')
  if (file === null) throw new Error('没有 word/document.xml')
  return file.async('string')
}

describe('宿舍门牌排版', () => {
  test('多页拼接后 drawing id 仍然唯一', async () => {
    const rooms = [
      room('4号公寓', '329室', 6, 2),
      room('5号公寓', '522室', 6, 1),
      room('5号公寓', '524室', 5, 2),
    ]
    const docx = await buildDoorplates(rooms, readTemplate)
    const xml = await documentXml(docx)

    const ids = [...xml.matchAll(/<wp:docPr[^>]*\bid="(\d+)"/g)].map(match => match[1]!)
    expect(ids.length).toBeGreaterThan(0)

    /* 模板每页 5 个 drawing，3 页 → 15 个 */
    expect(ids.length).toBe(5 * rooms.length)
    const duplicated = ids.filter((id, index) => ids.indexOf(id) !== index)
    expect(duplicated).toEqual([])
  })

  /*
   * 分页必须钉死。
   *
   * 门牌里所有元素（标题文本框、照片框、徽标）都是 `wp:anchor` 浮动的，
   * 原来靠内容自然流分页 —— 分页点一偏，前几份的浮动元素全挤到第 1 页，
   * 最后一页只剩两三个（用户实测 8 间：第 1 页 8 个、第 8 页 2 个）。
   *
   * 现在每份副本（第 2 份起）的第一个段落带 `w:pageBreakBefore`。
   */
  test('每份副本之间强制分页（第 2 份起）', async () => {
    const rooms = [
      room('4号公寓', '329室', 6, 1),
      room('4号公寓', '331室', 6, 1),
      room('4号公寓', '412室', 5, 1),
    ]
    const xml = await documentXml(await buildDoorplates(rooms, readTemplate))

    const breaks = [...xml.matchAll(/<w:pageBreakBefore(?:\s[^>]*)?\/?>/g)].length
    expect(breaks).toBe(rooms.length - 1)

    /* 浮动元素总数 = 每页 5 个 × 页数，一个不多一个不少 */
    const anchors = [...xml.matchAll(/<wp:anchor(?:\s[^>]*)?>/g)].length
    expect(anchors).toBe(5 * rooms.length)
  })

  test('占位符全部替换，没有 {@…@} 残留', async () => {
    const rooms = [
      room('4号公寓', '329室', 6, 2),
      room('5号公寓', '522室', 5, 1),
    ]
    const docx = await buildDoorplates(rooms, readTemplate)
    const xml = await documentXml(docx)

    /* 班级名称/宿舍人数 这类占位符的形态是 {@xxx@} */
    const leftovers = [...xml.matchAll(/\{@[^}]*@\}/g)].map(match => match[0])
    expect(leftovers).toEqual([])
  })

  test('每间宿舍一页：顶层节点随房间数增长', async () => {
    const one = await documentXml(await buildDoorplates([room('4号公寓', '329室', 6, 1)], readTemplate))
    const three = await documentXml(await buildDoorplates([
      room('4号公寓', '329室', 6, 1),
      room('4号公寓', '331室', 6, 1),
      room('4号公寓', '412室', 6, 1),
    ], readTemplate))

    /* 用表格数判断页数：每页一个学生表 */
    const tablesOf = (xml: string): number => (xml.match(/<w:tbl(?:\s[^>]*)?>/g) ?? []).length
    expect(tablesOf(one)).toBe(1)
    expect(tablesOf(three)).toBe(3)

    /* 整份文档只保留最后一个 sectPr（页面设置） */
    const sections = (xml: string): number => (xml.match(/<w:sectPr(?:\s[^>]*)?>/g) ?? []).length
    expect(sections(three)).toBe(1)
  })

  test('8 人宿舍走 8 人模板', async () => {
    const eight = room('4号公寓', '329室', 8, 2)
    const docx = await buildDoorplates([eight], readTemplate)
    const xml = await documentXml(docx)
    expect(xml.length).toBeGreaterThan(0)
    /* 8 个学生格都应填上名字 */
    for (let index = 1; index <= 8; index += 1) {
      expect(xml).toContain(`学生${index}`)
    }
  })
})
