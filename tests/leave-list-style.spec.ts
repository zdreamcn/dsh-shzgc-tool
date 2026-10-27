/**
 * 请假列表视觉规则：天数分级、出行类型、请假类型，
 * 以及图片灯箱的缩放/旋转范围。
 *
 * 阈值边界（1/3/7 天）和「未知取值」是这里最容易错的两处，
 * 所以单独覆盖。规则都是纯函数，不用渲染就能测。
 */
import { expect, test } from 'vitest'
import {
  clampZoom, daysLevel, formatDays, leaveTypeIcon, leaveTypeTone,
  normalizeAngle, ROTATE_STEP, travelIcon, travelTone, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP,
} from '../src/client/leave-list-style.ts'

// ---- 灯箱缩放 ----

test('缩放：夹在上下限之间', () => {
  expect(clampZoom(1)).toBe(1)
  expect(clampZoom(2)).toBe(2)
  // 超上限夹到最大
  expect(clampZoom(100)).toBe(ZOOM_MAX)
  // 低于下限夹到最小
  expect(clampZoom(0.01)).toBe(ZOOM_MIN)
  expect(clampZoom(-5)).toBe(ZOOM_MIN)
})

test('缩放：非法值回落到 1，不抛错', () => {
  expect(clampZoom(Number.NaN)).toBe(1)
  expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(1)
})

test('缩放：连续放大到上限后不再增长', () => {
  let zoom = 1
  for (let i = 0; i < 30; i += 1) zoom = clampZoom(zoom * ZOOM_STEP)
  expect(zoom).toBe(ZOOM_MAX)
})

test('缩放：连续缩小到下限后不再减小', () => {
  let zoom = 1
  for (let i = 0; i < 30; i += 1) zoom = clampZoom(zoom / ZOOM_STEP)
  expect(zoom).toBe(ZOOM_MIN)
})

// ---- 灯箱旋转 ----

test('旋转：角度归一到 0~359，不会无限增长', () => {
  expect(normalizeAngle(0)).toBe(0)
  expect(normalizeAngle(90)).toBe(90)
  expect(normalizeAngle(360)).toBe(0)
  expect(normalizeAngle(450)).toBe(90)
  // 负数要转成正角度
  expect(normalizeAngle(-90)).toBe(270)
  expect(normalizeAngle(-450)).toBe(270)
})

test('旋转：连点四次回到原位', () => {
  let angle = 0
  for (let i = 0; i < 4; i += 1) angle = normalizeAngle(angle + ROTATE_STEP)
  expect(angle).toBe(0)
})

test('旋转：非法值回落到 0', () => {
  expect(normalizeAngle(Number.NaN)).toBe(0)
  expect(normalizeAngle(Number.POSITIVE_INFINITY)).toBe(0)
})

// ---- 天数分级 ----

test('天数分级：≤1 天为绿色', () => {
  expect(daysLevel('0')).toBe('green')
  expect(daysLevel('1')).toBe('green')
  expect(daysLevel(1)).toBe('green')
})

test('天数分级：>1 且 ≤3 天为橙色', () => {
  expect(daysLevel('2')).toBe('orange')
  expect(daysLevel('3')).toBe('orange')
  expect(daysLevel(3)).toBe('orange')
})

test('天数分级：>3 且 ≤7 天为红色', () => {
  expect(daysLevel('4')).toBe('red')
  expect(daysLevel('5')).toBe('red')
  expect(daysLevel('7')).toBe('red')
})

test('天数分级：>7 天为紫色', () => {
  expect(daysLevel('8')).toBe('purple')
  expect(daysLevel('11')).toBe('purple')
  expect(daysLevel('22')).toBe('purple')
  expect(daysLevel(365)).toBe('purple')
})

