import assert from "node:assert/strict"
import { emptyWorkspaceState, openTab, restoreTab, closeTab, type WorkspaceTab } from "../src/client/workspace-tabs.ts"

const a: WorkspaceTab = { id: "a", labelKey: "sidebar.timetable", kind: "builtin" }
const b: WorkspaceTab = { id: "b", labelKey: "sidebar.experts", kind: "settings", sectionId: "agency-agents" }
const c: WorkspaceTab = { id: "c", labelKey: "sidebar.skills", kind: "settings", sectionId: "skills-manager" }

// 三个选项卡，把中间的 b 拖出（从列表移除）
let s = openTab(openTab(openTab(emptyWorkspaceState(), a), b), c)
assert.deepEqual(s.tabs.map(t => t.id), ["a", "b", "c"])
s = closeTab(s, "b")
assert.deepEqual(s.tabs.map(t => t.id), ["a", "c"])

// 缩回：按原下标 1 放回，必须回到 a 和 c 之间，并成为激活项
s = restoreTab(s, b, 1)
assert.deepEqual(s.tabs.map(t => t.id), ["a", "b", "c"], "缩回必须回到原位置")
assert.equal(s.activeId, "b", "缩回后必须激活该选项卡")

// 拖出最后一个：缩回应回原位（末尾）
let s2 = openTab(emptyWorkspaceState(), a)
s2 = closeTab(s2, "a")
s2 = restoreTab(s2, a, 0)
assert.deepEqual(s2.tabs.map(t => t.id), ["a"])

// 下标越界必须被夹住，不能插到不存在的位置
let s3 = closeTab(openTab(emptyWorkspaceState(), a), "a")
assert.deepEqual(restoreTab(s3, b, 99).tabs.map(t => t.id), ["b"], "下标过大夹到末尾")
assert.deepEqual(restoreTab(s3, b, -5).tabs.map(t => t.id), ["b"], "负下标夹到开头")

// 重复缩回同一项不得产生重复选项卡
let s4 = openTab(openTab(emptyWorkspaceState(), a), c)
s4 = restoreTab(s4, b, 1)
s4 = restoreTab(s4, b, 1)
assert.deepEqual(s4.tabs.map(t => t.id), ["a", "b", "c"], "重复缩回不得重复插入")

console.log("✓ 缩回工作台：回到原位置、自动激活、下标越界被夹住、不重复")
