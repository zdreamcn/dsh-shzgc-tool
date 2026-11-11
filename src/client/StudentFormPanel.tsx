/**
 * 「本地自建数据」的 71 字段表单。
 *
 * ## 为什么单独一个文件
 *
 * 71 个字段 + 7 类可维护字典 + 省市区联动，塞进 StudentProfileView
 * 会让那个文件失控。这里只负责「编辑一条记录」，列表仍在原处。
 *
 * ## 控件怎么选
 *
 * 按 `StudentFieldDef.kind` 决定：下拉 / 日期 / 文本 / 多行 / 自动带出。
 * 不逐个字段写判断 —— 那样加字段要改两处，容易漏。
 *
 * ## 分组
 *
 * 71 个字段平铺太长，按语义分 6 组。分组只影响**界面呈现**，
 * 不影响存储（数据库还是一张表）。
 */
import { useEffect, useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { matchLocalMajorCode } from './student-source.ts'
import { RegionPicker, joinRegion, splitRegion } from './RegionPicker.tsx'
import { computeHukouFlags } from './hukou-rules.ts'
import { ComboSelect, COMBO_STYLE } from './ComboSelect.tsx'
import { DatePicker } from './DatePicker.tsx'
import {
  cleanFieldValue, STUDENT_FIELDS, type StudentFieldDef, type StudentFieldKey,
} from '../local-student-schema.ts'

/** 表单值：字段键 → 字符串。 */
export type StudentForm = Partial<Record<StudentFieldKey, string>>

/**
 * 选项卡分组（需求给定的 7 个）。
 *
 * 分组只影响**界面呈现**，数据库仍是一张表 —— 这样调整归类不用改存储。
 * 每个字段必须出现在某一组里，否则不会渲染（之前 villageName 就漏过）。
 */
/**
 * 字段的布局规则（需求逐条给定）。
 *
 * 网格默认 `repeat(auto-fill, minmax(260px,1fr))`，字段平均铺开。
 * 有些字段需要特殊处理：
 *
 * | 规则 | 适用字段 | 原因 |
 * |---|---|---|
 * | 占整行 | 高考报名省市区、三个地址 | 省市区三级下拉并排，半栏会截断文字 |
 * | 占整行 + 左右留白 | 备注 | 需求：宽度占满界面、左右各留 10% |
 *
 * 「几个字段排一行」用 `ROWS` 表达 —— 比给每个字段标宽度更直观，
 * 也不会因为网格自适应算出奇怪的列数。
 */
const FULL_ROW = new Set<string>([
  'examProvince',   // 高考报名省市区：三级下拉并排，半栏放不下
  'idCardAddress',  // 身份证地址
  'hukouAddress',   // 户口本地址
  'homeAddress',    // 现居住家庭地址
])

/** 备注：占满整行，但左右各留 10% 空白（需求）。 */
const WIDE_ROW = new Set<string>(['note'])

/**
 * 需要「排在同一行」的字段组（需求 6~9）。
 *
 * 每组内的字段等分宽度。实现上把一组包进 `grid-column:1/-1` 的容器
 * 再分列 —— 这样不受外层网格列数影响，任何屏宽都对齐。
 */
const ROWS: readonly (readonly string[])[] = [
  ['fatherName', 'fatherPhone', 'fatherWork'],            // 父亲
  ['motherName', 'motherPhone', 'motherWork'],            // 母亲
  ['guardianName', 'guardianPhone'],                      // 监护人
  ['villageName', 'villagePhone'],                        // 村干部
]

/** 字段 → 它所在的行组下标。 */
const ROW_OF = new Map<string, number>()
ROWS.forEach((row, index) => { row.forEach(key => ROW_OF.set(key, index)) })

const GROUPS: { title: string; keys: StudentFieldKey[] }[] = [
  {
    title: '基础信息',
    /*
     * 学籍、班级、宿舍、辅导员这些都归到「基础信息」——
     * 需求把它们放在同一个选项卡里，属于「学生在校的基本身份」。
     * 性别、出生日期、专业代码是 computed（只读）。
     */
    keys: [
      'photo', 'studentNo', 'name', 'formerName', 'idCard', 'gender', 'nation', 'birthday',
      'political', 'phone', 'enrollMonth', 'enrollYear', 'currentGrade', 'college', 'major', 'majorCode',
      'className', 'campus', 'dormBuilding', 'dormRoom', 'counselor', 'headTeacher',
      'classDuty', 'schoolLength', 'eduLevel', 'enrollStatus', 'leagueAt', 'partyAt',
    ],
  },
  {
    title: '社媒信息',
    keys: ['wechat', 'qq', 'douyin', 'xiaohongshu'],
  },
  {
    title: '招生信息',
    /* 高考报名地只要三级（regionOnly），不要详细地址 */
    keys: ['examProvince', 'sourceKind', 'admitKind', 'middleSchool', 'enrollScore', 'examNo', 'noticeNo'],
  },
  {
    title: '户籍与地址',
    /*
     * 顺序：身份证 → 户口本 → 现居住 → 籍贯。
     * 户口本地址是三个户籍判断的依据，必须能被用户先填；
     * 它和现居住都带「同身份证地址」勾选框。
     */
    keys: ['idCardAddress', 'hukouAddress', 'homeAddress', 'birthplace', 'hukouKind', 'policeStation', 'xinjiangHukou', 'southXinjiang', 'bingtuanHukou'],
  },
  {
    title: '家校联系',
    keys: ['familyKind', 'fatherName', 'fatherPhone', 'fatherWork', 'motherName', 'motherPhone', 'motherWork', 'guardianName', 'guardianPhone', 'villageName', 'villagePhone'],
  },
  {
    title: '资助与缴费',
    keys: ['bankCard', 'bankNo', 'bankName', 'tuitionFee', 'dormFee', 'bookFee', 'disabled', 'dibao', 'povertyMonitor', 'veteran', 'difficultyLevel', 'grantLevel'],
  },
  {
    title: '备注',
    keys: ['note'],
  },
]

/** 字段定义按 key 索引，渲染时用。 */
const BY_KEY = new Map(STUDENT_FIELDS.map(field => [field.key, field] as const))

/**
 * 字段 → 所属选项卡标题。
 *
 * 保存校验失败时，界面用它告诉用户「这个字段在哪个选项卡里」——
 * 71 个字段分 7 页，只说「学号未填写」用户还得自己翻。
 */
export const GROUP_OF = new Map<StudentFieldKey, string>(
  GROUPS.flatMap(group => group.keys.map(key => [key, group.title] as const)),
)

/**
 * 「同身份证地址」勾选框（需求）。
 *
 * 勾选框挂在 **户口本地址** 和 **现居住地址** 上，来源统一是身份证地址。
 * **身份证地址自己不带勾选框** —— 它是被同步的那一方。
 *
 * 之前误把勾选框挂在身份证地址上（方向反了），所以用户在户口本/现居住
 * 后面根本看不到。
 */
const SYNC_SOURCE: StudentFieldKey = 'idCardAddress'

/** 哪些字段带「同身份证地址」勾选框。 */
const HAS_SYNC = new Set(['hukouAddress', 'homeAddress'])

/** 新疆的「自治区直辖县级行政区划」判定见 hukou-rules.ts（对前缀容错）。 */

/** 民族等字典由外部传入（来自数据库）。 */
export type DictMap = Record<string, string[]>

/**
 * 「上级 → 下级」的反向索引，用于换上级时清空下级。
 *
 * 数据源是 schema 里的 `dependsOn`，不另写一份清单 ——
 * 加新字段时只要写 dependsOn，联动自动生效。
 */
const DEPENDENTS_OF = new Map<string, StudentFieldKey[]>()
for (const field of STUDENT_FIELDS) {
  if (field.dependsOn === undefined) continue
  const list = DEPENDENTS_OF.get(field.dependsOn) ?? []
  list.push(field.key as StudentFieldKey)
  DEPENDENTS_OF.set(field.dependsOn, list)
}

/** 照片相对路径 → 同源代理 URL（照片在 C 盘，不在静态资源里）。 */
export function photoSrc(relative: string): string {
  return `${CODEX_UI_API_ENDPOINTS.studentCloud}?${new URLSearchParams({ mode: 'photo', path: relative })}`
}

export function StudentFormPanel({
  t, form, dicts, nodes, fieldErrors, pendingPhoto, onChange, onChangeMany, onBlurField,
  onPickPhoto, onPreviewPhoto, onSave, onCancel, busy, error, onSync,
  readOnly, editing, onToggleEdit, yibanSlot, topTab = 'cloud', onTopTabChange,
}: {
  t: TranslateNS<typeof NS>
  form: StudentForm
  dicts: DictMap
  /** 层级节点（学院/专业/班级/宿舍楼/宿舍号），用于联动的下拉选项。 */
  nodes: readonly { id: string; kind: string; name: string; parentId: string }[]
  /** 字段级校验错误：字段键 → 提示，显示在对应输入框下面。 */
  fieldErrors: Record<string, string>
  /**
   * 待保存的照片（只在前端暂存，还没落盘）。
   *
   * 需求：照片可以先选，保存时才判定学号。
   * 所以选完先放这里做预览，保存时由上层按当时的学号写文件。
   */
  pendingPhoto?: { base64: string; ext: string; preview: string }
  onChange: (key: StudentFieldKey, value: string) => void
  /**
   * 一次写入多个字段。
   *
   * 户籍三项要跟户口本地址**同时**写：连发多次 onChange 时，
   * React 批处理会让每个回调都基于同一份旧快照，后写的把先写的盖掉 ——
   * 算得出来也会被覆盖成旧值。
   */
  onChangeMany?: (patch: Partial<Record<StudentFieldKey, string>>) => void
  /** 字段失焦时触发即时校验（需求：不等点保存）。 */
  onBlurField: (key: StudentFieldKey, value: string) => void
  /** 选/清除待保存的照片（传 undefined 表示清除）。 */
  onPickPhoto: (photo: { base64: string; ext: string; preview: string } | undefined) => void
  /**
   * 点开照片看大图（需求）。
   *
   * 传的是**图片地址**而不是学生 id —— 因为「待保存」那张还没落盘，
   * 只有浏览器内存里的 data URL，拿 id 找不到。
   */
  onPreviewPhoto: (src: string, name: string) => void
  onSave: () => void
  onCancel: () => void
  busy: boolean
  error: string
  /** 「同身份证地址」勾选后批量写入多个字段。 */
  onSync: (key: StudentFieldKey, value: string) => void
  /**
   * 只读模式（需求：详情弹框默认只读）。
   *
   * 为 true 时所有控件禁用、不显示校验错误、隐藏照片选择按钮，
   * 底部按钮换一套（见 editing / onToggleEdit）。
   */
  readOnly: boolean
  /**
   * 是否处于「编辑」状态。
   *
   * 只读时是 `false`，用户点了「切换编辑状态」后变 `true`。
   * 注意它和 `readOnly` 不是反义词 —— 新增时 readOnly=false 且 editing=true，
   * 但详情弹框里两者是互斥的。
   */
  editing: boolean
  /** 点「切换编辑状态」/「取消编辑」。 */
  onToggleEdit: () => void
  /**
   * 「易班信息」内容（需求）。
   *
   * 传 undefined 表示**不显示**这个选项卡 —— 新增弹框就是这种情况
   *（还没有这个人，去易班查没有意义）。
   */
  yibanSlot?: React.ReactNode
  /** 当前是哪个顶层选项卡。 */
  topTab?: 'cloud' | 'yiban'
  onTopTabChange?: (tab: 'cloud' | 'yiban') => void
}) {
  /** 当前展开的分组（一次只看一组，71 个字段平铺太长）。 */
  const [openGroup, setOpenGroup] = useState(0)
  /**
   * 刚刚被「自动填充」的字段（用于闪一下边框）。
   *
   * 需求：选完入学年级后，当前年级会自动同步成一样的值，
   * 但用户看不出是被改了还是原本就有值 —— 所以边框闪 1~2 次提示。
   *
   * 存字段 key；定时器到点清空，动画结束后恢复常态。
   */
  const [flashField, setFlashField] = useState('')
  useEffect(() => {
    if (flashField === '') return
    /* 0.6 秒和 CSS 动画时长一致；到点清掉，下次还能再闪 */
    const timer = setTimeout(() => setFlashField(''), 600)
    return () => clearTimeout(timer)
  }, [flashField])

  const group = GROUPS[openGroup] ?? GROUPS[0]!

  /*
   * 身份证自动带出性别与生日（需求）。
   *
   * 只在用户**改身份证**时触发，且有值才覆盖 ——
   * 已经手工改过性别的记录不会被一次误触抹掉。
   */
  const setIdCard = (value: string): void => {
    onChange('idCard', value)
    const normalized = value.trim()
    // 18 位：第 17 位奇数为男、偶数为女；出生日期在第 7~14 位
    if (/^\d{17}[\dXx]$/.test(normalized)) {
      const genderDigit = Number(normalized[16])
      if (Number.isFinite(genderDigit)) onChange('gender', genderDigit % 2 === 1 ? '男' : '女')
      const y = normalized.slice(6, 10)
      const m = normalized.slice(10, 12)
      const d = normalized.slice(12, 14)
      onChange('birthday', `${y}-${m}-${d}`)
      return
    }
    // 15 位：第 15 位奇偶判性别；出生日期是 7~12 位的 YYMMDD（19xx）
    if (/^\d{15}$/.test(normalized)) {
      const genderDigit = Number(normalized[14])
      if (Number.isFinite(genderDigit)) onChange('gender', genderDigit % 2 === 1 ? '男' : '女')
      const y = `19${normalized.slice(6, 8)}`
      const m = normalized.slice(8, 10)
      const d = normalized.slice(10, 12)
      onChange('birthday', `${y}-${m}-${d}`)
    }
  }

  /**
   * 改户口本地址，并连带重算三项户籍判断。
   *
   * 规则本身在 `hukou-rules.ts`，这里只管**怎么写回去**。
   *
   * ## 为什么一次写四个字段，而不是连发四次 onChange
   *
   * 以前是 `onChange('hukouAddress')` + `onChange('xinjiangHukou')` + … 连发四次。
   * 外层是 `setEditing(prev => ({ ...prev, [key]: value }))`，四次都在同一次事件里，
   * React 批处理时**每个回调拿到的是同一份 prev 快照**，后写的会覆盖先写的 ——
   * 算得出来，也可能被覆盖成旧值。改成一次交一个 patch，从根上没有这个窗口。
   */
  const setHukouAddress = (next: string): void => {
    const flags = computeHukouFlags(next)
    if (onChangeMany !== undefined) {
      onChangeMany({ hukouAddress: next, ...flags })
      return
    }
    /* 调用方没给批量接口时（理论上不会发生）退回逐个写，行为仍然正确。 */
    onChange('hukouAddress', next)
    onChange('xinjiangHukou', flags.xinjiangHukou)
    onChange('southXinjiang', flags.southXinjiang)
    onChange('bingtuanHukou', flags.bingtuanHukou)
  }

  /**
   * 算出一个字段的可选项。
   *
   * - 扁平字典（民族/入学年级）：直接取 dicts[category]
   * - 层级字段（学院/专业/班级/宿舍楼/宿舍号）：从 nodes 里按 kind 取；
   *   有 dependsOn 的还要按**上级当前选中的值**过滤
   *   （选了「装备制造学院」，专业就只列这个学院的）
   */
  const fieldOptions = (field: StudentFieldDef): string[] => {
    if (field.nodeKind === undefined) return dicts[field.dictCategory ?? ''] ?? []
    const pool = nodes.filter(node => node.kind === field.nodeKind)
    if (field.dependsOn === undefined) return pool.map(node => node.name)

    const parentName = (form[field.dependsOn as StudentFieldKey] ?? '').trim()
    /* 上级没选 → 下级不给选项（避免一次列出全校几百个班级） */
    if (parentName === '') return []

    /*
     * 存的是名字不是 id（导出可直接读），所以要先把上级名字翻成 id。
     * 上级种类从 schema 拿（dependsOn 指向的字段自己带 nodeKind），
     * 不用在这里硬编码「哪个字段配哪种 kind」。
     */
    const parentKind = BY_KEY.get(field.dependsOn as StudentFieldKey)?.nodeKind
    const parent = nodes.find(node => node.name === parentName
      && (parentKind === undefined || node.kind === parentKind))
    if (parent === undefined) return []
    return pool.filter(node => node.parentId === parent.id).map(node => node.name)
  }

  /** 按字段类型渲染控件。 */
  const renderField = (field: StudentFieldDef): React.ReactNode => {
    const value = form[field.key] ?? ''
    const isName = field.kind === 'name'
    /** 这个字段的校验错误（空串表示没错误）。 */
    const errorFor = fieldErrors[field.key] ?? ''
    /**
     * 「同身份证地址」勾选框是否打勾。
     *
     * 状态**不单独存**，而是由「本字段的值 == 身份证地址」推出来。
     * 这样用户勾上后又手工改了本字段，勾选框会自动弹起 ——
     * 不会出现「勾着但内容不一样」这种自相矛盾的状态。
     */
    const sourceValue = form[SYNC_SOURCE] ?? ''
    const sameAs = HAS_SYNC.has(field.key) && value !== '' && value === sourceValue
    return <div className="dcu-stf-field" data-key={field.key} key={field.key}
      data-flash={flashField === field.key ? 'true' : undefined}
      data-readonly={readOnly ? 'true' : undefined}
      /*
       * 只读时给控件加 inert：浏览器层面直接禁止聚焦/点击/输入，
       * 比逐个控件传 disabled 稳妥（字段有 input/select/textarea/
       * ComboSelect/三级联动/照片按钮，逐个改容易漏）。
       *
       * 用 spread 而不是直接写 `inert={...}`：React 18 的类型定义里
       * 还没有这个属性（React 19 才正式支持），但浏览器已经实现了。
       */
      {...(readOnly ? { inert: '' } : {})}>
      <label>
        {field.label}
        {field.required === true && <span className="dcu-stf-req">*</span>}
      </label>
      <div className="dcu-stf-control">
        {/*
          自动计算字段（需求）：性别、出生日期由身份证算；
          是否新疆户籍、是否南疆由户口本地址算。**界面只读**。
          值本身在 setField 里算好写进表单，这里只负责展示。
        */}
        {field.kind === 'computed' && (
          <span className="dcu-stf-locked" data-dcu-stf-computed={field.key}>
            {value === '' ? '（自动计算）' : value}
          </span>
        )}
        {field.kind === 'select' && (
          <select value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)}
            /* 下拉选完即算「失焦」，立刻校验 */
            onBlur={event => {
                const raw = event.target.value
                const cleaned = cleanFieldValue(field.key, raw)
                // 有变化才回写，避免每次失焦都触发一次渲染
                if (cleaned !== raw) onChange(field.key, cleaned)
                onBlurField(field.key, cleaned)
              }}>
            <option value="">（未填）</option>
            {(field.options ?? []).map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        )}
        {field.kind === 'dict' && (
          /*
           * 选项来自数据库，两种来源：
           *   - nodeKind（学院/专业/班级/宿舍楼/宿舍号）：来自层级节点表，
           *     **按上级过滤** —— 选了学院，专业下拉里就只剩这个学院的
           *   - dictCategory（民族/入学年级）：扁平字典，直接列全部
           *
           * 用自建的 ComboSelect 而不是 `<datalist>`：后者的候选面板
           * **样式和滚动全由浏览器控制**，民族 56 项展开后滚不动、
           * 也拉不动（CSS 管不到原生弹层）。自建面板才能做出滚动条。
           *
           * 仍然允许直接输入字典里没有的值 —— 老师录数据时经常遇到，
           * 不该卡在那里。
           */
          <ComboSelect
            value={value}
            options={fieldOptions(field)}
            testId={field.key}
            onChange={next => {
              onChange(field.key, next)
              /* 换了上级（学院/宿舍楼）就把下级的已选值清掉，避免残留不匹配 */
              for (const child of DEPENDENTS_OF.get(field.key) ?? []) onChange(child, '')
              /*
               * 宿舍楼选「未分配」→ 宿舍号**直接填成「未分配」**（用户要求）。
               *
               * 上面的通用逻辑会把它清空，但对「未分配」这组特殊值，
               * 让老师再点一次下拉纯属多余 —— 未分配楼的房间只有一个，
               * 就是「未分配」。
               *
               * 注意这里要放在清除之后，否则又被清掉了。
               */
              if (field.key === 'dormBuilding' && next.trim() === '未分配') {
                onChange('dormRoom', '未分配')
              }
              /*
               * 选完「专业」自动带出「专业代码」（A+B 混合里的 B）。
               * 匹配不上（返回空串）就保持原值不动，让用户手动选。
               */
              if (field.key === 'major' && next.trim() !== '') {
                void matchLocalMajorCode(next).then(code => {
                  if (code !== '') onChange('majorCode', code)
                })
              }
              /*
               * 选完「入学年级」→ 自动填「当前年级」（需求）。
               *
               * 只在这个时刻同步，之后不再覆盖 —— 用户可能手动改成
               * 留级/跳级后的年级，再被冲掉就是 bug 了。
               *
               * 同时让「当前年级」的边框闪一下，否则用户看不出
               * 是自动变的还是本来就有值。
               */
              if (field.key === 'enrollYear' && next.trim() !== '') {
                onChange('currentGrade', next)
                setFlashField('currentGrade')
              }
            }}
            onBlur={next => onBlurField(field.key, next)}
          />
        )}
        {field.kind === 'date' && (
          /*
           * 用统一的 DatePicker（需求：原生日历弹层样式改不了，
           * 换成自己画的面板）。值仍是 `2026-11-03` 字符串，
           * 存储格式没变。
           */
          <DatePicker
            value={value}
            mode="date"
            label={field.label}
            testId={field.key}
            invalid={errorFor !== ''}
            onChange={next => onChange(field.key, next)}
            onBlur={() => onBlurField(field.key, value)}
          />
        )}
        {field.kind === 'yearMonth' && (
          /* 入学年月只要年月，用 month 模式（不显示「日」网格） */
          <DatePicker
            value={value}
            mode="month"
            label={field.label}
            testId={field.key}
            invalid={errorFor !== ''}
            onChange={next => onChange(field.key, next)}
            onBlur={() => onBlurField(field.key, value)}
          />
        )}
        {field.kind === 'textarea' && (
          <textarea rows={3} value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)}
            onBlur={event => {
                const raw = event.target.value
                const cleaned = cleanFieldValue(field.key, raw)
                // 有变化才回写，避免每次失焦都触发一次渲染
                if (cleaned !== raw) onChange(field.key, cleaned)
                onBlurField(field.key, cleaned)
              }} />
        )}
        {field.kind === 'photo' && (
          /*
           * 照片：选文件 → 读成 base64 **先存在表单里**，点保存时才落盘。
           *
           * 为什么不当场上传：照片按学号命名，而用户可能还没填学号。
           * 需求要求「可以先暂时上传，保存时才判定学号有没有加」——
           * 所以这里只做本地预览，base64 暂存在 `pendingPhoto` 里，
           * 保存时由上层按当时的学号写文件。
           *
           * 预览优先用暂存的 base64（新选的照片），否则用已保存的相对路径。
           */
          <span className="dcu-stf-photo">
            {pendingPhoto !== undefined
              ? <button type="button" className="dcu-stf-photo-zoom" data-dcu-stf-photo-preview=""
                data-pending="true" title="点击放大"
                onClick={() => onPreviewPhoto(pendingPhoto.preview, '待保存的照片')}>
                <img src={pendingPhoto.preview} alt="" />
              </button>
              : value === ''
                ? <span className="dcu-stf-photo-empty">（未上传）</span>
                : <button type="button" className="dcu-stf-photo-zoom" data-dcu-stf-photo-preview=""
                  title="点击放大"
                  onClick={() => onPreviewPhoto(photoSrc(value), '照片')}>
                  <img src={photoSrc(value)} alt="" />
                </button>}
            <label className="dcu-stf-photo-pick">
              <input type="file" accept="image/jpeg,image/png" data-dcu-stf-photo-input=""
                onChange={event => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file === undefined) return
                  const ext = file.name.toLowerCase().endsWith('.png') ? 'png' : 'jpg'
                  const reader = new FileReader()
                  reader.onload = () => {
                    const dataUrl = String(reader.result ?? '')
                    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
                    /* 只暂存，不上传 —— 保存时再按学号落盘 */
                    onPickPhoto({ base64, ext, preview: dataUrl })
                  }
                  reader.readAsDataURL(file)
                }} />
              <span>{pendingPhoto !== undefined || value !== '' ? '更换照片' : '选择照片'}</span>
            </label>
            {(pendingPhoto !== undefined || value !== '') && <button type="button" className="dcu-stf-insert"
              onClick={() => onPickPhoto(undefined)}>清除</button>}
          </span>
        )}
        {/*
          省市区三级联动（需求：籍贯、高考报名省市、三个地址都是三级）。

          `regionOnly` 只给三级、不给详细地址（籍贯、高考报名地）；
          `region` 额外带一个详细地址输入。

          户口本地址另外会触发**三个户籍判断的重算**（见 setHukouAddress）。
        */}
        {(field.kind === 'region' || field.kind === 'regionOnly') && (
          <>
            <RegionPicker
              value={splitRegion(value).region}
              levels={3}
              onChange={next => {
                const detail = splitRegion(value).detail
                /* 户口本地址要连带重算户籍判断，其余字段走普通 onChange */
                if (field.key === 'hukouAddress') setHukouAddress(joinRegion(next, detail))
                else onChange(field.key, joinRegion(next, detail))
              }}
            />
            {/* regionOnly（籍贯、高考报名地）只要三级，不给详细地址 */}
            {field.kind === 'region' && <input className="dcu-stf-detail" value={splitRegion(value).detail}
              data-dcu-stf-input={field.key}
              placeholder="详细地址"
              onChange={event => {
                const next = joinRegion(splitRegion(value).region, event.target.value)
                if (field.key === 'hukouAddress') setHukouAddress(next)
                else onChange(field.key, next)
              }}
              onBlur={() => onBlurField(field.key, form[field.key] ?? '')} />}
            {HAS_SYNC.has(field.key) && <>
              <label className="dcu-stf-same">
                <input type="checkbox" data-dcu-stf-same={field.key}
                  checked={sameAs}
                  onChange={event => {
                    /*
                     * 勾上 = 把身份证地址的内容复制到**本字段**。
                     * 取消勾选**不动内容** —— 用户可能只是想去改它，
                     * 清空反而把已经填好的地址弄丢了。
                     *
                     * 复制到户口本地址时同样要重算户籍判断，否则
                     * 「户口本填了新疆」但「是否新疆户籍」还停在否。
                     */
                    if (!event.target.checked) return
                    if (field.key === 'hukouAddress') setHukouAddress(sourceValue)
                    else onSync(field.key, sourceValue)
                  }} />
                <span>同身份证地址</span>
              </label>
            </>}
          </>
        )}
        {['text', 'name', 'idCard', 'decimal', 'digits', 'phone'].includes(field.kind) && (
          <>
            <input value={value} data-dcu-stf-input={field.key}
              inputMode={field.kind === 'phone' || field.kind === 'digits' || field.kind === 'decimal' ? 'numeric' : 'text'}
              onChange={event => {
                if (field.key === 'idCard') setIdCard(event.target.value)
                else onChange(field.key, event.target.value)
              }}
              /* 失焦即校验（需求）：不等点保存就告诉用户哪里不对 */
              onBlur={event => {
                const raw = event.target.value
                const cleaned = cleanFieldValue(field.key, raw)
                // 有变化才回写，避免每次失焦都触发一次渲染
                if (cleaned !== raw) onChange(field.key, cleaned)
                onBlurField(field.key, cleaned)
              }} />
            {/* 少数民族姓名常带间隔符，需求要求提供按钮（省得找输入法） */}
            {isName && <button type="button" className="dcu-stf-insert"
              title="插入间隔符"
              onClick={() => onChange(field.key, `${value}·`)}>插入·</button>}
          </>
        )}
      </div>
      {/*
        校验错误：紧贴输入框下方标红。
        用户改这个字段时上层会清掉对应错误（见 onChange），不会一直红着。
      */}
      {errorFor !== '' && <p className="dcu-stf-err" role="alert" data-dcu-stf-err={field.key}>{errorFor}</p>}
      {field.hint !== undefined && <p className="dcu-stf-hint">{field.hint}</p>}
    </div>
  }

  const groupFields = useMemo(
    () => group.keys.map(key => BY_KEY.get(key)).filter((field): field is StudentFieldDef => field !== undefined),
    [group],
  )

  /**
   * 按布局规则输出字段（需求 2~10）。
   *
   * 三种特殊处理：
   *   - `ROWS` 里的字段组：包进一个占满整行的子网格，组内等分（父亲/母亲/监护人/村干部）
   *   - `FULL_ROW`：单独占整行（省市区、三个地址）
   *   - `WIDE_ROW`：占整行但左右各留 10%（备注）
   *
   * 其余字段正常参与外层网格的自适应排列。
   * 用「已处理的 key 集合」避免同一字段被输出两次。
   */
  const renderLayout = (): React.ReactNode[] => {
    const out: React.ReactNode[] = []
    const handled = new Set<string>()

    for (const field of groupFields) {
      if (handled.has(field.key)) continue

      /* ① 成组排一行 */
      const rowIndex = ROW_OF.get(field.key)
      if (rowIndex !== undefined) {
        const rowKeys = ROWS[rowIndex] ?? []
        const rowFields = rowKeys
          .map(key => groupFields.find(item => item.key === key))
          .filter((item): item is StudentFieldDef => item !== undefined)
        rowFields.forEach(item => handled.add(item.key))
        /* 组内字段数不同，用 data-cols 让 CSS 决定列数 */
        out.push(
          <div className="dcu-stf-row" data-cols={rowFields.length} key={`row-${rowIndex}`}>
            {rowFields.map(renderField)}
          </div>,
        )
        continue
      }

      handled.add(field.key)

      /* ② 占整行 */
      if (FULL_ROW.has(field.key)) {
        out.push(<div className="dcu-stf-row" data-cols={1} key={`full-${field.key}`}>{renderField(field)}</div>)
        continue
      }

      /* ③ 占整行 + 左右留白（备注） */
      if (WIDE_ROW.has(field.key)) {
        out.push(<div className="dcu-stf-wide" key={`wide-${field.key}`}>{renderField(field)}</div>)
        continue
      }

      /* ④ 普通字段 */
      out.push(renderField(field))
    }

    return out
  }

  return <>
    <style>{FORM_STYLE}{COMBO_STYLE}</style>
    {/*
      三段式：选项卡固定 → 字段区**滚动** → 按钮固定。
      外层（模态框内容区）给了确定高度，所以中间那段 `flex:1 + min-height:0
      + overflow-y:auto` 才能真正滚起来。字段再多也不会把按钮顶出屏幕。
    */}
    <div className="dcu-stf-wrap">
      {/* 分组切换（固定） */}
      {/*
        第一层选项卡（需求）：本地资料 / 易班信息。
        只在**详情**里出现 —— 新增时还没有这个人，去易班查没有意义。
        切到「易班信息」时底部按钮也会跟着变（见下面 actions）。
      */}
      {yibanSlot !== undefined && <div className="dcu-stf-top-tabs" data-dcu-stf-top-tabs="">
        <button type="button" data-dcu-stf-top-tab="cloud"
          data-active={topTab === 'cloud'}
          onClick={() => onTopTabChange?.('cloud')}>{t('student.tabCloudData')}</button>
        <button type="button" data-dcu-stf-top-tab="yiban"
          data-active={topTab === 'yiban'}
          onClick={() => onTopTabChange?.('yiban')}>{t('student.tabYibanInfo')}</button>
      </div>}

      {/* 易班信息：整个内容区换掉，不显示本地字段 */}
      {topTab === 'yiban' && yibanSlot !== undefined
        ? <div className="dcu-stf-scroll" data-dcu-stf-scroll="">
          <div className="dcu-stf-yiban" data-dcu-stf-yiban="">
            {yibanSlot}
          </div>
        </div>
        : <>
          <div className="dcu-stf-tabs" data-dcu-stf-tabs="">
            {GROUPS.map((item, index) => <button type="button" key={item.title}
              data-dcu-stf-tab={index} data-active={index === openGroup}
              onClick={() => setOpenGroup(index)}>{item.title}</button>)}
          </div>

          {/* 字段区（只有这里滚） */}
          <div className="dcu-stf-scroll" data-dcu-stf-scroll="">
            <div className="dcu-stf-grid" data-dcu-stf-grid="">
              {renderLayout()}
            </div>
            {error !== '' && <p className="dcu-stf-error" role="alert" data-dcu-stf-error="">{error}</p>}
          </div>
        </>}

      {/*
        底部按钮（需求 A 方案）：只读与编辑两套。

          只读：  [切换编辑状态]                          [关闭]
          编辑：  [保存]  [取消编辑]                       [关闭]

        「保存」占的是「切换编辑状态」原来的位置（左边第一个），
        「取消编辑」是新加的 —— 保存和取消编辑语义相反，不能共用一个位置。
        「关闭」永远在最右，位置稳定。
      */}
      <div className="dcu-stf-actions">
        {/*
          易班信息是只读的教务数据（需求 ⑤），没有「切换编辑」这回事，
          所以切过去时只留「关闭」。
        */}
        {topTab === 'yiban'
          ? null
          : readOnly
            ? <button type="button" className="dcu-ttv-apply" disabled={busy}
              data-dcu-stf-toggle="" onClick={onToggleEdit}>{t('student.toggleEdit')}</button>
            : <>
              <button type="button" className="dcu-ttv-apply" disabled={busy}
                data-dcu-stf-save="" onClick={onSave}>{busy ? t('student.saving') : t('student.doSave')}</button>
              {/*
                「取消编辑」只在详情弹框里有（新增时没有「取消编辑」这个概念，
                只有保存或取消整个新增）。
              */}
              {editing && <button type="button" className="dcu-ttv-reload" disabled={busy}
                data-dcu-stf-cancel-edit="" onClick={onToggleEdit}>{t('student.cancelEdit')}</button>}
            </>}
        <button type="button" className="dcu-ttv-reload" data-dcu-stf-close=""
          onClick={onCancel}>{t('student.close')}</button>
      </div>
    </div>
  </>
}

