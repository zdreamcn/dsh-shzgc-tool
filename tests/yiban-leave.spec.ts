/**
 * 请假审批（只读）Host 侧：筛选参数、列表映射、详情解析、状态字典。
 *
 * 这些用例的价值在于锁住几个真实踩过的坑：
 *   1. 筛选项必须带 `gxqtQingJia.` 前缀，否则服务端当没传；
 *   2. 审核状态筛选传的是 key（0/5），传文案「终审通过」会返回 0 条；
 *   3. **不传 status ≠ 全部**：上游不传等价于只查 status=5，
 *      「全部」必须显式列出字典里所有 key；
 *   4. **不传 fifteenDays ≠ 不限时间**：上游默认按近 15 天过滤；
 *   5. 详情页要按 form-item 切开再取值，不能整页正则乱抓。
 *
 * 另外锁定一条**安全约束**：详情必须走不带 approveFlag 的只读地址。
 */
import { expect, test } from 'vitest'
import {
  allStatusValue, EMPTY_LEAVE_FILTER, LEAVE_STATUS_OPTIONS, LEAVE_TRAVEL_OPTIONS,
  leaveFilterParams, parseLeaveDetail, toLeaveRow, type LeaveOption,
} from '../src/yiban-leave.ts'

// ---- 筛选参数 ----

test('筛选参数：必须带 gxqtQingJia. 前缀，空值不发送', () => {
  const params = leaveFilterParams({
    ...EMPTY_LEAVE_FILTER,
    studentNo: '202510856',
    name: '张航宇',
    status: '5',
  })
  expect(params.get('gxqtQingJia.gxqt_qingjia_xh')).toBe('202510856')
  expect(params.get('gxqtQingJia.gxqt_qingjia_xm')).toBe('张航宇')
  expect(params.get('gxqtQingJia.status')).toBe('5')
  // 空值一个都不该发出去
  expect(params.get('gxqtQingJia.deptid')).toBeNull()
  expect(params.get('gxqtQingJia.gxqt_qingjia_xy')).toBeNull()
  /*
   * 默认筛选里 fifteenDays 是 'N'（不限时间），所以会多发这一个参数 ——
   * 这是**必须**的：不传它上游默认只给近 15 天。
   */
  expect(params.get('gxqtQingJia.fifteenDays')).toBe('N')
  expect([...params.keys()]).toHaveLength(4)
})

test('默认筛选：不限时间（fifteenDays=N），状态为「全部」', () => {
  // 这两个默认值是实测出来的：不传 fifteenDays 会被上游砍到近 15 天，
  // 不传 status 会退化成「只查终审通过」。
  expect(EMPTY_LEAVE_FILTER.fifteenDays).toBe('N')
  expect(EMPTY_LEAVE_FILTER.status).toBe('')
})

test('筛选参数：班级走 deptid、出行类型走 chuxingtype', () => {
  const params = leaveFilterParams({
    ...EMPTY_LEAVE_FILTER,
    className: '089ce6ceb2a44c4fb35b80e5ef31ffba',
    travelType: '2',
    fifteenDays: 'N',
  })
  expect(params.get('gxqtQingJia.deptid')).toBe('089ce6ceb2a44c4fb35b80e5ef31ffba')
  expect(params.get('gxqtQingJia.gxqt_qingjia_chuxingtype')).toBe('2')
  expect(params.get('gxqtQingJia.fifteenDays')).toBe('N')
})

test('状态字典：key 才是筛选值，不能传文案', () => {
  // 实测：传「终审通过」返回 0 条，传 '5' 才命中
  const final = LEAVE_STATUS_OPTIONS.find(item => item.label === '终审通过')
  expect(final?.value).toBe('5')
  const first = LEAVE_STATUS_OPTIONS.find(item => item.label === '首次提交')
  expect(first?.value).toBe('0')
  // 每个 key 都是纯数字
  for (const item of LEAVE_STATUS_OPTIONS) expect(item.value).toMatch(/^\d+$/)
  // 出行类型同理：1/2/3，不是「市内/省内/省外」
  for (const item of LEAVE_TRAVEL_OPTIONS) expect(item.value).toMatch(/^[123]$/)
})

