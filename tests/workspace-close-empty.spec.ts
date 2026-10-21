// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test } from "vitest"
import { WorkspaceContainer } from "../src/client/WorkspaceContainer.tsx"
import { createWorkspaceStore } from "../src/client/workspace-store.ts"
import { zh } from "../src/client/locales.ts"

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

test("关闭最后一个选项卡时回调回会话，不停在空白工作台", async () => {
  const store = createWorkspaceStore()
  store.closeAll()
  let returned = 0
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    store.open({ id: "t", labelKey: "sidebar.timetable", kind: "builtin" })
    await act(async () => {
      root.render(createElement(WorkspaceContainer, {
        t, store, onEmpty: () => { returned += 1 }, renderTab: tab => createElement("div", { "data-c": tab.id }, tab.id),
      }))
    })
    expect(returned).toBe(0)
    // 关闭唯一的选项卡
    await act(async () => { host.querySelector<HTMLButtonElement>(".dcu-ws-tab-close")!.click() })
    console.log("关闭后 onEmpty 调用次数:", returned)
    console.log("剩余选项卡:", host.querySelectorAll(".dcu-ws-tab").length)
    expect(store.getSnapshot().tabs).toHaveLength(0)
    expect(returned).toBeGreaterThan(0)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test("还有选项卡时不触发回会话", async () => {
  const store = createWorkspaceStore()
  store.closeAll()
  let returned = 0
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    store.open({ id: "a", labelKey: "sidebar.timetable", kind: "builtin" })
    store.open({ id: "b", labelKey: "sidebar.experts", kind: "settings", sectionId: "agency-agents" })
    await act(async () => {
      root.render(createElement(WorkspaceContainer, {
        t, store, onEmpty: () => { returned += 1 }, renderTab: tab => createElement("div", null, tab.id),
      }))
    })
    await act(async () => { host.querySelector<HTMLButtonElement>(".dcu-ws-tab-close")!.click() })
    expect(store.getSnapshot().tabs).toHaveLength(1)
    expect(returned).toBe(0)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
