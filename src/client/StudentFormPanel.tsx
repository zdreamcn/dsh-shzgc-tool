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
import { RegionPicker, joinRegion, splitRegion } from './RegionPicker.tsx'
import {
  STUDENT_FIELDS, type StudentFieldDef, type StudentFieldKey,
} from '../local-student-schema.ts'

/** 表单值：字段键 → 字符串。 */
export type StudentForm = Partial<Record<StudentFieldKey, string>>

/** 分组定义：标题 + 包含的字段。 */
const GROUPS: { title: string; keys: StudentFieldKey[] }[] = [
  {
    title: '基本信息',
    keys: ['photo', 'studentNo', 'name', 'formerName', 'idCard', 'gender', 'nation', 'birthday', 'political', 'leagueAt', 'partyAt', 'birthplace'],
  },
  {
    title: '招生与学籍',
    keys: ['examProvince', 'sourceKind', 'admitKind', 'middleSchool', 'enrollScore', 'examNo', 'noticeNo', 'enrollMonth', 'enrollYear', 'schoolLength', 'eduLevel', 'enrollStatus'],
  },
  {
    title: '院系与班级',
    keys: ['college', 'major', 'majorCode', 'className', 'counselor', 'headTeacher', 'classDuty', 'campus', 'dormBuilding', 'dormRoom'],
  },
  {
    title: '地址与户籍',
    keys: ['hukouAddress', 'idCardAddress', 'addrSame', 'homeAddress', 'hukouKind', 'policeStation', 'xinjiangHukou', 'southXinjiang', 'bingtuanHukou'],
  },
  {
    title: '家庭情况',
    keys: ['familyKind', 'fatherName', 'fatherPhone', 'fatherWork', 'motherName', 'motherPhone', 'motherWork', 'guardianName', 'guardianPhone', 'villagePhone'],
  },
  {
    title: '资助与缴费',
    keys: ['disabled', 'dibao', 'povertyMonitor', 'veteran', 'difficultyLevel', 'grantLevel', 'tuitionFee', 'dormFee', 'bookFee'],
  },
  {
    title: '联系与备注',
    keys: ['bankCard', 'bankNo', 'bankName', 'phone', 'wechat', 'qq', 'douyin', 'xiaohongshu', 'note'],
  },
]

/** 字段定义按 key 索引，渲染时用。 */
const BY_KEY = new Map(STUDENT_FIELDS.map(field => [field.key, field] as const))

/** 民族等字典由外部传入（来自数据库）。 */
export type DictMap = Record<string, string[]>

/** 照片相对路径 → 同源代理 URL（照片在 C 盘，不在静态资源里）。 */
export function photoSrc(relative: string): string {
  return `${CODEX_UI_API_ENDPOINTS.studentLocal}?${new URLSearchParams({ mode: 'photo', path: relative })}`
}

