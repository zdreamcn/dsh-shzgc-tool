// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test } from "vitest"
import { FloatingTabWindow } from "../src/client/FloatingTabWindow.tsx"
import { zh } from "../src/client/locales.ts"

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

test("浮层有八向调整把手，且默认尺寸容纳两列卡片", async () => {
  Object.defineProperty(window, "innerWidth", { value: 1920, configurable: true })
  Object.defineProperty(window, "innerHeight", { value: 1080, configurable: true })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(createElement(FloatingTabWindow, { t, title: "专家", onClose: () => {}, onMinimize: () => {},
        children: createElement("div", { "data-content": "" }, "内容") }))
    })
    const win = document.querySelector<HTMLElement>("[data-dcu-floating-tab]")!
    expect(win).not.toBeNull()
    const grips = win.querySelectorAll(".dcu-ftw-grip")
    console.log("调整把手数量:", grips.length)
    expect(grips).toHaveLength(8)
    const edges = [...grips].map(g => g.getAttribute("data-edge"))
    console.log("方向:", JSON.stringify(edges))
    expect(edges).toEqual(["n", "s", "e", "w", "nw", "ne", "sw", "se"])

    const style = win.getAttribute("style") ?? ""
    console.log("尺寸:", style)
    // 默认宽度必须能容纳两列卡片（每列约 380px + 边距）
    expect(style).toContain("width: 900px")
    expect(style).toContain("height: 620px")

    // 内容区必须能自适应，不能溢出
    const body = win.querySelector(".dcu-ftw-body")!
    expect(body).not.toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    document.querySelectorAll("[data-dcu-floating-tab]").forEach(n => n.remove())
  }
})

test("窄视口下浮层缩到视口内，不产生滚动条", async () => {
  Object.defineProperty(window, "innerWidth", { value: 800, configurable: true })
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(createElement(FloatingTabWindow, { t, title: "课表", onClose: () => {}, onMinimize: () => {}, children: createElement("div", null, "x") }))
    })
    const win = document.querySelector<HTMLElement>("[data-dcu-floating-tab]")!
    const style = win.getAttribute("style") ?? ""
    const w = Number(/width: (\d+)px/.exec(style)?.[1])
    const h = Number(/height: (\d+)px/.exec(style)?.[1])
    const left = Number(/left: (\d+)px/.exec(style)?.[1])
    const top = Number(/top: (\d+)px/.exec(style)?.[1])
    console.log(`800x600 视口 -> 尺寸 ${w}x${h} 位置 ${left},${top}`)
    expect(left + w).toBeLessThanOrEqual(800)
    expect(top + h).toBeLessThanOrEqual(600)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    document.querySelectorAll("[data-dcu-floating-tab]").forEach(n => n.remove())
  }
})
