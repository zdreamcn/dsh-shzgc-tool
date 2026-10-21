// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { expect, test } from "vitest"
import { WorkspacePanel } from "../src/client/WorkspacePanel.tsx"
import { workspaceStore } from "../src/client/workspace-store.ts"
import { zh } from "../src/client/locales.ts"

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

test("设置类选项卡内容带设置页留白容器", async () => {
  workspaceStore.closeAll()
  workspaceStore.open({ id: "experts", labelKey: "sidebar.experts", kind: "settings", sectionId: "agency-agents" })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(createElement(WorkspacePanel, { t, settingsHost: undefined }))
    })
    const inner = host.querySelector(".dcu-settings-inner")
    console.log("存在 .dcu-settings-inner:", inner !== null)
    console.log("data-settings-section:", inner?.getAttribute("data-settings-section"))
    expect(inner).not.toBeNull()
    expect(inner!.getAttribute("data-settings-section")).toBe("agency-agents")
    // 样式表已注入
    const css = [...host.querySelectorAll("style")].map(n => n.textContent).join("")
    console.log("样式表含 padding:48px:", css.includes("padding:48px"))
    expect(css).toContain("padding:48px")
    // 内容区不应再有内边距
    const body = host.querySelector(".dcu-ws-body")
    console.log("内容区 data-pad:", body?.getAttribute("data-pad"))
    expect(body?.getAttribute("data-pad")).toBe("false")
  } finally {
    await act(async () => root.unmount())
    host.remove()
    workspaceStore.closeAll()
  }
})
