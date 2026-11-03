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
import { useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { matchLocalMajorCode } from './student-source.ts'
import { RegionPicker, joinRegion, splitRegion } from './RegionPicker.tsx'
import { ComboSelect, COMBO_STYLE } from './ComboSelect.tsx'
import {
  STUDENT_FIELDS, type StudentFieldDef, type StudentFieldKey,
} from '../local-student-schema.ts'

/** 表单值：字段键 → 字符串。 */
export type StudentForm = Partial<Record<StudentFieldKey, string>>

/**
 * 选项卡分组（需求给定的 7 个）。
 *
 * 分组只影响**界面呈现**，数据库仍是一张表 —— 这样调整归类不用改存储。
 * 每个字段必须出现在某一组里，否则不会渲染（之前 villageName 就漏过）。
 */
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
      'political', 'phone', 'enrollMonth', 'enrollYear', 'college', 'major', 'majorCode',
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

/** 新疆维吾尔自治区的省级名（与 region 数据里一致）。 */
const XINJIANG = '新疆维吾尔自治区'

/** 新疆的「自治区直辖县级行政区划」节点名（在第二段）。 */
const XJ_DIRECT = '新疆维吾尔自治区-自治区直辖县级行政区划'

/**
 * 南疆四地州（需求）：**地级层**就是这四个。
 *
 * 注意还有一批县级市挂在「自治区直辖县级行政区划」下，也属于南疆
 *（见 SOUTH_XINJIANG_DIRECT）—— 这个集合只覆盖地级判断。
 */
const SOUTH_XINJIANG = new Set([
  '喀什地区', '和田地区', '阿克苏地区', '克孜勒苏柯尔克孜自治州',
])

/**
 * 「自治区直辖县级行政区划」里属于南疆的县级市（需求）。
 *
 * 阿拉尔、图木舒克、昆玉、草湖 —— 地理上属于南疆，
 * 但它们挂在「自治区直辖县级行政区划」下（第二段是那个长名字），
 * 所以必须看**第三段（区县）**才判得出来。
 */
const SOUTH_XINJIANG_DIRECT = new Set([
  '阿拉尔市', '图木舒克市', '昆玉市', '草湖市',
])

/**
 * 兵团城市（需求）：新疆「自治区直辖县级行政区划」下的这 13 个市
 * 全部判定为兵团户口。
 *
 * 为什么现在能自动判：之前说「兵团与地方在同一地市交错，光凭区划名
 * 分不出来」—— 那是针对**地级**说的（比如阿克苏地区既有兵团团场也有
 * 地方县市）。但「自治区直辖县级行政区划」这一层本身就是兵团师市合一的市，
 * 名单明确，可以直接判。
 */
const BINGTUAN_CITIES = new Set([
  '石河子市', '阿拉尔市', '图木舒克市', '五家渠市', '北屯市', '铁门关市',
  '双河市', '可克达拉市', '昆玉市', '胡杨河市', '新星市', '白杨市', '草湖市',
])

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
  return `${CODEX_UI_API_ENDPOINTS.studentLocal}?${new URLSearchParams({ mode: 'photo', path: relative })}`
}

