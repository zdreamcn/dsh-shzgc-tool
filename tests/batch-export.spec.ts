// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { BATCH_WARN_THRESHOLD, BatchExportDialog, type ExportCandidate } from '../src/client/BatchExportDialog.tsx'
import { buildTimetable } from '../src/client/timetable-data.ts'
import type { PrintSheet } from '../src/client/timetable-print.ts'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

function candidates(count: number): ExportCandidate[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `id-${index}`,
    label: `老师${String(index).padStart(2, '0')}`,
    scope: index % 2 === 0 ? '信息工程学院' : '机电工程学院',
    group: index % 2 === 0 ? '信息工程学院' : '机电工程学院',
    subgroup: '',
  }))
}

function sheetOf(subject: string): PrintSheet {
  return {
    kind: '教师课表',
    subject,
    scope: '',
    term: '2026-2027 第1学期',
    timetable: buildTimetable([
      { weekday: 1, section: 1, course: 'A课', room: 'R1', weeks: '1-8周', classes: 'C1' },
    ]),
  }
}

type Rendered = {
  container: HTMLDivElement
  unmount: () => void
  panel: HTMLElement
}

function render(element: React.ReactElement): Rendered {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(element) })
  return {
    container,
    panel: container.querySelector('.dcu-exp-panel') as HTMLElement,
    unmount: () => { act(() => root.unmount()); container.remove() },
  }
}

/** 勾选状态：只统计清单里真正渲染出来的项。 */
function checkedLabels(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.dcu-exp-item')]
    .filter(item => (item.querySelector('input[type="checkbox"]') as HTMLInputElement).checked)
    .map(item => item.querySelector('.dcu-exp-name')?.textContent ?? '')
}

test('批量弹窗：筛选后导出范围必须跟随筛选，不能导出全部', async () => {
  /*
   * 这是线上反馈的 bug：默认全选，把学院筛成「信息工程学院」后点导出，
   * 结果仍然导出了全部老师 —— 因为导出用的是整个勾选集合，而不是
   * 「当前筛选可见且已勾选」。这条用例锁死修复后的行为。
   */
  const loaded: string[] = []
  const view = render(createElement(BatchExportDialog, {
    t,
    kind: '教师课表',
    candidates: candidates(6),
    term: '2026-2027 第1学期',
    groupLabel: '学院',
    subgroupLabel: '',
    // picker 缺省 → 走到「无法选择目录」分支，不会真的写文件
    picker: undefined,
    onClose: () => {},
    loadSheet: async candidate => { loaded.push(candidate.label); return sheetOf(candidate.label) },
  }))
  try {
    const group = view.container.querySelector('[data-dcu-export-group]') as HTMLSelectElement
    act(() => {
      group.value = '信息工程学院'
      group.dispatchEvent(new Event('change', { bubbles: true }))
    })

    // 计数必须跟着筛选走：只剩 3 人，而不是 6 人
    expect(view.container.querySelector('[data-dcu-export-count]')?.textContent).toContain('3')

    const go = view.container.querySelector('[data-dcu-export-go]') as HTMLButtonElement
    await act(async () => { go.click() })

    // 只加载该学院的 3 位老师，其余 3 位绝不能被取数
    expect(loaded.sort()).toEqual(['老师00', '老师02', '老师04'])
  } finally {
    view.unmount()
  }
})

