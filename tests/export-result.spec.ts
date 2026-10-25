// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { ExportResultDialog, directoryOf } from '../src/client/ExportResultDialog.tsx'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

function render(element: React.ReactElement): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(element) })
  return { container, unmount: () => { act(() => root.unmount()); container.remove() } }
}

test('从文件路径取目录，兼容 Windows 与正斜杠', () => {
  expect(directoryOf('C:\\Users\\me\\Desktop\\教师课表.pdf')).toBe('C:\\Users\\me\\Desktop')
  expect(directoryOf('/home/me/teacher.pdf')).toBe('/home/me')
  expect(directoryOf('file.pdf')).toBe('file.pdf')
  expect(directoryOf('')).toBe('')
})

test('导出成功弹窗：显示数量、保存位置与文件名', () => {
  const files = [
    'C:\\Users\\me\\Desktop\\课表\\教师课表-张梦翔-2026-2027第1学期-20261025.pdf',
    'C:\\Users\\me\\Desktop\\课表\\教师课表-李四-2026-2027第1学期-20261025.pdf',
  ]
  const view = render(createElement(ExportResultDialog, {
    t,
    files,
    failures: [],
    batch: true,
    onClose: () => {},
  }))
  try {
    expect(view.container.querySelector('[data-dcu-export-result]')).not.toBeNull()
    const body = view.container.textContent ?? ''
    expect(body).toContain('导出完成')
    expect(body).toContain('2')                       // 数量
    // 保存目录必须展示出来，用户才知道文件在哪
    expect(view.container.querySelector('[data-dcu-export-result-dir]')?.textContent)
      .toBe('C:\\Users\\me\\Desktop\\课表')
    // 文件清单
    const listed = [...view.container.querySelectorAll('[data-dcu-export-result-files] li')].map(n => n.textContent)
    expect(listed).toHaveLength(2)
    expect(listed[0]).toContain('教师课表-张梦翔')
  } finally {
    view.unmount()
  }
})

test('单张导出弹窗：文案用单数口径', () => {
  const view = render(createElement(ExportResultDialog, {
    t,
    files: ['C:\\out\\教师课表-张梦翔.pdf'],
    failures: [],
    batch: false,
    onClose: () => {},
  }))
  try {
    const body = view.container.textContent ?? ''
    expect(body).toContain('课表已导出为 PDF')
    expect(body).toContain('保存位置')
  } finally {
    view.unmount()
  }
})

test('导出失败弹窗：列出失败项与原因', () => {
  const view = render(createElement(ExportResultDialog, {
    t,
    files: [],
    failures: [{ name: '教师课表-张梦翔', reason: '未找到 Chrome 或 Edge' }],
    batch: false,
    onClose: () => {},
  }))
  try {
    const body = view.container.textContent ?? ''
    expect(body).toContain('导出失败')
    expect(body).toContain('教师课表-张梦翔')
    expect(body).toContain('未找到 Chrome 或 Edge')
    // 失败时不应显示「保存位置」
    expect(view.container.querySelector('[data-dcu-export-result-dir]')).toBeNull()
  } finally {
    view.unmount()
  }
})

test('超过 5 个文件时不逐个列出，只给总数', () => {
  const files = Array.from({ length: 8 }, (_, index) => `C:\\out\\课表-${index}.pdf`)
  const view = render(createElement(ExportResultDialog, {
    t,
    files,
    failures: [],
    batch: true,
    onClose: () => {},
  }))
  try {
    expect(view.container.querySelector('[data-dcu-export-result-files]')).toBeNull()
    expect(view.container.textContent).toContain('8')
  } finally {
    view.unmount()
  }
})

test('关闭按钮与「打开所在文件夹」可用', () => {
  let closed = 0
  const opened: string[] = []
  const view = render(createElement(ExportResultDialog, {
    t,
    files: ['C:\\out\\a.pdf'],
    failures: [],
    batch: false,
    onClose: () => { closed += 1 },
    onOpenFolder: directory => { opened.push(directory) },
  }))
  try {
    const openBtn = view.container.querySelector('[data-dcu-export-open-folder]') as HTMLButtonElement
    expect(openBtn).not.toBeNull()
    act(() => { openBtn.click() })
    expect(opened).toEqual(['C:\\out'])

    const closeBtn = view.container.querySelector('[data-dcu-export-result-close]') as HTMLButtonElement
    act(() => { closeBtn.click() })
    expect(closed).toBe(1)
  } finally {
    view.unmount()
  }
})