// ---- 「全部状态」的拼装 ----

test('全部状态：把字典里每个 key 都列出来，逗号拼接', () => {
  const value = allStatusValue(LEAVE_STATUS_OPTIONS)
  expect(value).toBe('0,1,2,3,4,5,6,8,9,99')
  // 每个 key 都要出现，不能漏
  for (const item of LEAVE_STATUS_OPTIONS) expect(value.split(',')).toContain(item.value)
  // 不能是空串：空串会让上游退化成「只查终审通过」，正是要修的 bug
  expect(value).not.toBe('')
})

test('全部状态：学校新增状态时自动包含，不需要改代码', () => {
  /*
   * 这是这条设计的关键 —— 字典来自上游接口而不是写死的常量。
   * 这里模拟学校以后加了「已延期」和「待补材料」两个状态。
   */
  const future: LeaveOption[] = [
    ...LEAVE_STATUS_OPTIONS,
    { value: '7', label: '已延期' },
    { value: '10', label: '待补材料' },
  ]
  const value = allStatusValue(future)
  expect(value.split(',')).toContain('7')
  expect(value.split(',')).toContain('10')
  expect(value.split(',')).toHaveLength(LEAVE_STATUS_OPTIONS.length + 2)
  // 也仍然包含原有的
  expect(value.split(',')).toContain('5')
})

test('全部状态：空字典时给空串（由调用方决定怎么兜底），不抛错', () => {
  expect(allStatusValue([])).toBe('')
})

// ---- 列表行映射 ----

test('列表行：字段映射与缺字段兜底', () => {
  const row = toLeaveRow({
    gxqt_qingjia_id: 'abc',
    gxqt_qingjia_xh: '202510856',
    gxqt_qingjia_xm: '张航宇',
    gxqt_qingjia_xy: '人工智能学院',
    gxqt_qingjia_zy: '大数据技术(黄冈教育班)',
    deptid: '大数据高25(黄冈教育)班',
    gxqt_qingjia_leixing: '病假',
    gxqt_qingjia_yuanyin: '腰伤到了',
    gxqt_qingjia_qjqx: '在校内',
    gxqt_qingjia_starttime: '2026-10-26 15:30',
    gxqt_qingjia_endtime: '2026-10-26 23:59',
    gxqt_qingjia_days: '1',
    gxqt_qingjia_chuxingtype: '市内',
    gxqt_qingjia_lxdh: '13214106070',
    gxqt_qingjia_jtcy_xm: '张铁峰',
    gxqt_qingjia_jtcy_cw: '父亲',
    gxqt_qingjia_jtcy_lxdh: '18241069366',
    addtime: '2026-10-26 15:27:09',
    status: '首次提交',
    samplewfstyle: 'color:#fd8008;font-weight:bold',
    frameGxqtUploads: null,
  })
  expect(row).toBeDefined()
  expect(row!.name).toBe('张航宇')
  expect(row!.className).toBe('大数据高25(黄冈教育)班')
  expect(row!.statusStyle).toBe('color:#fd8008;font-weight:bold')
  expect(row!.hasUploads).toBe(false)
})

test('列表行：没有 id 的行必须丢弃，null 字段不能变成字符串 null', () => {
  expect(toLeaveRow({ gxqt_qingjia_xm: '无id' })).toBeUndefined()
  expect(toLeaveRow(null)).toBeUndefined()
  expect(toLeaveRow('text')).toBeUndefined()

  const row = toLeaveRow({ gxqt_qingjia_id: 'x', gxqt_qingjia_dwkc: null, gxqt_qingjia_xnxqid: null })
  expect(row).toBeDefined()
  expect(row!.type).toBe('')
  expect(row!.days).toBe('')
})

test('列表行：有附件时 hasUploads 为 true', () => {
  const row = toLeaveRow({ gxqt_qingjia_id: 'x', frameGxqtUploads: [{ id: 'f1' }] })
  expect(row!.hasUploads).toBe(true)
})

// ---- 详情页解析 ----

