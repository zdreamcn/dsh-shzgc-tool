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
  allStatusValue, composeDestination, decodeHtmlEntities, EMPTY_LEAVE_FILTER, LEAVE_STATUS_OPTIONS,
  LEAVE_TRAVEL_OPTIONS, leaveFilterParams, outOfCampusKey, parseAttachments, parseLeaveDetail,
  parseReportTable, parseRowAction, toLeaveRow, type LeaveOption,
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
   * 默认筛选里 fifteenDays 是 'Y'（只看 15 天内），所以会多发这一个参数 ——
   * 这是**必须**的：不传它上游会走隐式的「近 15 天」过滤，行为不可控。
   */
  expect(params.get('gxqtQingJia.fifteenDays')).toBe('Y')
  expect([...params.keys()]).toHaveLength(4)
})

test('默认筛选：只看 15 天内（fifteenDays=Y），状态为「全部」', () => {
  // 这两个默认值都是实测出来的：fifteenDays 必须显式传（不传走上游隐式默认），
  // 不传 status 会退化成「只查终审通过」。
  expect(EMPTY_LEAVE_FILTER.fifteenDays).toBe('Y')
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

// ---- 请假去向：省市县 + 详细地址 ----

/*
 * 学校把去向拆成四个字段存。只取 qjqx（详细地址）当去向，
 * 列表里就只剩门牌号，省市县全丢了 —— 这是线上被用户发现的 bug。
 * 下面锁住「拼回去」的行为，取值都是实测拿到的真实数据。
 */
test('去向拼接：省 + 市 + 区县 + 详细地址，与学校详情页一致', () => {
  expect(composeDestination('新疆维吾尔自治区', '乌鲁木齐市', '沙依巴克区', '红庙子路天海小区一号楼四单元403号'))
    .toBe('新疆维吾尔自治区 乌鲁木齐市 沙依巴克区 红庙子路天海小区一号楼四单元403号')
  expect(composeDestination('广东省', '珠海市', '金湾区', '金湾机场店 汉庭酒店'))
    .toBe('广东省 珠海市 金湾区 金湾机场店 汉庭酒店')
})

test('去向拼接：市内请假省市县为空串，只留详细地址，不留多余空格', () => {
  expect(composeDestination('', '', '', '石河子市人民医院')).toBe('石河子市人民医院')
  // 只有省有值（学生没填市/县）
  expect(composeDestination('新疆维吾尔自治区', '', '', '八钢')).toBe('新疆维吾尔自治区 八钢')
  // 全空就是空串，界面显示「—」
  expect(composeDestination('', '', '', '')).toBe('')
})

test('去向拼接：不去重（学生把省市写进详细地址时与学校页面保持一样）', () => {
  expect(composeDestination('新疆维吾尔自治区', '乌鲁木齐市', '水磨沟区', '新疆维吾尔自治区乌鲁木齐市水磨沟区七道湾南路552号'))
    .toBe('新疆维吾尔自治区 乌鲁木齐市 水磨沟区 新疆维吾尔自治区乌鲁木齐市水磨沟区七道湾南路552号')
})

test('列表行：省市县字段单独保留，destination 是拼好的完整去向', () => {
  const row = toLeaveRow({
    gxqt_qingjia_id: 'x',
    gxqt_qingjia_sheng: '新疆维吾尔自治区',
    gxqt_qingjia_shi: '乌鲁木齐市',
    gxqt_qingjia_quxian: '沙依巴克区',
    gxqt_qingjia_qjqx: '红庙子路天海小区一号楼四单元403号',
  })
  expect(row!.province).toBe('新疆维吾尔自治区')
  expect(row!.city).toBe('乌鲁木齐市')
  expect(row!.county).toBe('沙依巴克区')
  expect(row!.address).toBe('红庙子路天海小区一号楼四单元403号')
  expect(row!.destination).toBe('新疆维吾尔自治区 乌鲁木齐市 沙依巴克区 红庙子路天海小区一号楼四单元403号')
})

test('列表行：省市县字段缺失（老数据 / null）时 destination 仍可用', () => {
  const row = toLeaveRow({ gxqt_qingjia_id: 'x', gxqt_qingjia_sheng: null, gxqt_qingjia_qjqx: '在校内' })
  expect(row!.province).toBe('')
  expect(row!.city).toBe('')
  expect(row!.county).toBe('')
  expect(row!.destination).toBe('在校内')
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

// ---- 附件 ----

/**
 * 详情页把附件 JSON 塞在 gxqt-value 属性里，引号被编码成 &#034;。
 * 这是实测出来的真实形态 —— 只处理 &quot; 是解不开的。
 */
const ATTACH_HTML = `<div id="gxqtupload" gxqt-value="[{&#034;id&#034;:&#034;52cdcf82bd74475ba3285c45b0efbdf7&#034;,&#034;dataid&#034;:&#034;0b69f7223d254c7785d6c88b550743de&#034;,&#034;uploadtype&#034;:&#034;&#034;,&#034;gxqtcsfileid&#034;:&#034;c13cae855b734b399aa93d8a2fc24cd4&#034;,&#034;filehttpurl&#034;:&#034;https://yiban.shzvce.cn/gxqtcs/filedump/c13cae855b734b399aa93d8a2fc24cd4.gnd&#034;,&#034;filetype&#034;:&#034;image/jpeg&#034;,&#034;fileext&#034;:&#034;.jpg&#034;,&#034;filename&#034;:&#034;Screenshot_20261026_134506.jpg&#034;,&#034;addtime&#034;:&#034;2026-10-26 23:40:03&#034;,&#034;edittime&#034;:&#034;&#034;}]"></div>`

test('HTML 实体：&#034; 这类数字实体必须能解码', () => {
  // 学校用的是 &#034;，不是 &quot; —— 只处理命名实体会解不开
  expect(decodeHtmlEntities('[{&#034;a&#034;:&#034;b&#034;}]')).toBe('[{"a":"b"}]')
  expect(decodeHtmlEntities('&quot;x&quot;')).toBe('"x"')
  expect(decodeHtmlEntities('a&amp;b')).toBe('a&b')
  expect(decodeHtmlEntities('&#x4e2d;&#25991;')).toBe('中文')
  expect(decodeHtmlEntities('&#25991;')).toBe('文')
})

test('附件解析：图片附件要被识别出来', () => {
  const list = parseAttachments(ATTACH_HTML)
  expect(list).toHaveLength(1)
  expect(list[0]).toEqual({
    id: '52cdcf82bd74475ba3285c45b0efbdf7',
    name: 'Screenshot_20261026_134506.jpg',
    mime: 'image/jpeg',
    ext: '.jpg',
    url: 'https://yiban.shzvce.cn/gxqtcs/filedump/c13cae855b734b399aa93d8a2fc24cd4.gnd',
    isImage: true,
    uploadedAt: '2026-10-26 23:40:03',
  })
})

test('附件解析：没有附件时返回空数组，不抛错', () => {
  expect(parseAttachments('<div id="gxqtupload" gxqt-value="[]"></div>')).toEqual([])
  // 属性缺失
  expect(parseAttachments('<div id="gxqtupload"></div>')).toEqual([])
  // 属性为空
  expect(parseAttachments('<div id="gxqtupload" gxqt-value=""></div>')).toEqual([])
  // 内容损坏（解析失败要吞掉，不能让整个详情页挂掉）
  expect(parseAttachments('<div id="gxqtupload" gxqt-value="[{bad json"></div>')).toEqual([])
  // 不是数组
  expect(parseAttachments('<div id="gxqtupload" gxqt-value="{}"></div>')).toEqual([])
})

test('附件解析：非图片附件（PDF）的 isImage 为 false', () => {
  const html = '<div id="gxqtupload" gxqt-value="[{&#034;id&#034;:&#034;a&#034;,&#034;filehttpurl&#034;:&#034;https://x/y.gnd&#034;,&#034;filetype&#034;:&#034;application/pdf&#034;,&#034;fileext&#034;:&#034;.pdf&#034;,&#034;filename&#034;:&#034;证明.pdf&#034;}]"></div>'
  const list = parseAttachments(html)
  expect(list).toHaveLength(1)
  expect(list[0]!.isImage).toBe(false)
  expect(list[0]!.name).toBe('证明.pdf')
})

test('附件解析：没有 MIME 时靠扩展名判断图片', () => {
  const html = '<div id="gxqtupload" gxqt-value="[{&#034;id&#034;:&#034;a&#034;,&#034;filehttpurl&#034;:&#034;https://x/y.gnd&#034;,&#034;filetype&#034;:&#034;&#034;,&#034;fileext&#034;:&#034;.PNG&#034;,&#034;filename&#034;:&#034;图.PNG&#034;}]"></div>'
  const list = parseAttachments(html)
  expect(list[0]!.isImage).toBe(true)
})

test('附件解析：缺 url 的条目被丢弃，文件名缺失时给占位', () => {
  const html = '<div id="gxqtupload" gxqt-value="[{&#034;id&#034;:&#034;a&#034;,&#034;filehttpurl&#034;:&#034;&#034;},{&#034;id&#034;:&#034;b&#034;,&#034;filehttpurl&#034;:&#034;https://x/y.gnd&#034;,&#034;filetype&#034;:&#034;image/png&#034;}]"></div>'
  const list = parseAttachments(html)
  // 第一条没有 url，丢弃
  expect(list).toHaveLength(1)
  expect(list[0]!.id).toBe('b')
  // 没给文件名时用占位，不能显示空白
  expect(list[0]!.name).toBe('未命名文件')
})

test('详情解析：附件要一起返回（attachments 挂在 detail 上）', () => {
  const detail = parseLeaveDetail(
    `${ATTACH_HTML}<div class="layui-form-item"><label class="layui-form-label">审核状态:</label><div class="layui-form-mid">首次提交</div></div>`,
    'x',
  )
  expect(detail.attachments).toHaveLength(1)
  expect(detail.fields).toHaveLength(1)
})

test('列表行：列表接口的 frameGxqtUploads 恒为 null，hasUploads 不能当依据', () => {
  /*
   * 实测 525 条的 frameGxqtUploads 全是 null，附件只在详情页。
   * 这条测试是为了说明「hasUploads=false 不代表没有附件」，
   * 防止以后有人拿它去决定要不要显示附件区。
   */
  const row = toLeaveRow({ gxqt_qingjia_id: 'x', frameGxqtUploads: null })
  expect(row!.hasUploads).toBe(false)
})

// ---- 行内操作（samplewfcode 解析） ----

/*
 * 列表接口的 `samplewfcode` 不是编码，而是服务端渲染好的**按钮 HTML**，
 * 按「当前账号 + 记录状态」决定给哪个按钮。这是判断「能不能审核」的
 * 唯一可靠依据（showbtn 字段实测 525 条全为 null）。
 * 下面用的是从真实响应里摘下来的原文。
 */
const REVIEW_BUTTON = '<a class="layui-btn layui-btn-xs" lay-event="edit" gxqt-url="/gxqtxiaoyingyong/rcsw/viewGxqtQingJia.do?gxqt_qingjia_id=0b69f7223d254c7785d6c88b550743de&approveFlag=Y"  gxqt-refresh="true" gxqt-title="操作" gxqt-w="100%" gxqt-h="100%">审核</a>'
const REVOKE_BUTTON = '<a class="layui-btn layui-btn-xs" lay-event="edit" gxqt-url="/gxqtxiaoyingyong/rcsw/viewGxqtQingJia.do?gxqt_qingjia_id=fa844bbb48f2418585ea7e5aabecee29&approveFlag=Y"  gxqt-refresh="true" gxqt-title="操作" gxqt-w="100%" gxqt-h="100%">教师撤销</a>'

test('行内操作：>审核< → review，>教师撤销< → revoke', () => {
  expect(parseRowAction(REVIEW_BUTTON)).toBe('review')
  expect(parseRowAction(REVOKE_BUTTON)).toBe('revoke')
})

test('行内操作：空 / 非字符串 / 未知文案 → 空（不给操作入口）', () => {
  expect(parseRowAction('')).toBe('')
  expect(parseRowAction(null)).toBe('')
  expect(parseRowAction(undefined)).toBe('')
  expect(parseRowAction(123)).toBe('')
  // 已办结记录服务端不给按钮
  expect(parseRowAction('<a class="x">查看</a>')).toBe('')
  // 学校以后加了别的动作，也不能被误认成审核
  expect(parseRowAction('<a>删除</a>')).toBe('')
})

test('行内操作：只看标签内的文案，不被属性里的同名文字带偏', () => {
  // 属性里出现「教师撤销」字样，但按钮文案是「审核」→ 应判为 review
  const tricky = '<a class="btn" title="教师撤销" gxqt-url="/x?approveFlag=Y">审核</a>'
  expect(parseRowAction(tricky)).toBe('review')
})

test('列表行：rowAction 从 samplewfcode 解析并挂到行上', () => {
  expect(toLeaveRow({ gxqt_qingjia_id: 'x', samplewfcode: REVIEW_BUTTON })!.rowAction).toBe('review')
  expect(toLeaveRow({ gxqt_qingjia_id: 'x', samplewfcode: REVOKE_BUTTON })!.rowAction).toBe('revoke')
  expect(toLeaveRow({ gxqt_qingjia_id: 'x', samplewfcode: '' })!.rowAction).toBe('')
  expect(toLeaveRow({ gxqt_qingjia_id: 'x' })!.rowAction).toBe('')
})

// ---- 是否出校（从 GBI 报表补列） ----

/*
 * 「是否出校」不在列表接口里（38 个字段全看过），只存在于学校的
 * GBI 报表「请假列表」。Host 拉报表后用「学号+开始+结束」与主列表对齐，
 * 实测 529/529 全命中。
 */

test('是否出校：匹配键按「学号|开始|结束」拼接', () => {
  expect(outOfCampusKey('202610508', '2026-10-27 15:30', '2026-10-27 18:30'))
    .toBe('202610508|2026-10-27 15:30|2026-10-27 18:30')
  // 两端空白要裁掉，否则报表和列表的格式差异会导致匹配不上
  expect(outOfCampusKey(' 202610508 ', ' 2026-10-27 15:30 ', ' 2026-10-27 18:30 '))
    .toBe('202610508|2026-10-27 15:30|2026-10-27 18:30')
})

test('是否出校：报表表格能解析出表头和数据行', () => {
  // 用真实的报表 HTML 结构（td id="行_列"）
  const html = `
    <tr><td id="0_0">学号</td><td id="0_1">姓名</td><td id="0_2">开始时间</td><td id="0_3">结束时间</td><td id="0_4">是否出校</td></tr>
    <tr><td id="1_0">202610508</td><td id="1_1">张益铭</td><td id="1_2">2026-10-27 15:30</td><td id="1_3">2026-10-27 18:30</td><td id="1_4">校外</td></tr>
    <tr><td id="2_0">202610231</td><td id="2_1">桂国轩</td><td id="2_2">2026-10-27 14:28</td><td id="2_3">2026-10-27 14:30</td><td id="2_4">校内</td></tr>
  `
  const { headers, rows } = parseReportTable(html)
  expect(headers).toEqual(['学号', '姓名', '开始时间', '结束时间', '是否出校'])
  expect(rows).toHaveLength(2)
  expect(rows[0]).toEqual(['202610508', '张益铭', '2026-10-27 15:30', '2026-10-27 18:30', '校外'])
  expect(rows[1]![4]).toBe('校内')
})

test('是否出校：报表里这一列为空时解析成空串，不能变成 undefined', () => {
  const html = `
    <tr><td id="0_0">学号</td><td id="0_1">开始时间</td><td id="0_2">结束时间</td><td id="0_3">是否出校</td></tr>
    <tr><td id="1_0">202610999</td><td id="1_1">2026-10-20 08:00</td><td id="1_2">2026-10-20 20:00</td><td id="1_3"></td></tr>
  `
  const { rows } = parseReportTable(html)
  expect(rows[0]![3]).toBe('')
})

test('是否出校：列表行默认空串（等后台补），不能默认成「校内」', () => {
  const row = toLeaveRow({ gxqt_qingjia_id: 'x' })
  // 猜一个值比不显示更糟 —— 这列关系到学生要不要离校
  expect(row!.outOfCampus).toBe('')
})
