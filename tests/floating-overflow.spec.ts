// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test } from "vitest"
import { FloatingTabWindow } from "../src/client/FloatingTabWindow.tsx"
import { zh } from "../src/client/locales.ts"

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

test("浮层内容区：嵌套留白已解除，横向溢出可滚动而非被裁切", async () => {
  Object.defineProperty(window, "innerWidth", { value: 1920, configurable: true })
  Object.defineProperty(window, "innerHeight", { value: 1080, configurable: true })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(createElement(FloatingTabWindow, { t, title: "IM助理", onClose: () => {}, onMinimize: () => {},
        children: createElement("div", { className: "dcu-settings-inner" }, "内容") }))
    })
    const css = [...document.querySelectorAll("style")].map(n => n.textContent).join("")
    const bodyRule = /\.dcu-ftw-body\{([^}]*)\}/.exec(css)?.[1] ?? ""
    const innerRule = /\.dcu-ftw-body \.dcu-settings-inner\{([^}]*)\}/.exec(css)?.[1] ?? ""
    console.log("内容区 overflow:", /overflow[^;]*/g.exec(bodyRule)?.[0])
    console.log("settings-inner 覆盖:", innerRule)
    // 主因修复：48px 嵌套留白被收掉，宽度不再被限制在 864px
    expect(innerRule).toContain("max-width:none")
    expect(innerRule).not.toContain("48px")
    // 无法预知的内部固定宽度：可滚动，不能被裁掉
    expect(bodyRule).toContain("overflow-x:auto")
  } finally {
    await act(async () => root.unmount())
    host.remove()
    document.querySelectorAll("[data-dcu-floating-tab]").forEach(n => n.remove())
  }
})
