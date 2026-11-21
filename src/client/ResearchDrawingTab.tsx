/**
 * 科研绘图：列表 ↔ 编辑器的切换壳。
 *
 * ## 为什么单独一个组件
 *
 * 打开哪张图这个状态，需要跨两页存活：
 *
 *   列表 → 点卡片 → id 变成 '142' → 渲染编辑器
 *   编辑器 → 点返回 → id 变回 null → 渲染列表
 *
 * 如果状态放在 `WorkspacePanel` 里，切到别的标签页再切回来就丢了
 * （`renderTabContent` 是无状态函数）。放在这里，只要这个 tab
 * 还开着，状态就在。
 *
 * ## 为什么不直接用路由
 *
 * 工作台的标签页没有真正的 URL 路由 —— 都是 `tab.id` 决定渲染什么。
 * 为编辑器的二级页面引入一套路由太重，一个 `useState` 就够。
 */

import { useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { ResearchDrawingView } from './ResearchDrawingView.tsx'
import { DrawingEditorView } from './DrawingEditorView.tsx'

export function ResearchDrawingTab({ t }: { t: TranslateNS<typeof NS> }) {
  /** 正在编辑的图编号；`null` 表示停在列表。 */
  const [openId, setOpenId] = useState<string | null>(null)

  if (openId === null) {
    return <ResearchDrawingView t={t} onOpen={setOpenId} />
  }

  return <DrawingEditorView
    t={t}
    id={openId}
    onBack={() => { setOpenId(null) }}
  />
}
