/**
 * 电信通讯 —— 从「小石工云端数据」取学生电话，筛选、导出 vCard、拨号。
 *
 * ## 界面
 *
 *     ┌────────────────────────────────────────────────┐
 *     │ 电信通讯                                        │
 *     │ ┌────────┬────────┬────────┬──────┬──────────┐ │
 *     │ │ 学院 ▾ │ 专业 ▾ │ 班级 ▾ │ 姓名 │  [查询]  │ │
 *     │ └────────┴────────┴────────┴──────┴──────────┘ │
 *     │ 已选 12 人 / 共 45 人      [全选] [导出 vcf]   │
 *     │ ┌──┬──────┬──────┬──────────┬──────────┐      │
 *     │ │☑ │ 姓名 │ 班级 │ 本人电话 │ 家长电话 │      │
 *     │ ├──┼──────┼──────┼──────────┼──────────┤      │
 *     │ │☑ │ 张三 │ 23-1 │ 138...📞 │ 139...📞 │      │
 *     │ └──┴──────┴──────┴──────────┴──────────┘      │
 *     └────────────────────────────────────────────────┘
 *
 * ## 为什么前端自己筛选
 *
 * `mode=list` 一次就把全部学生给了（老师的班通常几百人，JSON 几十 KB）。
 * 再为筛选条件往返请求后端没必要 —— 本地 filter 更快，也不依赖后端支持。
 *
 * ## 打电话
 *
 * 用 `tel:` 协议。点了会交给系统：Windows 上弹「电话」应用或
 * 手机连接；配了软电话的直接拨。**能不能真拨出去取决于老师电脑上
 * 装了什么** —— 没装的话浏览器会提示「找不到应用」，这是系统层面的
 * 限制，不是插件能解决的。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { fetchLocalDicts, type LocalNode } from './student-source.ts'
import {
  buildVcf, cleanPhone, hasAnyPhone, parentPhones, studentsToContacts,
} from '../telecom-vcf.ts'

/** 一名学生（只取用得到的字段）。 */
type Student = Record<string, string>

type Phase = 'idle' | 'loading' | 'ready' | 'error' | 'need-login'

/**
 * 本地时间戳，格式 `2026-11-20_19-28-40`。
 *
 * 用**本地时间**而不是 `toISOString()`（那是 UTC）——
 * 老师看到「19:28」导出、文件名却是「11:28」会困惑。
 *
 * 用 `-` 代替 `:`：Windows 文件名不允许冒号。
 */
function localStamp(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
  return `${date}_${time}`
}

/** 一个下拉选项。 */
type Option = { value: string; label: string }