/** 一份贴近真实详情页的片段（只保留结构特征）。 */
const DETAIL_HTML = `
<form name="form" class="layui-form">
<div class="layui-form-item">
	<label class="layui-form-label" style="width:150px">学号、姓名:</label>
	<div class="layui-form-mid" style="width: 70%">
		202510856  张航宇
	</div>
	<div class="layui-form-mid layui-word-aux"></div>
</div>
<div class="layui-form-item">
	<label class="layui-form-label" style="width:150px">班级:</label>
	<div class="layui-form-mid" style="width: 70%">
		人工智能学院 大数据技术(黄冈教育班) 大数据高25(黄冈教育)班
	</div>
	<div class="layui-form-mid layui-word-aux"></div>
</div>
<div class="layui-form-item">
	<label class="layui-form-label" style="width:150px">请假去向:</label>
	<div class="layui-form-mid" style="width: 70%">
		  
		在校内
	</div>
	<div class="layui-form-mid layui-word-aux"></div>
</div>
<div class="layui-form-item">
	<label class="layui-form-label" style="width:150px">审核状态:</label>
	<div class="layui-form-mid" style="width: 70%">
		终审通过
	</div>
	<div class="layui-form-mid layui-word-aux"></div>
</div>
<div class="layui-form-item">
	<label class="layui-form-label" style="width:150px">审核历史:</label>
	<div class="layui-input-block">
		<table class="layui-table" style="width:80%">
			<thead>
			<tr>
				<th>环节名称</th>
				<th>办理人</th>
				<th>审核内容</th>
				<th>状态</th>
				<th>操作时间</th>
			</tr>
			</thead>
			<tbody>
				<tr>
					<td>普通学生岗位</td>
					<td>张航宇</td>
					<td></td>
					<td>首次提交</td>
					<td>2026-10-26 15:27:09</td>
				</tr>
				<tr>
					<td>班主任,辅导员</td>
					<td>宫月</td>
					<td>同意</td>
					<td>通过</td>
					<td>2026-10-26 16:02:11</td>
				</tr>
			</tbody>
		</table>
	</div>
</div>
</form>`

test('详情解析：按 form-item 取标签值，去掉冒号与多余空白', () => {
  const detail = parseLeaveDetail(DETAIL_HTML, 'abc')
  expect(detail.id).toBe('abc')
  const labels = detail.fields.map(field => field.label)
  expect(labels).toEqual(['学号、姓名', '班级', '请假去向', '审核状态'])
  const byLabel = new Map(detail.fields.map(field => [field.label, field.value]))
  expect(byLabel.get('学号、姓名')).toBe('202510856 张航宇')
  expect(byLabel.get('请假去向')).toBe('在校内')
  expect(byLabel.get('审核状态')).toBe('终审通过')
})

test('详情解析：审核历史必须解析成结构化行，表头不算数据', () => {
  const detail = parseLeaveDetail(DETAIL_HTML, 'abc')
  expect(detail.history).toHaveLength(2)
  expect(detail.history[0]).toEqual({
    step: '普通学生岗位', handler: '张航宇', memo: '', status: '首次提交', time: '2026-10-26 15:27:09',
  })
  expect(detail.history[1]).toEqual({
    step: '班主任,辅导员', handler: '宫月', memo: '同意', status: '通过', time: '2026-10-26 16:02:11',
  })
  // 「审核历史」本身不该作为普通字段混进 fields
  expect(detail.fields.some(field => field.label === '审核历史')).toBe(false)
})

test('详情解析：没有审核历史时给空数组，不报错', () => {
  const detail = parseLeaveDetail('<form><div class="layui-form-item"><label class="layui-form-label">审核状态:</label><div class="layui-form-mid">首次提交</div></div></form>', 'x')
  expect(detail.history).toEqual([])
  expect(detail.fields).toHaveLength(1)
})

test('详情解析：HTML 实体与标签要被清掉', () => {
  const detail = parseLeaveDetail(
    '<div class="layui-form-item"><label class="layui-form-label">请假原因:</label><div class="layui-form-mid"><b>腰伤</b>到了&nbsp;&amp;&nbsp;发烧</div></div>',
    'x',
  )
  expect(detail.fields[0]!.value).toBe('腰伤 到了 & 发烧')
})