const FORM_STYLE = `
/*
  三段式外壳：撑满模态框内容区。
  选项卡和按钮固定高度，中间 .dcu-stf-scroll 吃掉剩余空间并滚动。
*/
.dcu-stf-wrap{display:flex;flex-direction:column;min-height:0;flex:1}

/* ---------- 第一层选项卡：本地资料 / 易班信息 ---------- */
/*
  需求：详情弹框最上面加一层选项卡，能切到同一个人的易班信息。
  和下面的分组选项卡拉开层次 —— 这里用「药丸底色」而不是下划线，
  用户一眼能看出这是两级的。
*/
.dcu-stf-top-tabs{
  display:flex;gap:6px;flex:none;
  padding:10px 0 8px;
  border-bottom:1px solid rgba(0,0,0,.08);
  margin-bottom:6px;
}
body[data-ds-dark-theme] .dcu-stf-top-tabs{border-bottom-color:rgba(255,255,255,.1)}
.dcu-stf-top-tabs button{
  appearance:none;font:inherit;font-size:12.5px;font-weight:500;
  padding:6px 14px;border-radius:8px;
  border:1px solid rgba(0,0,0,.1);background:transparent;
  color:var(--dcu-ttv-slot,#64706a);cursor:pointer;
  transition:background .15s ease,color .15s ease,border-color .15s ease;
}
.dcu-stf-top-tabs button:hover{background:rgba(21,169,60,.06);color:#127a2e}
.dcu-stf-top-tabs button[data-active="true"]{
  background:rgba(21,169,60,.12);
  border-color:rgba(21,169,60,.4);
  color:#127a2e;font-weight:600;
}
body[data-ds-dark-theme] .dcu-stf-top-tabs button{border-color:rgba(255,255,255,.12);color:#9aa8a1}
body[data-ds-dark-theme] .dcu-stf-top-tabs button:hover{background:rgba(127,215,154,.08);color:#7fd79a}
body[data-ds-dark-theme] .dcu-stf-top-tabs button[data-active="true"]{
  background:rgba(127,215,154,.14);border-color:rgba(127,215,154,.45);color:#7fd79a;
}
/* 易班信息区：给一点左右留白，别贴着边框 */
.dcu-stf-yiban{padding:4px 2px 12px}

/* ---------- 选项卡 ---------- */
.dcu-stf-tabs{
  display:flex;flex-wrap:wrap;gap:2px;padding:0;flex:none;
  border-bottom:1px solid rgba(0,0,0,.08);margin-bottom:2px;
}
body[data-ds-dark-theme] .dcu-stf-tabs{border-bottom-color:rgba(255,255,255,.1)}
.dcu-stf-tabs button{
  appearance:none;font:inherit;font-size:13px;font-weight:500;
  padding:10px 14px;border:0;border-radius:0;border-bottom:2px solid transparent;
  background:transparent;color:var(--dcu-ttv-slot,#64706a);cursor:pointer;
  transition:color .15s ease,border-color .15s ease,background .15s ease;
  white-space:nowrap;
}
.dcu-stf-tabs button:hover{color:#1a8f3a;background:rgba(21,169,60,.04)}
.dcu-stf-tabs button[data-active=true]{
  background:transparent;border-bottom-color:#15a93c;color:#127a2e;font-weight:600;
}
body[data-ds-dark-theme] .dcu-stf-tabs button{color:#9aa8a1}
body[data-ds-dark-theme] .dcu-stf-tabs button:hover{color:#7fd79a;background:rgba(127,215,154,.06)}
body[data-ds-dark-theme] .dcu-stf-tabs button[data-active=true]{color:#7fd79a;border-bottom-color:#7fd79a}

/* ---------- 滚动区 ---------- */
.dcu-stf-scroll{
  flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;
  padding:16px 4px 12px;margin-right:-4px;padding-right:8px;
}

/* ---------- 字段网格 ---------- */
.dcu-stf-grid{
  display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));
  gap:18px 20px;padding:0 0 8px;
}
/*
  「几个字段排一行」的容器（需求 6~9）。
  占满整行后自己再分列 —— 这样不受外层网格列数影响，任何屏宽都对齐。
  data-cols 是组内字段数：3 个就三列，2 个就两列。
*/
.dcu-stf-row{grid-column:1/-1;display:grid;gap:18px 20px;align-items:start}
.dcu-stf-row[data-cols="1"]{grid-template-columns:minmax(0,1fr)}
.dcu-stf-row[data-cols="2"]{grid-template-columns:repeat(2,minmax(0,1fr))}
.dcu-stf-row[data-cols="3"]{grid-template-columns:repeat(3,minmax(0,1fr))}
/* 备注：占满整行，但左右各留 10%（需求 10） */
.dcu-stf-wide{grid-column:1/-1;padding:0 10%}

.dcu-stf-field{display:flex;flex-direction:column;gap:6px;min-width:0}
/*
  只读模式（需求：详情弹框默认只读）。
  控件本身已经靠 inert 禁止交互，这里只做视觉：
  灰底、虚线边、去光标，让人一眼看出「这是只读的，不是坏了」。
*/
.dcu-stf-field[data-readonly="true"] .dcu-stf-control input,
.dcu-stf-field[data-readonly="true"] .dcu-stf-control select,
.dcu-stf-field[data-readonly="true"] .dcu-stf-control textarea{
  background:rgba(0,0,0,.035);
  border-style:dashed;
  border-color:rgba(0,0,0,.12);
  color:var(--dcu-ttv-slot,#566b62);
  cursor:default;
}
.dcu-stf-field[data-readonly="true"] .dcu-stf-control input:focus,
.dcu-stf-field[data-readonly="true"] .dcu-stf-control select:focus,
.dcu-stf-field[data-readonly="true"] .dcu-stf-control textarea:focus{
  border-color:rgba(0,0,0,.12);box-shadow:none;
}
body[data-ds-dark-theme] .dcu-stf-field[data-readonly="true"] .dcu-stf-control input,
body[data-ds-dark-theme] .dcu-stf-field[data-readonly="true"] .dcu-stf-control select,
body[data-ds-dark-theme] .dcu-stf-field[data-readonly="true"] .dcu-stf-control textarea{
  background:rgba(255,255,255,.05);border-color:rgba(255,255,255,.12);color:#9aa8a1;
}
/* 只读时不显示「插入·」和「同地址」这类操作按钮 */
.dcu-stf-field[data-readonly="true"] .dcu-stf-insert,
.dcu-stf-field[data-readonly="true"] .dcu-stf-same{display:none}
/* 照片：只读时只留大图预览，隐藏「选择/更换/清除」 */
.dcu-stf-field[data-readonly="true"] .dcu-stf-photo-pick,
.dcu-stf-field[data-readonly="true"] .dcu-stf-photo .dcu-stf-insert{display:none}
.dcu-stf-field label{
  font-size:12.5px;font-weight:500;letter-spacing:.01em;
  color:var(--dcu-ttv-slot,#566b62);line-height:1.3;
}
body[data-ds-dark-theme] .dcu-stf-field label{color:#9aa8a1}
.dcu-stf-req{color:#e5484d;margin-left:3px;font-weight:600}

/* ---------- 控件 ---------- */
.dcu-stf-control{display:flex;gap:8px;align-items:center;min-width:0}
.dcu-stf-control input,.dcu-stf-control select,.dcu-stf-control textarea{
  font:inherit;font-size:13.5px;line-height:1.5;
  padding:8px 12px;border-radius:8px;
  border:1px solid rgba(0,0,0,.14);
  background:var(--dsw-alias-bg-base,#fff);color:inherit;
  outline:none;min-width:0;flex:1;
  transition:border-color .15s ease,box-shadow .15s ease,background .15s ease;
}
.dcu-stf-control input::placeholder,.dcu-stf-control textarea::placeholder{
  color:var(--dcu-ttv-slot,#9aa8a1);opacity:.75;
}
.dcu-stf-control input:hover,.dcu-stf-control select:hover,.dcu-stf-control textarea:hover{
  border-color:rgba(0,0,0,.24);
}
.dcu-stf-control textarea{resize:vertical;min-height:76px}
.dcu-stf-control input:focus,.dcu-stf-control select:focus,.dcu-stf-control textarea:focus{
  border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.14);
}
body[data-ds-dark-theme] .dcu-stf-control input,
body[data-ds-dark-theme] .dcu-stf-control select,
body[data-ds-dark-theme] .dcu-stf-control textarea{
  background:#242827;border-color:rgba(255,255,255,.16);color:#e6ebe8;
}
body[data-ds-dark-theme] .dcu-stf-control input:hover,
body[data-ds-dark-theme] .dcu-stf-control select:hover,
body[data-ds-dark-theme] .dcu-stf-control textarea:hover{border-color:rgba(255,255,255,.28)}
body[data-ds-dark-theme] .dcu-stf-control input:focus,
body[data-ds-dark-theme] .dcu-stf-control select:focus,
body[data-ds-dark-theme] .dcu-stf-control textarea:focus{
  border-color:#7fd79a;box-shadow:0 0 0 3px rgba(127,215,154,.18);
}

/* 只读（自动计算）字段 */
/* ---------- 自动填充的闪烁提示 ---------- */
/*
  需求：选完「入学年级」后「当前年级」自动同步，
  边框要闪 1~2 次让用户看出来变了。

  用 outline 而不是 border —— border 会改变布局（元素尺寸抖动），
  outline 不占空间，闪烁时不会把相邻字段挤动。
  animation 只跑 0.6 秒（0.3s × 2 次），和 JS 里 setTimeout 一致。
*/
@keyframes dcu-stf-flash{
  0%   { outline-color:rgba(21,169,60,.9); box-shadow:0 0 0 4px rgba(21,169,60,.28); }
  50%  { outline-color:rgba(21,169,60,.15); box-shadow:0 0 0 0 rgba(21,169,60,0); }
  100% { outline-color:rgba(21,169,60,.9); box-shadow:0 0 0 4px rgba(21,169,60,.28); }
}
@keyframes dcu-stf-flash-dark{
  0%   { outline-color:rgba(127,215,154,.9); box-shadow:0 0 0 4px rgba(127,215,154,.3); }
  50%  { outline-color:rgba(127,215,154,.15); box-shadow:0 0 0 0 rgba(127,215,154,0); }
  100% { outline-color:rgba(127,215,154,.9); box-shadow:0 0 0 4px rgba(127,215,154,.3); }
}
.dcu-stf-field[data-flash="true"] .dcu-stf-control{
  border-radius:8px;
  outline:2px solid rgba(21,169,60,.9);
  outline-offset:1px;
  animation:dcu-stf-flash .3s ease-in-out 2;
}
body[data-ds-dark-theme] .dcu-stf-field[data-flash="true"] .dcu-stf-control{
  outline-color:rgba(127,215,154,.9);
  animation-name:dcu-stf-flash-dark;
}
/* 用户设了「减少动态效果」就不闪，只留一个静态高亮 */
@media (prefers-reduced-motion: reduce){
  .dcu-stf-field[data-flash="true"] .dcu-stf-control{animation:none}
}

.dcu-stf-locked{
  flex:1;min-width:0;font-size:13.5px;padding:8px 12px;border-radius:8px;
  background:rgba(0,0,0,.035);border:1px solid rgba(0,0,0,.06);
  color:var(--dcu-ttv-slot,#5b6961);display:flex;align-items:center;
}
body[data-ds-dark-theme] .dcu-stf-locked{background:rgba(255,255,255,.05);border-color:rgba(255,255,255,.08);color:#9aa8a1}

/* ---------- 小按钮（插入·、同地址） ---------- */
.dcu-stf-insert{
  appearance:none;flex:none;font:inherit;font-size:12px;font-weight:500;
  padding:7px 11px;border-radius:8px;
  border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit;
  cursor:pointer;white-space:nowrap;
  transition:border-color .15s ease,color .15s ease,background .15s ease;
}
.dcu-stf-insert:hover{border-color:#15a93c;color:#127a2e;background:rgba(21,169,60,.05)}
body[data-ds-dark-theme] .dcu-stf-insert{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-stf-insert:hover{color:#7fd79a;border-color:#7fd79a;background:rgba(127,215,154,.08)}

.dcu-stf-same{
  display:inline-flex;align-items:center;gap:6px;flex:none;
  font-size:12px;color:var(--dcu-ttv-slot,#566b62);white-space:nowrap;cursor:pointer;
  padding:6px 10px;border-radius:8px;border:1px dashed rgba(21,169,60,.45);
  transition:background .15s ease,border-color .15s ease;
}
.dcu-stf-same:hover{background:rgba(21,169,60,.06);border-color:#15a93c}
.dcu-stf-same input{margin:0;accent-color:#15a93c}
body[data-ds-dark-theme] .dcu-stf-same{color:#9aa8a1;border-color:rgba(127,215,154,.4)}
body[data-ds-dark-theme] .dcu-stf-same:hover{background:rgba(127,215,154,.08)}

/* ---------- 提示与错误 ---------- */
.dcu-stf-hint{
  margin:0;font-size:11.5px;line-height:1.55;
  color:var(--dcu-ttv-slot,#7d8c84);
}
.dcu-stf-err{
  margin:0;font-size:12px;line-height:1.5;color:#d13438;font-weight:500;
  display:flex;align-items:flex-start;gap:5px;
}
.dcu-stf-err::before{
  content:"!";flex:none;width:14px;height:14px;margin-top:1px;
  border-radius:50%;background:#d13438;color:#fff;
  font-size:10px;font-weight:700;line-height:14px;text-align:center;
}
body[data-ds-dark-theme] .dcu-stf-err{color:#ff8a8f}
body[data-ds-dark-theme] .dcu-stf-err::before{background:#ff8a8f;color:#1e2222}

/* ---------- 照片 ---------- */
.dcu-stf-photo{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dcu-stf-photo img{
  width:56px;height:70px;object-fit:cover;border-radius:8px;
  border:1px solid rgba(0,0,0,.1);box-shadow:0 1px 3px rgba(0,0,0,.08);
}
/*
  照片可点击放大（需求：和请假审批的附件预览一样）。
  button 去掉默认样式，只保留 cursor:zoom-in 提示能点。
*/
.dcu-stf-photo-zoom{
  appearance:none;-webkit-appearance:none;padding:0;border:0;background:transparent;
  cursor:zoom-in;display:block;line-height:0;border-radius:8px;
}
.dcu-stf-photo-zoom:focus-visible{outline:2px solid #15a93c;outline-offset:2px}
.dcu-stf-photo-empty{
  width:56px;height:70px;display:grid;place-items:center;
  font-size:11px;color:var(--dcu-ttv-slot,#9aa8a1);
  border:1px dashed rgba(0,0,0,.2);border-radius:8px;background:rgba(0,0,0,.02);
}
.dcu-stf-photo-pick{
  position:relative;overflow:hidden;display:inline-flex;
}
.dcu-stf-photo-pick input{position:absolute;inset:0;opacity:0;cursor:pointer}
.dcu-stf-photo-pick span{
  font-size:12px;font-weight:500;padding:7px 12px;border-radius:8px;
  border:1px solid rgba(0,0,0,.14);cursor:pointer;white-space:nowrap;
  transition:border-color .15s ease,color .15s ease;
}
.dcu-stf-photo-pick:hover span{border-color:#15a93c;color:#127a2e}
body[data-ds-dark-theme] .dcu-stf-photo-pick span{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-stf-photo-pick:hover span{color:#7fd79a;border-color:#7fd79a}

/* ---------- 省市区联动 ---------- */
.dcu-region{display:flex;gap:6px;flex:1;min-width:0}
.dcu-region select{flex:1;min-width:0;padding-left:8px;padding-right:6px}
.dcu-stf-detail{flex:1;min-width:0}

/* ---------- 底部按钮 ---------- */
.dcu-stf-actions{
  display:flex;gap:10px;flex:none;justify-content:flex-end;
  padding:14px 0 4px;border-top:1px solid rgba(0,0,0,.08);margin-top:4px;
}
body[data-ds-dark-theme] .dcu-stf-actions{border-top-color:rgba(255,255,255,.1)}
.dcu-stf-actions .dcu-ttv-apply{
  font-size:13.5px;font-weight:600;padding:9px 22px;border-radius:8px;
  box-shadow:0 1px 3px rgba(21,169,60,.28);
}
.dcu-stf-actions .dcu-ttv-reload{
  font-size:13.5px;padding:9px 20px;border-radius:8px;
}

/*
  窄屏适配：三列并排在手机上会挤成一条缝，降成单列。
  备注的 10% 留白在窄屏上也去掉（本来就窄，再留白更没地方写）。
*/
@media (max-width:720px){
  .dcu-stf-row[data-cols="2"],.dcu-stf-row[data-cols="3"]{grid-template-columns:minmax(0,1fr)}
  .dcu-stf-wide{padding:0}
}
`