test('天数分级：临界点必须落在正确一侧', () => {
  // 这是最容易写错的地方：<= 还是 <
  expect(daysLevel('1')).toBe('green')   // 1 仍是绿
  expect(daysLevel('1.1')).toBe('orange') // 刚过 1 就橙
  expect(daysLevel('3')).toBe('orange')  // 3 仍是橙
  expect(daysLevel('3.1')).toBe('red')   // 刚过 3 就红
  expect(daysLevel('7')).toBe('red')     // 7 仍是红
  expect(daysLevel('7.1')).toBe('purple') // 刚过 7 就紫
})

test('天数分级：非法值不上色', () => {
  expect(daysLevel('')).toBe('plain')
  expect(daysLevel('abc')).toBe('plain')
  expect(daysLevel('-1')).toBe('plain')
})

test('天数文案：数字后面补「天」', () => {
  expect(formatDays('1')).toBe('1天')
  expect(formatDays('22')).toBe('22天')
  expect(formatDays(' 3 ')).toBe('3天')
  // 空值不补单位，避免出现「天」
  expect(formatDays('')).toBe('')
  // 非数字原样返回
  expect(formatDays('abc')).toBe('abc')
})

// ---- 出行类型 ----

test('出行类型：三类各自有独立色调和图标', () => {
  expect(travelTone('市内')).toBe('city')
  expect(travelTone('省内')).toBe('province')
  expect(travelTone('省外')).toBe('country')

  // 三种图标必须不同，否则区分不出来
  const icons = [travelIcon('市内'), travelIcon('省内'), travelIcon('省外')]
  expect(new Set(icons).size).toBe(3)
  for (const icon of icons) expect(icon).not.toBe('')
})

test('出行类型：清单之外的取值不给配色和图标', () => {
  // 学校以后可能加新类型，不能给它套一个误导性的颜色
  for (const unknown of ['出市', '国外', '待定', '']) {
    expect(travelTone(unknown)).toBe('plain')
    expect(travelIcon(unknown)).toBe('')
  }
})

test('出行类型：首尾空格不影响判定', () => {
  expect(travelTone(' 市内 ')).toBe('city')
})

// ---- 请假类型 ----

test('请假类型：五类各自有独立色调和图标', () => {
  expect(leaveTypeTone('事假')).toBe('personal')
  expect(leaveTypeTone('病假')).toBe('sick')
  expect(leaveTypeTone('考试面试')).toBe('exam')
  expect(leaveTypeTone('课程冲突')).toBe('conflict')
  expect(leaveTypeTone('其他')).toBe('other')

  const icons = ['事假', '病假', '考试面试', '课程冲突', '其他'].map(leaveTypeIcon)
  // 五种类型的图标必须互不相同，否则扫一眼分不出来
  expect(new Set(icons).size).toBe(5)
  for (const icon of icons) expect(icon).not.toBe('')
})

test('请假类型：「课程冲突」现在有配色和图标（2026-10 补）', () => {
  /*
   * 这条原先断言的是「课程冲突属于清单外、不给配色」。
   * 后来用户明确要求给它加图标和背景色（实测 529 条里出现 2 条），
   * 所以改成断言它有独立色调 —— 需求变了，测试要跟着变，
   * 不能让旧断言把新需求挡住。
   */
  expect(leaveTypeTone('课程冲突')).toBe('conflict')
  expect(leaveTypeIcon('课程冲突')).toBe('📅')
  // 不能和「其他」撞色，否则两档看起来一样
  expect(leaveTypeTone('课程冲突')).not.toBe(leaveTypeTone('其他'))
})

test('请假类型：其它清单外取值同样不给配色', () => {
  for (const unknown of ['公假', '婚假', '产假', '']) {
    expect(leaveTypeTone(unknown)).toBe('plain')
  }
})

test('请假类型与出行类型的色调命名不冲突', () => {
  // 两套 data-tone 共用一个 chip 类，靠 data-chip 区分，
  // 这里确认同名字面值不会混淆（如「其他」只在 type 侧）
  expect(leaveTypeTone('其他')).toBe('other')
  expect(travelTone('其他')).toBe('plain')
})