export function StudentFormPanel({
  t, form, dicts, nodes, fieldErrors, onChange, onBlurField, onSave, onCancel, busy, error, onUploadPhoto, onSync,
}: {
  t: TranslateNS<typeof NS>
  form: StudentForm
  dicts: DictMap
  /** 层级节点（学院/专业/班级/宿舍楼/宿舍号），用于联动的下拉选项。 */
  nodes: readonly { id: string; kind: string; name: string; parentId: string }[]
  /** 字段级校验错误：字段键 → 提示，显示在对应输入框下面。 */
  fieldErrors: Record<string, string>
  onChange: (key: StudentFieldKey, value: string) => void
  /** 字段失焦时触发即时校验（需求：不等点保存）。 */
  onBlurField: (key: StudentFieldKey, value: string) => void
  onSave: () => void
  onCancel: () => void
  busy: boolean
  error: string
  /** 上传照片：传 base64 + 扩展名，由上层调 Host 落盘。 */
  onUploadPhoto: (base64: string, ext: string) => void
  /** 「同身份证地址」勾选后批量写入多个字段。 */
  onSync: (key: StudentFieldKey, value: string) => void
}) {
  /** 当前展开的分组（一次只看一组，71 个字段平铺太长）。 */
  const [openGroup, setOpenGroup] = useState(0)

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
   * 根据户口本地址算出三个户籍判断（需求）。
   *
   * 值形如 `省/市/区/详细地址`，三段分别对应 省 / 地级 / 县级：
   *
   * | 判断 | 规则 |
   * |---|---|
   * | 是否新疆户籍 | 省级 == 新疆 |
   * | 是否南疆四地州 | 地级 ∈ {喀什,和田,阿克苏,克孜勒苏} **或** 县级 ∈ {阿拉尔,图木舒克,昆玉,草湖} |
   * | 是否兵团户籍 | 地级 == 「自治区直辖县级行政区划」**且** 县级 ∈ 13 个兵团市 |
   *
   * ## 为什么南疆要分两级判
   *
   * 阿拉尔/图木舒克/昆玉/草湖地理上属南疆，但区划上挂在
   * 「自治区直辖县级行政区划」下 —— 第二段是那个长名字，看不出来，
   * 必须看第三段（县级市）才判得对。
   *
   * ## 兵团为什么能自动判
   *
   * 「自治区直辖县级行政区划」这一层本身就是兵团师市合一的市，名单明确。
   * 之前说的「交错分不出来」是针对地级（阿克苏地区之类）说的 ——
   * 那些仍然不做自动判断。
   */
  const setHukouAddress = (next: string): void => {
    onChange('hukouAddress', next)
    const parts = splitRegion(next).region.split('/')
    const province = parts[0] ?? ''
    const city = parts[1] ?? ''
    const district = parts[2] ?? ''

    onChange('xinjiangHukou', province === XINJIANG ? '是' : '否')

    /* 南疆：地级四地州，或直辖县级里的四个南疆市 */
    const south = SOUTH_XINJIANG.has(city)
      || (city === XJ_DIRECT && SOUTH_XINJIANG_DIRECT.has(district))
    onChange('southXinjiang', south ? '是' : '否')

    /* 兵团：只在「自治区直辖县级行政区划」下，且县级市在 13 个名单里 */
    const bingtuan = province === XINJIANG && city === XJ_DIRECT && BINGTUAN_CITIES.has(district)
    onChange('bingtuanHukou', bingtuan ? '是' : '否')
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
    return <div className="dcu-stf-field" data-key={field.key} key={field.key}>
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
            onBlur={event => onBlurField(field.key, event.target.value)}>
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
               * 选完「专业」自动带出「专业代码」（A+B 混合里的 B）。
               * 匹配不上（返回空串）就保持原值不动，让用户手动选。
               */
              if (field.key === 'major' && next.trim() !== '') {
                void matchLocalMajorCode(next).then(code => {
                  if (code !== '') onChange('majorCode', code)
                })
              }
            }}
            onBlur={next => onBlurField(field.key, next)}
          />
        )}
        {field.kind === 'date' && (
          <input type="date" value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)}
            onBlur={event => onBlurField(field.key, event.target.value)} />
        )}
        {field.kind === 'yearMonth' && (
          <input type="month" value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)}
            onBlur={event => onBlurField(field.key, event.target.value)} />
        )}
        {field.kind === 'textarea' && (
          <textarea rows={3} value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)}
            onBlur={event => onBlurField(field.key, event.target.value)} />
        )}
        {field.kind === 'photo' && (
          /*
           * 照片：选文件 → 读成 base64 → 交给 Host 落盘到 photos\ → 回相对路径。
           * 为什么走 base64 而不是 multipart：Host 的路由是 JSON 入口，
           * 加一套 multipart 解析只为这一处不划算；照片限 8MB，base64 够用。
           */
          <span className="dcu-stf-photo">
            {value === '' ? <span className="dcu-stf-photo-empty">（未上传）</span>
              : <img src={photoSrc(value)} alt="" data-dcu-stf-photo-preview="" />}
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
                    onUploadPhoto(base64, ext)
                  }
                  reader.readAsDataURL(file)
                }} />
              <span>{value === '' ? '选择照片' : '更换照片'}</span>
            </label>
            {value !== '' && <button type="button" className="dcu-stf-insert"
              onClick={() => onChange('photo', '')}>清除</button>}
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
              onBlur={event => onBlurField(field.key, event.target.value)} />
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

  return <>
    <style>{FORM_STYLE}{COMBO_STYLE}</style>
    {/*
      三段式：选项卡固定 → 字段区**滚动** → 按钮固定。
      外层（模态框内容区）给了确定高度，所以中间那段 `flex:1 + min-height:0
      + overflow-y:auto` 才能真正滚起来。字段再多也不会把按钮顶出屏幕。
    */}
    <div className="dcu-stf-wrap">
      {/* 分组切换（固定） */}
      <div className="dcu-stf-tabs" data-dcu-stf-tabs="">
        {GROUPS.map((item, index) => <button type="button" key={item.title}
          data-dcu-stf-tab={index} data-active={index === openGroup}
          onClick={() => setOpenGroup(index)}>{item.title}</button>)}
      </div>

      {/* 字段区（只有这里滚） */}
      <div className="dcu-stf-scroll" data-dcu-stf-scroll="">
        <div className="dcu-stf-grid" data-dcu-stf-grid="">
          {groupFields.map(renderField)}
        </div>
        {error !== '' && <p className="dcu-stf-error" role="alert" data-dcu-stf-error="">{error}</p>}
      </div>

      {/* 底部按钮（固定） */}
      <div className="dcu-stf-actions">
        <button type="button" className="dcu-ttv-apply" disabled={busy}
          data-dcu-stf-save="" onClick={onSave}>{busy ? t('student.saving') : t('student.doSave')}</button>
        <button type="button" className="dcu-ttv-reload" onClick={onCancel}>{t('timetable.export.cancel')}</button>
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
.dcu-stf-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:6px 0;flex:none;border-bottom:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-stf-tabs{border-bottom-color:rgba(255,255,255,.1)}
.dcu-stf-tabs button{appearance:none;font:inherit;font-size:12px;padding:4px 10px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--dcu-ttv-slot,#5b6961);cursor:pointer}
.dcu-stf-tabs button[data-active=true]{background:rgba(21,169,60,.12);border-color:rgba(21,169,60,.4);color:#127a2e}
body[data-ds-dark-theme] .dcu-stf-tabs button[data-active=true]{color:#7fd79a}
/* 唯一的滚动区 */
.dcu-stf-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:4px 2px 8px;margin-right:-4px;padding-right:6px}
.dcu-stf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px 14px;padding:8px 0}
.dcu-stf-field{display:flex;flex-direction:column;gap:3px;min-width:0}
.dcu-stf-field label{font-size:11.5px;color:var(--dcu-ttv-slot,#5b6961)}
.dcu-stf-req{color:#d9534f;margin-left:2px}
.dcu-stf-control{display:flex;gap:6px;align-items:center;min-width:0}
.dcu-stf-control input,.dcu-stf-control select,.dcu-stf-control textarea{font:inherit;font-size:12.5px;padding:4px 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none;min-width:0;flex:1}
.dcu-stf-control textarea{resize:vertical}
.dcu-stf-control input:focus,.dcu-stf-control select:focus,.dcu-stf-control textarea:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-stf-control input,body[data-ds-dark-theme] .dcu-stf-control select,body[data-ds-dark-theme] .dcu-stf-control textarea{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-stf-same{display:inline-flex;align-items:center;gap:4px;flex:none;font-size:11px;color:var(--dcu-ttv-slot,#5b6961);white-space:nowrap;cursor:pointer}
.dcu-stf-insert{appearance:none;flex:none;font:inherit;font-size:11px;padding:3px 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit;cursor:pointer;white-space:nowrap}
.dcu-stf-insert:hover{border-color:#15a93c;color:#127a2e}
.dcu-stf-hint{margin:0;font-size:10.5px;line-height:1.5;color:var(--dcu-ttv-slot,#78857e)}
.dcu-stf-err{margin:0;font-size:11px;line-height:1.5;color:#c0392b}
.dcu-stf-photo img{width:40px;height:50px;object-fit:cover;border-radius:3px}
.dcu-region{display:flex;gap:4px;flex:1;min-width:0}
.dcu-region select{flex:1;min-width:0}
.dcu-stf-detail{flex:1;min-width:0}
.dcu-stf-error{margin:0;font-size:12px;color:#b0546e}
.dcu-stf-actions{display:flex;gap:8px;flex:none;padding:10px 0;border-top:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-stf-actions{border-top-color:rgba(255,255,255,.1)}
`