export function StudentFormPanel({
  t, form, dicts, onChange, onSave, onCancel, busy, error, onUploadPhoto,
}: {
  t: TranslateNS<typeof NS>
  form: StudentForm
  dicts: DictMap
  onChange: (key: StudentFieldKey, value: string) => void
  onSave: () => void
  onCancel: () => void
  busy: boolean
  error: string
  /** 上传照片：传 base64 + 扩展名，由上层调 Host 落盘。 */
  onUploadPhoto: (base64: string, ext: string) => void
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

  /** 按字段类型渲染控件。 */
  const renderField = (field: StudentFieldDef): React.ReactNode => {
    const value = form[field.key] ?? ''
    const isName = field.kind === 'name'
    return <div className="dcu-stf-field" data-key={field.key} key={field.key}>
      <label>
        {field.label}
        {field.required === true && <span className="dcu-stf-req">*</span>}
      </label>
      <div className="dcu-stf-control">
        {field.kind === 'select' && (
          <select value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)}>
            <option value="">（未填）</option>
            {(field.options ?? []).map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        )}
        {field.kind === 'dict' && (
          /*
           * 可维护字典：选项来自数据库。允许直接输入新值 ——
           * 老师录数据时经常遇到字典里没有的项，不该卡在那里。
           */
          <>
            <input list={`dict-${field.dictCategory ?? ''}`} value={value} data-dcu-stf-input={field.key}
              onChange={event => onChange(field.key, event.target.value)} />
            <datalist id={`dict-${field.dictCategory ?? ''}`}>
              {(dicts[field.dictCategory ?? ''] ?? []).map(option => <option key={option} value={option} />)}
            </datalist>
          </>
        )}
        {field.kind === 'date' && (
          <input type="date" value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)} />
        )}
        {field.kind === 'yearMonth' && (
          <input type="month" value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)} />
        )}
        {field.kind === 'textarea' && (
          <textarea rows={3} value={value} data-dcu-stf-input={field.key}
            onChange={event => onChange(field.key, event.target.value)} />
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
          省市区联动 + 详细地址。
          `region` 是三级（省/市/区），`region2` 是两级（省/市，用于高考报名地）。
          值统一存「区划/详细地址」，见 RegionPicker.splitRegion 的说明。
        */}
        {(field.kind === 'region' || field.kind === 'region2') && (
          <>
            <RegionPicker
              value={splitRegion(value).region}
              levels={field.kind === 'region2' ? 2 : 3}
              onChange={next => onChange(field.key, joinRegion(next, splitRegion(value).detail))}
            />
            <input className="dcu-stf-detail" value={splitRegion(value).detail}
              data-dcu-stf-input={field.key}
              placeholder="详细地址"
              onChange={event => onChange(field.key, joinRegion(splitRegion(value).region, event.target.value))} />
          </>
        )}
        {['text', 'name', 'idCard', 'decimal', 'digits', 'phone'].includes(field.kind) && (
          <>
            <input value={value} data-dcu-stf-input={field.key}
              inputMode={field.kind === 'phone' || field.kind === 'digits' || field.kind === 'decimal' ? 'numeric' : 'text'}
              onChange={event => {
                if (field.key === 'idCard') setIdCard(event.target.value)
                else onChange(field.key, event.target.value)
              }} />
            {/* 少数民族姓名常带间隔符，需求要求提供按钮（省得找输入法） */}
            {isName && <button type="button" className="dcu-stf-insert"
              title="插入间隔符"
              onClick={() => onChange(field.key, `${value}·`)}>插入·</button>}
          </>
        )}
      </div>
      {field.hint !== undefined && <p className="dcu-stf-hint">{field.hint}</p>}
    </div>
  }

  const groupFields = useMemo(
    () => group.keys.map(key => BY_KEY.get(key)).filter((field): field is StudentFieldDef => field !== undefined),
    [group],
  )

  return <>
    <style>{FORM_STYLE}</style>
    {/* 分组切换 */}
    <div className="dcu-stf-tabs" data-dcu-stf-tabs="">
      {GROUPS.map((item, index) => <button type="button" key={item.title}
        data-dcu-stf-tab={index} data-active={index === openGroup}
        onClick={() => setOpenGroup(index)}>{item.title}</button>)}
    </div>

    <div className="dcu-stf-grid" data-dcu-stf-grid="">
      {groupFields.map(renderField)}
    </div>

    {error !== '' && <p className="dcu-stf-error" role="alert" data-dcu-stf-error="">{error}</p>}

    <div className="dcu-stf-actions">
      <button type="button" className="dcu-ttv-apply" disabled={busy}
        data-dcu-stf-save="" onClick={onSave}>{busy ? t('student.saving') : t('student.doSave')}</button>
      <button type="button" className="dcu-ttv-reload" onClick={onCancel}>{t('timetable.export.cancel')}</button>
    </div>
  </>
}

const FORM_STYLE = `
.dcu-stf-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:6px 0;border-bottom:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-stf-tabs{border-bottom-color:rgba(255,255,255,.1)}
.dcu-stf-tabs button{appearance:none;font:inherit;font-size:12px;padding:4px 10px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--dcu-ttv-slot,#5b6961);cursor:pointer}
.dcu-stf-tabs button[data-active=true]{background:rgba(21,169,60,.12);border-color:rgba(21,169,60,.4);color:#127a2e}
body[data-ds-dark-theme] .dcu-stf-tabs button[data-active=true]{color:#7fd79a}
.dcu-stf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px 14px;padding:12px 0;max-height:52vh;overflow:auto}
.dcu-stf-field{display:flex;flex-direction:column;gap:3px;min-width:0}
.dcu-stf-field label{font-size:11.5px;color:var(--dcu-ttv-slot,#5b6961)}
.dcu-stf-req{color:#d9534f;margin-left:2px}
.dcu-stf-control{display:flex;gap:6px;align-items:center;min-width:0}
.dcu-stf-control input,.dcu-stf-control select,.dcu-stf-control textarea{font:inherit;font-size:12.5px;padding:4px 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none;min-width:0;flex:1}
.dcu-stf-control textarea{resize:vertical}
.dcu-stf-control input:focus,.dcu-stf-control select:focus,.dcu-stf-control textarea:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-stf-control input,body[data-ds-dark-theme] .dcu-stf-control select,body[data-ds-dark-theme] .dcu-stf-control textarea{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-stf-insert{appearance:none;flex:none;font:inherit;font-size:11px;padding:3px 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit;cursor:pointer;white-space:nowrap}
.dcu-stf-insert:hover{border-color:#15a93c;color:#127a2e}
.dcu-stf-hint{margin:0;font-size:10.5px;line-height:1.5;color:var(--dcu-ttv-slot,#78857e)}
.dcu-stf-photo img{width:40px;height:50px;object-fit:cover;border-radius:3px}
.dcu-region{display:flex;gap:4px;flex:1;min-width:0}
.dcu-region select{flex:1;min-width:0}
.dcu-stf-detail{flex:1;min-width:0}
.dcu-stf-error{margin:0;font-size:12px;color:#b0546e}
.dcu-stf-actions{display:flex;gap:8px;padding-top:10px;border-top:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-stf-actions{border-top-color:rgba(255,255,255,.1)}
`
