// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test } from "vitest"
import { WorkspaceContainer } from "../src/client/WorkspaceContainer.tsx"
import { createWorkspaceStore } from "../src/client/workspace-store.ts"
import { zh } from "../src/client/locales.ts"

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

test("浮层点「缩回工作台」后，选项卡回到工作台且成为激活项", async () => {
  Object.defineProperty(window, "innerWidth", { value: 1920, configurable: true })
  Object.defineProperty(window, "innerHeight", { value: 1080, configurable: true })
  const store = createWorkspaceStore()
  store.closeAll()
  let restored = 0
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    store.open({ id: "a", labelKey: "sidebar.timetable", kind: "builtin" })
    store.open({ id: "b", labelKey: "sidebar.experts", kind: "settings", sectionId: "agency-agents" })
    await act(async () => {
      root.render(createElement(WorkspaceContainer, { t, store, onRestore: () => { restored += 1 },
        renderTab: tab => createElement("div", { "data-c": tab.id }, tab.id) }))
    })
    expect(host.querySelectorAll(".dcu-ws-tab")).toHaveLength(2)

    // 拖动 b 超过阈值 -> 拖出为浮层
    const tabB = host.querySelector<HTMLElement>('[data-tab="b"]')!
    await act(async () => {
      tabB.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
    })
    await act(async () => {
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 200, clientY: 200 }))
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }))
    })
    console.log("拖出后 工作台选项卡:", host.querySelectorAll(".dcu-ws-tab").length, "浮层:", document.querySelectorAll("[data-dcu-floating-tab]").length)
    expect(host.querySelectorAll(".dcu-ws-tab")).toHaveLength(1)
    expect(document.querySelectorAll("[data-dcu-floating-tab]")).toHaveLength(1)

    // 点浮层里的「缩回工作台」按钮
    const minimize = document.querySelector<HTMLButtonElement>(".dcu-ftw-min")!
    expect(minimize).not.toBeNull()
    console.log("缩回按钮 aria-label:", minimize.getAttribute("aria-label"))
    await act(async () => { minimize.click() })

    console.log("缩回后 工作台选项卡:", host.querySelectorAll(".dcu-ws-tab").length, "浮层:", document.querySelectorAll("[data-dcu-floating-tab]").length)
    expect(document.querySelectorAll("[data-dcu-floating-tab]")).toHaveLength(0)
    expect(host.querySelectorAll(".dcu-ws-tab")).toHaveLength(2)
    // 回到原位置：b 在 a 之后
    const ids = [...host.querySelectorAll(".dcu-ws-tab")].map(n => n.getAttribute("data-tab"))
    console.log("选项卡顺序:", JSON.stringify(ids))
    expect(ids).toEqual(["a", "b"])
    expect(store.getSnapshot().activeId).toBe("b")
    expect(restored).toBeGreaterThan(0)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    document.querySelectorAll("[data-dcu-floating-tab]").forEach(n => n.remove())
  }
})