test('批量弹窗：场地按楼宇筛选后同样只导出该楼', async () => {
  const rooms: ExportCandidate[] = [
    { id: 'r1', label: '101', scope: '1号楼', group: '北校区', subgroup: '1号楼' },
    { id: 'r2', label: '201', scope: '2号楼', group: '北校区', subgroup: '2号楼' },
    { id: 'r3', label: '301', scope: '3号楼', group: '南校区', subgroup: '3号楼' },
  ]
  const loaded: string[] = []
  const view = render(createElement(BatchExportDialog, {
    t,
    kind: '场地课表',
    candidates: rooms,
    term: '2026-2027 第1学期',
    groupLabel: '校区',
    subgroupLabel: '楼宇',
    picker: undefined,
    onClose: () => {},
    loadSheet: async candidate => { loaded.push(candidate.label); return sheetOf(candidate.label) },
  }))
  try {
    const subgroup = view.container.querySelector('[data-dcu-export-subgroup]') as HTMLSelectElement
    act(() => {
      subgroup.value = '2号楼'
      subgroup.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(view.container.querySelector('[data-dcu-export-count]')?.textContent).toContain('1')
    const go = view.container.querySelector('[data-dcu-export-go]') as HTMLButtonElement
    await act(async () => { go.click() })
    expect(loaded).toEqual(['201'])
  } finally {
    view.unmount()
  }
})

test('批量弹窗：默认「全部合并成一个 PDF」，可切换为每个单独导出', () => {
  const view = render(createElement(BatchExportDialog, {
    t,
    kind: '教师课表',
    candidates: candidates(3),
    term: '2026-2027 第1学期',
    groupLabel: '学院',
    subgroupLabel: '',
    picker: undefined,
    onClose: () => {},
    loadSheet: async candidate => sheetOf(candidate.label),
  }))
  try {
    const merge = view.container.querySelector('[data-dcu-export-merge]') as HTMLInputElement
    const separate = view.container.querySelector('[data-dcu-export-separate]') as HTMLInputElement
    // 需求：默认合并成一个 PDF
    expect(merge.checked).toBe(true)
    expect(separate.checked).toBe(false)

    act(() => { separate.click() })
    expect((view.container.querySelector('[data-dcu-export-merge]') as HTMLInputElement).checked).toBe(false)
    expect((view.container.querySelector('[data-dcu-export-separate]') as HTMLInputElement).checked).toBe(true)

    act(() => { merge.click() })
    expect((view.container.querySelector('[data-dcu-export-merge]') as HTMLInputElement).checked).toBe(true)
  } finally {
    view.unmount()
  }
})

test('批量弹窗：默认全选，可按学院筛选，全选框可反选', () => {
  const view = render(createElement(BatchExportDialog, {
    t,
    kind: '教师课表',
    candidates: candidates(6),
    term: '2026-2027 第1学期',
    groupLabel: '学院',
    subgroupLabel: '',
    picker: undefined,
    onClose: () => {},
    loadSheet: async candidate => sheetOf(candidate.label),
  }))
  try {
    // 默认全选：需求要求「默认先全部选择」
    expect(checkedLabels(view.container)).toHaveLength(6)

    // 按学院筛选后只显示该学院的老师
    const group = view.container.querySelector('[data-dcu-export-group]') as HTMLSelectElement
    act(() => {
      group.value = '信息工程学院'
      group.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(checkedLabels(view.container)).toEqual(['老师00', '老师02', '老师04'])

    // 全选框此时只作用于「可见项」：取消后这三人被取消
    const all = view.container.querySelector('[data-dcu-export-all]') as HTMLInputElement
    expect(all.checked).toBe(true)
    act(() => { all.click() })
    expect(checkedLabels(view.container)).toEqual([])

    // 再点一次全选回来
    act(() => { all.click() })
    expect(checkedLabels(view.container)).toEqual(['老师00', '老师02', '老师04'])
  } finally {
    view.unmount()
  }
})

/** 给受控输入框赋值并触发 React 的 onChange（文本输入监听的是 input 事件）。 */
function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test('批量弹窗：搜索框按名字过滤，不影响已勾选的其他项', () => {
  const view = render(createElement(BatchExportDialog, {
    t,
    kind: '教师课表',
    candidates: candidates(5),
    term: '2026-2027 第1学期',
    groupLabel: '学院',
    subgroupLabel: '',
    picker: undefined,
    onClose: () => {},
    loadSheet: async candidate => sheetOf(candidate.label),
  }))
  try {
    const search = view.container.querySelector('[data-dcu-export-search]') as HTMLInputElement
    act(() => { typeInto(search, '老师03') })
    expect(checkedLabels(view.container)).toEqual(['老师03'])

    // 过滤只是隐藏，其他 4 人仍然保持勾选状态
    act(() => { typeInto(search, '') })
    expect(checkedLabels(view.container)).toHaveLength(5)
  } finally {
    view.unmount()
  }
})

test('批量弹窗：超过阈值先要确认，未超阈值直接开始', async () => {
  const many = render(createElement(BatchExportDialog, {
    t,
    kind: '教师课表',
    candidates: candidates(BATCH_WARN_THRESHOLD + 5),
    term: '2026-2027 第1学期',
    groupLabel: '学院',
    subgroupLabel: '',
    picker: undefined,
    onClose: () => {},
    loadSheet: async candidate => sheetOf(candidate.label),
  }))
  try {
    const go = many.container.querySelector('[data-dcu-export-go]') as HTMLButtonElement
    act(() => { go.click() })
    // 超过 20 个：先出确认，不直接跑
    const confirm = many.container.querySelector('[data-dcu-export-confirm]')
    expect(confirm).not.toBeNull()
    expect(confirm!.textContent).toContain(String(BATCH_WARN_THRESHOLD + 5))
  } finally {
    many.unmount()
  }
})

test('批量弹窗：未勾选任何项时开始按钮禁用', () => {
  const view = render(createElement(BatchExportDialog, {
    t,
    kind: '教师课表',
    candidates: candidates(3),
    term: '2026-2027 第1学期',
    groupLabel: '学院',
    subgroupLabel: '',
    picker: undefined,
    onClose: () => {},
    loadSheet: async candidate => sheetOf(candidate.label),
  }))
  try {
    const all = view.container.querySelector('[data-dcu-export-all]') as HTMLInputElement
    act(() => { all.click() })
    const go = view.container.querySelector('[data-dcu-export-go]') as HTMLButtonElement
    expect(go.disabled).toBe(true)
    expect(view.container.querySelector('[data-dcu-export-count]')?.textContent).toContain('0')
  } finally {
    view.unmount()
  }
})

test('批量弹窗：场地类型有校区 + 楼宇两级筛选', () => {
  const rooms: ExportCandidate[] = [
    { id: 'r1', label: '101', scope: '1号楼', group: '北校区', subgroup: '1号楼' },
    { id: 'r2', label: '102', scope: '1号楼', group: '北校区', subgroup: '1号楼' },
    { id: 'r3', label: '201', scope: '2号楼', group: '北校区', subgroup: '2号楼' },
    { id: 'r4', label: '301', scope: '3号楼', group: '南校区', subgroup: '3号楼' },
  ]
  const view = render(createElement(BatchExportDialog, {
    t,
    kind: '场地课表',
    candidates: rooms,
    term: '2026-2027 第1学期',
    groupLabel: '校区',
    subgroupLabel: '楼宇',
    picker: undefined,
    onClose: () => {},
    loadSheet: async candidate => sheetOf(candidate.label),
  }))
  try {
    // 选北校区后，楼宇下拉只剩北校区的楼
    const group = view.container.querySelector('[data-dcu-export-group]') as HTMLSelectElement
    act(() => {
      group.value = '北校区'
      group.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const subgroup = view.container.querySelector('[data-dcu-export-subgroup]') as HTMLSelectElement
    const buildings = [...subgroup.options].map(option => option.value).filter(value => value !== '')
    expect(buildings).toEqual(['1号楼', '2号楼'])

    // 再选楼宇，清单只剩该楼
    act(() => {
      subgroup.value = '1号楼'
      subgroup.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(checkedLabels(view.container)).toEqual(['101', '102'])

    // 换校区时楼宇被清空，不会出现跨校区的组合
    act(() => {
      group.value = '南校区'
      group.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect((view.container.querySelector('[data-dcu-export-subgroup]') as HTMLSelectElement).value).toBe('')
    expect(checkedLabels(view.container)).toEqual(['301'])
  } finally {
    view.unmount()
  }
})