export function TelecomView({ t }: { t: TranslateNS<typeof NS> }) {
  /**
   * `idle` = 还没搜过（进去第一眼看到的就是它）。
   *
   * 用户要求「进去不要直接展示所有学生」——
   * 老师一进页面就看一屏几百行，既慢也看不出重点，
   * 还容易误以为已经按某个条件筛过了。
   */
  const [phase, setPhase] = useState<Phase>('idle')
  const [students, setStudents] = useState<Student[]>([])
  const [error, setError] = useState('')

  /* 筛选条件 */
  const [college, setCollege] = useState('')
  const [major, setMajor] = useState('')
  const [className, setClassName] = useState('')
  const [keyword, setKeyword] = useState('')

  /* 勾选的学生（用学生 id 作键；没有 id 就用行号） */
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  /** 正在重新搜索（保留当前列表，只把按钮置灰）。 */
  const [searching, setSearching] = useState(false)
  /**
   * 层级节点（学院 / 专业 / 班级）。
   *
   * 进页面就拉一次 —— 否则下拉框里只有「全部」，
   * 老师没法「按学院筛选」（这正是用户报的问题）。
   */
  const [nodes, setNodes] = useState<LocalNode[]>([])

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /** 拉全部学生。 */
  /**
   * 真正去拉数据。
   *
   * `keepList` 为 true 时**不切到 `loading` 分支**（保留当前列表），
   * 只把搜索按钮置灰 —— 否则点一次搜索整页闪成「正在读取」，
   * 体验很差。
   */
  const load = useCallback(async (keepList = false): Promise<void> => {
    if (keepList) setSearching(true)
    else setPhase('loading')
    setError('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.studentCloud}?mode=list`)
      if (response.status === 401 || response.status === 403) {
        if (alive.current) setPhase('need-login')
        return
      }
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        students?: Student[]
      }
      if (!alive.current) return

      if (data.ok !== true) {
        setError(data.error ?? t('telecom.loadFailed'))
        setPhase('error')
        return
      }
      setStudents(data.students ?? [])
      setPhase('ready')
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : t('telecom.loadFailed'))
      setPhase('error')
    } finally {
      if (alive.current) setSearching(false)
    }
  }, [t])

  /**
   * 能不能搜。
   *
   * 要求：**必须选班级，或者输入姓名关键词**。
   *
   * 只选学院/专业不算 —— 那等于把整个学院几百上千人拉出来，
   * 数据量大、渲染慢，而且多半不是老师想要的结果。
   * 学院和专业只用来缩小范围，不是查询意图本身。
   */
  const canSearch = className.trim() !== '' || keyword.trim() !== ''

  /** 搜索按钮：保留列表，只置灰按钮。 */
  const doSearch = useCallback(async (): Promise<void> => {
    await load(true)
  }, [load])

  /*
   * 进去**不自动拉学生列表** —— 等老师点「搜索」。
   *
   * 原因是这份数据有几百上千人，一进页面就全拉一遍、渲染几百行，
   * 既是白等，也让人误以为已经被筛过了。
   *
   * **但筛选选项要拉** —— 只拉层级节点（`mode=dicts`），
   * 几十条数据、一次往返，很快。不拉的话下拉框里只有「全部」，
   * 老师根本没法「按学院筛选」。
   */
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const bundle = await fetchLocalDicts()
        if (!cancelled && alive.current) setNodes(bundle.nodes)
      } catch {
        /* 拉不到就退化成「只有一个自由输入框」—— 不影响搜索 */
      }
    })()
    return () => { cancelled = true }
  }, [])

  /**
   * 学生的主键。
   *
   * 云端数据每条都有 `id`；万一没有（比如从 Excel 导入的历史数据），
   * 退回「姓名 + 学号」的组合，保证勾选状态不会串行。
   */
  const keyOf = useCallback((student: Student, index: number): string => {
    const id = student['id']
    if (typeof id === 'string' && id !== '') return id
    return `row-${index}-${student['name'] ?? ''}-${student['studentNo'] ?? ''}`
  }, [])

  /*
   * 层级节点按 kind 分组。
   *
   * `nodes` 是扁表：`{ id, kind, name, parentId }`。
   * 学院按 `kind === 'college'` 取；专业要 `parentId` 等于选中的学院；
   * 班级要 `parentId` 等于选中的专业。
   *
   * 用 id 串层级而不是名字 —— 名字可能重（比如两个学院都有「计算机」，
   * 虽然少见，但用 id 更稳）。
   */
  const collegeNodes = useMemo(
    () => nodes.filter(node => node.kind === 'college').sort((a, b) => a.name.localeCompare(b.name)),
    [nodes],
  )

  const selectedCollegeId = useMemo(() => {
    if (college === '') return ''
    return collegeNodes.find(node => node.name === college)?.id ?? ''
  }, [college, collegeNodes])

  /*
   * 严格三级联动：专业只列「选中学院」的下属，班级只列「选中专业」的下属。
   *
   * 上一级没选，下一级就是空列表（界面上禁用）。
   *
   * 为什么不用「放宽」策略（没选学院就列全部专业）：
   * 下拉框会变得很长，而且层级关系不明显 —— 老师看到 200 个专业、
   * 800 个班级混在一起，反而不知道自己在哪一层。
   * 严格联动每一步都在告诉他「我现在在这个学院 / 这个专业下面」。
   */
  const majorNodes = useMemo(() => {
    if (selectedCollegeId === '') return []
    return nodes
      .filter(node => node.kind === 'major' && node.parentId === selectedCollegeId)
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [nodes, selectedCollegeId])

  const selectedMajorId = useMemo(() => {
    if (major === '') return ''
    return majorNodes.find(node => node.name === major)?.id ?? ''
  }, [major, majorNodes])

  const classNodes = useMemo(() => {
    if (selectedMajorId === '') return []
    return nodes
      .filter(node => node.kind === 'class' && node.parentId === selectedMajorId)
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [nodes, selectedMajorId])

  /** 转成 `<option>` 用的形态。 */
  const toOptions = (list: readonly LocalNode[]): Option[] =>
    list.map(node => ({ value: node.name, label: node.name }))

  const collegeOptions = useMemo(() => toOptions(collegeNodes), [collegeNodes])
  const majorOptions = useMemo(() => toOptions(majorNodes), [majorNodes])
  const classOptions = useMemo(() => toOptions(classNodes), [classNodes])

  /** 筛选后的学生。 */
  const filtered = useMemo(() => {
    const words = keyword.trim().toLowerCase()
    return students.filter((student) => {
      if (college !== '' && (student['college'] ?? '').trim() !== college) return false
      if (major !== '' && (student['major'] ?? '').trim() !== major) return false
      if (className !== '' && (student['className'] ?? '').trim() !== className) return false
      if (words !== '') {
        const haystack = [
          student['name'], student['studentNo'], student['phone'], student['parentPhone'],
        ].map(v => (v ?? '').toLowerCase()).join(' ')
        if (!haystack.includes(words)) return false
      }
      return true
    })
  }, [students, college, major, className, keyword])

  /** 筛选后有电话的学生（没号码的勾了也导不出东西）。 */
  /*
   * 列表里显示**搜到的全部学生**，不再只留有电话的。
   *
   * 理由和导出一致：没号码的学生也要能看到（老师可能想补录），
   * 只是导出时那条联系人不会带电话。
   *
   * 有电话的人数单独统计一下，给顶部的「有电话 N 人」用。
   */
  const reachable = filtered
  const withPhoneCount = useMemo(
    () => filtered.filter(student => hasAnyPhone(student)).length,
    [filtered],
  )

  const allSelected = reachable.length > 0
    && reachable.every((student, index) => selected.has(keyOf(student, index)))

  const toggleAll = useCallback((): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (allSelected) {
        for (const [index, student] of reachable.entries()) next.delete(keyOf(student, index))
      } else {
        for (const [index, student] of reachable.entries()) next.add(keyOf(student, index))
      }
      return next
    })
  }, [allSelected, reachable, keyOf])

  const toggleOne = useCallback((key: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  /**
   * 要导出的学生 = **只导勾选的**。
   *
   * 没勾就一个都不导（按钮也会置灰）。
   *
   * 为什么不做「没勾就导全部」：老师可能只是忘勾 —— 那一下就把
   * 几百条联系人导进手机，还得一条条删。导出应该是「我明确选了
   * 这些人才导」，想全导就点一下「全选」，多一步而已。
   */
  const exportTargets = useMemo(
    () => reachable.filter((student, index) => selected.has(keyOf(student, index))),
    [reachable, selected, keyOf],
  )

  /** 导出 vCard。 */
  const exportVcf = useCallback(async (): Promise<void> => {
    if (exportTargets.length === 0) {
      setMessage(t('telecom.selectFirst'))
      return
    }
    setSaving(true)
    setMessage('')

    try {
      const { contacts, skipped } = studentsToContacts(exportTargets.map(student => ({
        name: student['name'] ?? '',
        className: student['className'] ?? '',
        phone: student['phone'] ?? '',
        guardianPhone: student['guardianPhone'] ?? '',
        fatherPhone: student['fatherPhone'] ?? '',
        motherPhone: student['motherPhone'] ?? '',
      })))

      const text = buildVcf(contacts)
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/save-vcf`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          /*
           * 文件名带时分秒。
           *
           * 只写日期的话，一天导多次就会生成
           * 「学生通讯录-2026-11-20(1).vcf」「(2)」…，
           * 老师容易打开旧的那个，看到「没有张三」还以为漏人。
           *
           * 格式：学生通讯录-2026-11-20_19-28-40.vcf
           */
          filename: `学生通讯录-${localStamp()}.vcf`,
          content: text,
        }),
      })
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        path?: string
      }
      if (!alive.current) return

      if (data.ok !== true) {
        setMessage(data.error ?? t('telecom.exportFailed'))
        return
      }
      setMessage(t('telecom.exportDone')
        .replace('{contacts}', String(contacts.length))
        .replace('{skipped}', String(skipped))
        .replace('{path}', data.path ?? ''))
    } catch (cause) {
      if (!alive.current) return
      setMessage(cause instanceof Error ? cause.message : t('telecom.exportFailed'))
    } finally {
      if (alive.current) setSaving(false)
    }
  }, [exportTargets, t])

  /*
   * 结果区的内容按 phase 分支。
   *
   * ⚠️ **筛选栏不在这个分支里** —— 它在外面的 `return` 里，
   * 一直显示。老师进去就能选学院/专业/班级，选完点搜索。
   */
  const body = (() => {
    if (phase === 'loading') {
      return <div className="dcu-tel-center">
        <p className="dcu-tel-hint">{t('telecom.loading')}</p>
      </div>
    }
    if (phase === 'need-login') {
      return <div className="dcu-tel-center">
        <p className="dcu-tel-hint">{t('telecom.needLogin')}</p>
      </div>
    }
    if (phase === 'error') {
      return <div className="dcu-tel-center">
        <div className="dcu-tel-error" role="alert">{error}</div>
        <button type="button" className="dcu-tel-btn" onClick={() => { void load() }}>
          {t('telecom.retry')}
        </button>
      </div>
    }
    if (phase === 'idle') {
      return <div className="dcu-tel-center">
        <p className={canSearch ? 'dcu-tel-hint' : 'dcu-tel-hint dcu-tel-needcondition'}>
          {canSearch ? t('telecom.idleHint') : t('telecom.needCondition')}
        </p>
      </div>
    }

    /* ready */
    return <>
      <div className="dcu-tel-actions">
        <button type="button" className="dcu-tel-btn" data-dcu-tel-selectall=""
          onClick={toggleAll}
          disabled={reachable.length === 0}>
          {allSelected ? t('telecom.unselectAll') : t('telecom.selectAll')}
        </button>
        <button type="button" className="dcu-tel-btn dcu-tel-primary" data-dcu-tel-export=""
          disabled={saving || exportTargets.length === 0}
          onClick={() => { void exportVcf() }}>
          {saving ? t('telecom.exporting') : t('telecom.export')}
        </button>
        {message !== '' && <span className="dcu-tel-msg">{message}</span>}
      </div>

      {reachable.length === 0
        ? <p className="dcu-tel-hint">{t('telecom.emptyResult')}</p>
        : <div className="dcu-tel-table-wrap">
          <table className="dcu-tel-table">
            <thead>
              <tr>
                <th className="dcu-tel-check" />
                <th>{t('telecom.name')}</th>
                <th>{t('telecom.className')}</th>
                <th>{t('telecom.selfPhone')}</th>
                <th>{t('telecom.fatherPhone')}</th>
                <th>{t('telecom.motherPhone')}</th>
                <th>{t('telecom.guardianPhone')}</th>
              </tr>
            </thead>
            <tbody>
              {reachable.map((student, index) => {
                const key = keyOf(student, index)
                const self = cleanPhone(student['phone'] ?? '')
                const phones = parentPhones(student)

                return <tr key={key}>
                  <td className="dcu-tel-check">
                    <input
                      type="checkbox"
                      checked={selected.has(key)}
                      data-dcu-tel-row={key}
                      onChange={() => { toggleOne(key) }}
                    />
                  </td>
                  <td>{student['name'] ?? ''}</td>
                  <td className="dcu-tel-muted">{student['className'] ?? ''}</td>
                  <td>
                    {self === ''
                      ? <span className="dcu-tel-muted">—</span>
                      : <span className="dcu-tel-number">{self}</span>}
                  </td>
                  <td>
                    {phones.father === ''
                      ? <span className="dcu-tel-muted">—</span>
                      : <span className="dcu-tel-number">{phones.father}</span>}
                  </td>
                  <td>
                    {phones.mother === ''
                      ? <span className="dcu-tel-muted">—</span>
                      : <span className="dcu-tel-number">{phones.mother}</span>}
                  </td>
                  <td>
                    {phones.guardian === ''
                      ? <span className="dcu-tel-muted">—</span>
                      : <span className="dcu-tel-number">{phones.guardian}</span>}
                  </td>
                </tr>
              })}
            </tbody>
          </table>
        </div>}
    </>
  })()

  return <div className="dcu-tel" data-dcu-telecom="">
    <style>{STYLE}</style>

    <header className="dcu-tel-header">
      <h2>{t('telecom.title')}</h2>
      <span className="dcu-tel-count">
        {/*
         * 三段计数：
         *   搜到的人（含没电话的）—— 让老师知道这次查到多少
         *   有电话的 —— 真正能导出的
         *   已选 —— 当前勾了多少
         *
         * 分开显示是因为「搜到 50 人」和「有电话 45 人」可能不一样，
         * 老师需要知道有 5 个人没填电话。
         */}
        {phase === 'ready'
          ? <>
            <span data-dcu-tel-total="">{t('telecom.totalCount').replace('{n}', String(filtered.length))}</span>
            <span className="dcu-tel-sep">·</span>
            <span>{t('telecom.phoneCount').replace('{n}', String(withPhoneCount))}</span>
            <span className="dcu-tel-sep">·</span>
            <span>{t('telecom.selectedCount').replace('{n}', String(selected.size))}</span>
          </>
          : null}
      </span>
    </header>

    {/* 筛选 */}
    <div className="dcu-tel-filters">
      <label className="dcu-tel-field">
        <span>{t('telecom.college')}</span>
        <select
          value={college}
          data-dcu-tel-college=""
          onChange={(event) => {
            setCollege(event.target.value)
            setMajor('')
            setClassName('')
            setSelected(new Set())
          }}
        >
          <option value="">{t('telecom.all')}</option>
          {collegeOptions.map(option => <option key={option.value} value={option.value}>
            {option.label}
          </option>)}
        </select>
      </label>

      <label className="dcu-tel-field">
        <span>{t('telecom.major')}</span>
        <select
          value={major}
          data-dcu-tel-major=""
          disabled={college === ''}
          title={college === '' ? t('telecom.pickCollegeFirst') : undefined}
          onChange={(event) => {
            setMajor(event.target.value)
            setClassName('')
            setSelected(new Set())
          }}
        >
          <option value="">{college === '' ? t('telecom.pickCollegeFirst') : t('telecom.all')}</option>
          {majorOptions.map(option => <option key={option.value} value={option.value}>
            {option.label}
          </option>)}
        </select>
      </label>

      <label className="dcu-tel-field">
        <span>{t('telecom.className')}</span>
        <select
          value={className}
          data-dcu-tel-class=""
          disabled={major === ''}
          title={major === '' ? t('telecom.pickMajorFirst') : undefined}
          onChange={(event) => {
            setClassName(event.target.value)
            setSelected(new Set())
          }}
        >
          <option value="">{major === '' ? t('telecom.pickMajorFirst') : t('telecom.all')}</option>
          {classOptions.map(option => <option key={option.value} value={option.value}>
            {option.label}
          </option>)}
        </select>
      </label>

      <label className="dcu-tel-field">
        <span>{t('telecom.search')}</span>
        <input
          type="text"
          value={keyword}
          placeholder={t('telecom.searchPlaceholder')}
          data-dcu-tel-search=""
          onChange={(event) => { setKeyword(event.target.value) }}
        />
      </label>

      <button type="button" className="dcu-tel-btn dcu-tel-primary" data-dcu-tel-search-btn=""
        disabled={searching || !canSearch}
        title={canSearch ? undefined : t('telecom.needConditionHint')}
        onClick={() => { void doSearch() }}>
        {searching ? t('telecom.searching') : t('telecom.searchBtn')}
      </button>

      <button type="button" className="dcu-tel-btn" onClick={() => {
        setCollege('')
        setMajor('')
        setClassName('')
        setKeyword('')
        setSelected(new Set())
        setPhase('idle')
        setStudents([])
        setMessage('')
      }}>
        {t('telecom.reset')}
      </button>
    </div>

    {body}

  </div>
}

const STYLE = `
.dcu-tel{display:flex;flex-direction:column;gap:14px;padding:20px;max-width:1100px;margin:0 auto;width:100%}
.dcu-tel-center{display:flex;flex-direction:column;align-items:center;gap:14px;padding:48px 20px}
.dcu-tel-header{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding-bottom:10px;border-bottom:1px solid rgba(0,0,0,.08)}
.dcu-tel-header h2{margin:0;font-size:16px;font-weight:600}
.dcu-tel-count{font-size:12.5px;color:var(--dcu-ttv-slot-text,#6b7280);font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:6px}
.dcu-tel-sep{color:var(--dcu-ttv-slot-text,#d1d5db)}

.dcu-tel-filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;align-items:end}
.dcu-tel-field{display:flex;flex-direction:column;gap:5px}
.dcu-tel-field span{font-size:12px;color:var(--dcu-ttv-slot-text,#4b5563)}
.dcu-tel-field select,.dcu-tel-field input{padding:7px 9px;border:1px solid rgba(0,0,0,.18);border-radius:6px;font-size:13px;background:transparent;color:inherit;outline:none}
.dcu-tel-field select:focus,.dcu-tel-field input:focus{border-color:#286aff}
.dcu-tel-field select:disabled{opacity:.55;cursor:not-allowed;background:rgba(0,0,0,.02)}

.dcu-tel-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dcu-tel-btn{padding:7px 15px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:13px;cursor:pointer}
.dcu-tel-btn:hover:not(:disabled){background:rgba(0,0,0,.04)}
.dcu-tel-btn:disabled{opacity:.5;cursor:default}
.dcu-tel-primary{background:#286aff;border-color:#286aff;color:#fff;font-weight:500}
.dcu-tel-primary:hover:not(:disabled){background:#1a56d6}
.dcu-tel-msg{font-size:12.5px;color:#146c2e;line-height:1.6}

.dcu-tel-table-wrap{overflow:auto;border:1px solid rgba(0,0,0,.1);border-radius:8px}
.dcu-tel-table{width:100%;border-collapse:collapse;font-size:13px}
.dcu-tel-table th{text-align:left;font-weight:500;font-size:12px;color:var(--dcu-ttv-slot-text,#6b7280);padding:9px 10px;border-bottom:1px solid rgba(0,0,0,.1);background:rgba(0,0,0,.02);position:sticky;top:0}
.dcu-tel-table td{padding:8px 10px;border-bottom:1px solid rgba(0,0,0,.05);font-variant-numeric:tabular-nums}
.dcu-tel-table tr:last-child td{border-bottom:none}
.dcu-tel-check{width:34px;text-align:center}
.dcu-tel-check input{width:15px;height:15px;cursor:pointer;margin:0}
.dcu-tel-muted{color:var(--dcu-ttv-slot-text,#9ca3af)}
/* 号码做成可选中的一段 —— 点一下就全选，方便复制到微信/手机 */
.dcu-tel-number{user-select:all;cursor:text;font-variant-numeric:tabular-nums}

.dcu-tel-needcondition{color:#a16207}
.dcu-tel-hint{margin:0;font-size:12.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-tel-note{margin:0;font-size:11.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#9ca3af)}
.dcu-tel-error{font-size:13px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}

@media (max-width:640px){
  .dcu-tel-filters{grid-template-columns:1fr}
}

body[data-ds-dark-theme] .dcu-tel-header{border-bottom-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-tel-field select,
body[data-ds-dark-theme] .dcu-tel-field input{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-tel-table-wrap{border-color:rgba(255,255,255,.12)}
body[data-ds-dark-theme] .dcu-tel-table th{background:rgba(255,255,255,.04);border-bottom-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-tel-table td{border-bottom-color:rgba(255,255,255,.06)}
`
