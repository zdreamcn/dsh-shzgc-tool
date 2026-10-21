import assert from "node:assert/strict"
import { parseWorkspaceState, serializeWorkspaceState, closeTab, openTab, emptyWorkspaceState, type WorkspaceTab } from "../src/client/workspace-tabs.ts"

// 旧数据自愈：labelKey 指向已删除的键必须被丢弃，否则标签显示成键名本身。
const known = new Set(["sidebar.timetable", "sidebar.experts"])
const stale = JSON.stringify({
  tabs: [
    { id: "panel:automation", labelKey: "sidebar.automationTask", kind: "panel", panelId: "automation" },
    { id: "timetable", labelKey: "sidebar.timetable", kind: "builtin" },
  ],
  activeId: "panel:automation",
})
const healed = parseWorkspaceState(stale, known)
assert.deepEqual(healed.tabs.map(t => t.id), ["timetable"], "未知文案键的选项卡必须丢弃")
assert.equal(healed.activeId, "timetable", "激活项失效时必须回退到仍有效的第一个")

// 不传 known 时保持旧行为（兼容既有调用方）
assert.equal(parseWorkspaceState(stale).tabs.length, 2)

// 关闭最后一个选项卡后必须回到空态，且空态是稳定的
const only: WorkspaceTab = { id: "timetable", labelKey: "sidebar.timetable", kind: "builtin" }
let s = openTab(emptyWorkspaceState(), only)
s = closeTab(s, "timetable")
assert.deepEqual(s.tabs, [])
assert.equal(s.activeId, null, "全部关闭后 activeId 必须为 null")

// 再次关闭不存在的项不得改动状态
const same = closeTab(s, "timetable")
assert.equal(same, s, "关闭不存在的选项卡必须返回原状态")

// 序列化往返仍然稳定
assert.deepEqual(parseWorkspaceState(serializeWorkspaceState(openTab(emptyWorkspaceState(), only))).tabs.map(t => t.id), ["timetable"])

console.log("✓ 工作台自愈：旧文案键丢弃、激活项回退、全关后回空态")
