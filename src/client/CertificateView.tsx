/**
 * 在校证明 —— 按选定的学生在校证明模板批量生成 **Word 文档**。
 *
 * ## 流程
 *
 *   选模板（学信网未注册学籍 / 在学证明）
 *     → 选班级或填条件 → 搜索
 *     → 勾选学生
 *     → 生成 .docx（每名学生一份）→ 存到本机 → 打印 → 盖章
 *
 * ⚠️ 原来出 PDF（靠 LibreOffice 转换），但老师电脑上多半没装，
 * 转了也是失败。现在只出 .docx，老师自己打印或另存 PDF。
 *
 * ## 为什么搜索和「学生资料」一样要求条件
 *
 * 和那边同一个理由：进页面就拉全校学生，服务器压力大，而且老师
 * 99% 的时候只给某一个班开证明。所以这里也**必须带条件**才查。
 *
 * ## 权限
 *
 * 和学生资料完全一致（后端 `class_scope_condition`）：
 * 老师只能给自己班的学生开，选到别人的会被 403。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NS } from './locales.ts'
import {
  fetchLocalDicts, fetchLocalStudents, type LocalNode, type LocalStudent,
} from './student-source.ts'
import { openLoginHub, useLoginHub } from './login-hub.ts'

/** 每种证明类型（后端 `/certificates/templates` 返回）。 */
type TemplateOption = { id: string; label: string }

/**
 * 不能开证明的学生（后端 `/generate` 或 `/preview` 返回）。
 *
 * 两种情况会进来：
 *   · 学籍状态不是「在校」（`status` 有值）
 *   · 必填字段为空（`missing` 有值）
 *
 * `reasons` 是后端已经拼好的人话，直接显示即可。
 */
type BlockedStudent = {
  studentNo: string
  name: string
  status: string
  missing: string[]
  reasons: string[]
}

export function CertificateView({ t }: { t: TranslateNS<typeof NS> }) {
  const hub = useLoginHub()
  const signedIn = hub.status.xiaoshigong.kind === 'in'
  const mustChange = hub.extra.xiaoshigong.mustChangePassword === true
  const noClasses = signedIn
    && hub.extra.xiaoshigong.role !== 'admin'
    && (hub.extra.xiaoshigong.classes ?? []).length === 0

  const [templates, setTemplates] = useState<TemplateOption[]>([])
  const [template, setTemplate] = useState('')
  const [nodes, setNodes] = useState<LocalNode[]>([])

  const [filterCollege, setFilterCollege] = useState('')
  /** 勾选的班级（可多选）。*/
  const [filterClasses, setFilterClasses] = useState<string[]>([])
  const [filterStudentNo, setFilterStudentNo] = useState('')
  const [filterName, setFilterName] = useState('')
  const [filterIdCard, setFilterIdCard] = useState('')

  const [students, setStudents] = useState<LocalStudent[]>([])
  const [searched, setSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [picked, setPicked] = useState<string[]>([])

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  /* ---------------- 元数据 ---------------- */
  useEffect(() => {
    if (!signedIn || mustChange) return
    let alive = true
    void (async () => {
      try {
        const [tplRes, dicts] = await Promise.all([
          fetch(`${CODEX_UI_API_ENDPOINTS.certificates}/templates`, { cache: 'no-store' }),
          fetchLocalDicts(),
        ])
        if (!alive) return
        setNodes(dicts.nodes)
        if (tplRes.ok) {
          const data = await tplRes.json() as { templates?: TemplateOption[] }
          const list = Array.isArray(data.templates) ? data.templates : []
          setTemplates(list)
          /*
           * 默认选第一个 —— 由后端 `/templates` 的顺序决定。
           *
           * 用户要求「在学证明」排前面且默认选中（用得更多），
           * 所以后端把 `senior` 放在了第一位。前端不硬编码 id，
           * 以后学校想调顺序只改后端一处。
           */
          if (list.length > 0) setTemplate(prev => prev === '' ? list[0]!.id : prev)
        }
      } catch {
        /* 元数据失败不阻塞页面，搜索时还会再报 */
      }
    })()
    return () => { alive = false }
  }, [signedIn, mustChange])

  /* ---------------- 学院 / 专业 / 班级 三级联动 ---------------- */

  /*
   * 为什么做三级联动，而不是直接铺一个班级下拉：
   *   全校 200+ 个班，铺在一起老师要翻半天。选了学院只剩这个学院的专业，
   *   选了专业只剩这个专业的班 —— 点两次就能定位。
   *
   * **班级选项只来自被权限裁剪过的字典**（后端对老师只下发自己管的班），
   * 所以这里天然「只能选自己管的班」，前端不用再判权限。
   */
  const collegeOptions = useMemo(
    () => [...new Set(nodes.filter(node => node.kind === 'college').map(node => node.name))].sort(),
    [nodes],
  )

  const majorOptions = useMemo(() => {
    if (filterCollege === '') return []
    const college = nodes.find(node => node.kind === 'college' && node.name === filterCollege)
    if (college === undefined) return []
    return [...new Set(
      nodes.filter(node => node.kind === 'major' && node.parentId === college.id)
        .map(node => node.name),
    )].sort()
  }, [nodes, filterCollege])

  /**
   * 班级按**专业分组**，供勾选。
   *
   * ## 为什么分组
   *
   * 教务老师一次要给 8~9 个班开证明，这些班通常分散在同一个学院的
   * 几个专业下。平铺一长串不好找，按专业分组后一眼就能定位：
   *
   *     汽车制造与试验技术(五)
   *         ☑ 汽车制造25-1班    ☑ 汽车制造25-2班
   *     电气自动化技术(五)
   *         ☐ 电气自动化25-1班
   *
   * ## 权限
   *
   * 班级节点**只来自被权限裁剪过的字典** —— 后端对老师只下发自己管的班，
   * 所以这里天然选不到别人的班，前端不用再判权限。
   */
  const classGroups = useMemo(() => {
    const majorById = new Map<string, LocalNode>()
    for (const node of nodes) {
      if (node.kind === 'major') majorById.set(node.id, node)
    }
    const groups = new Map<string, string[]>()
    for (const node of nodes) {
      if (node.kind !== 'class') continue
      // 选了学院就只列这个学院的班
      const major = majorById.get(node.parentId)
      if (filterCollege !== '' && major !== undefined) {
        const collegeOfMajor = nodes.find(
          parent => parent.kind === 'college' && parent.id === major.parentId)
        if (collegeOfMajor !== undefined && collegeOfMajor.name !== filterCollege) continue
      }
      const key = major?.name ?? '其他'
      const list = groups.get(key) ?? []
      list.push(node.name)
      groups.set(key, list)
    }
    return [...groups.entries()]
      .map(([major, classes]) => ({
        major,
        classes: [...new Set(classes)].sort(),
      }))
      .sort((a, b) => a.major.localeCompare(b.major, 'zh-CN'))
  }, [nodes, filterCollege])

  /* ---------------- 搜索 ---------------- */
  const search = useCallback(async (): Promise<void> => {
    const className = filterClasses
    const studentNo = filterStudentNo.trim()
    const name = filterName.trim()
    const idCard = filterIdCard.trim()
    // 班级 / 学号 / 姓名 / 身份证，任意一个都能作为查询条件
    // 不勾班级也允许搜 —— 老师可能只知道学生名字，不知道在哪个班。
    // 这种情况下会在**自己负责的所有班**里找（后端按权限过滤）。
    const hasCondition = className.length > 0 || studentNo !== ''
      || name !== '' || idCard !== ''
    if (!hasCondition) {
      setError(t('cert.needCondition'))
      return
    }
    setSearching(true)
    setError('')
    setNotice('')
    try {
      const rows = await fetchLocalStudents({
        college: filterCollege,
        className,
        studentNo,
        name,
        // 模糊匹配：传一部分身份证号也能命中（后端用 ilike）
        idCard,
      })
      setStudents(rows)
      setPicked([])
      setSearched(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('cert.searchFailed'))
    } finally {
      setSearching(false)
    }
  }, [filterClasses, filterStudentNo, filterName, filterIdCard, t])

  const toggle = (id: string): void => {
    setPicked(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id])
  }

  /**
   * 点整行勾选 —— 但要排除「拖选文字」。
   *
   * ## 为什么用 mousedown/mouseup 而不是 onClick
   *
   * 老师想**复制一个学号**时，会按住鼠标从左拖到右选中文字，一松手 ——
   * 浏览器照样派发 `click`，结果人就莫名其妙被勾上了。
   *
   * 所以记录按下的位置，鼠标抬起时如果**移动超过阈值**就认定是在拖选，
   * 不触发勾选。
   */
  const pressAtRef = useRef<{ x: number; y: number } | null>(null)
  /** 拖动阈值（像素）：超过就当拖选，不当点击。 */
  const DRAG_THRESHOLD = 5

  const handleRowMouseDown = (event: React.MouseEvent): void => {
    pressAtRef.current = { x: event.clientX, y: event.clientY }
  }

  const handleRowClick = (event: React.MouseEvent, id: string): void => {
    // 点在复选框/链接/按钮上时交给它们自己处理，别重复触发
    const target = event.target as HTMLElement
    if (target.closest('input, a, button') !== null) return

    const start = pressAtRef.current
    pressAtRef.current = null
    if (start !== null) {
      const moved = Math.abs(event.clientX - start.x) > DRAG_THRESHOLD
        || Math.abs(event.clientY - start.y) > DRAG_THRESHOLD
      // 移动过 = 在选文字，不是在点行
      if (moved) return
    }

    if (busy) return
    toggle(id)
  }

  /* ---------------- 生成 ---------------- */
  /**
   * 超过多少人时先提醒一下。
   *
   * 正常一次开 100 份左右，但 8~9 个班勾下来可能到两三百。
   * 那时会生成两三百份 Word —— 打印、盖章、装订都是重活。
   * **不禁止**，只让老师确认一下「真的是这么多吗」。
   */
  const LARGE_BATCH = 100
  const [confirmLarge, setConfirmLarge] = useState(false)
  /**
   * 不能开证明的学生清单。
   *
   * 一非空就弹窗列出「谁 + 为什么」—— 只报一句"有 4 名学生不能开"
   * 老师不知道该补什么。
   */
  const [blocked, setBlocked] = useState<BlockedStudent[]>([])

  const generate = async (): Promise<void> => {
    if (picked.length === 0) {
      setError(t('cert.needStudents'))
      return
    }
    if (template === '') {
      setError(t('cert.needTemplate'))
      return
    }
    // 量大先确认，不确认就不发请求
    if (picked.length > LARGE_BATCH && !confirmLarge) {
      setConfirmLarge(true)
      return
    }
    setConfirmLarge(false)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.certificates}/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        /*
         * 传**完整的学生数据**，不是只传 id。
         *
         * 原来走后端时，后端自己查库；现在生成在插件本地（Host 侧），
         * 它拿不到数据库，所以要前端把数据带过去。
         */
        body: JSON.stringify({
          template,
          students: students.filter(item => picked.includes(item.id)),
        }),
      })
      /*
       * ## 响应是 JSON，不是文件流
       *
       * 原来后端生成 PDF 后直接把二进制吐回来，前端 `blob()` 下载。
       * 现在生成在 Host 本机完成、直接写盘，返回的是：
       *
       *   { ok: true, directory, files: [{ name, path }] }
       *   或 { ok: false, error, problems: [...] }（学生不合格）
       */
      const text = await response.text()
      let payload: {
        ok?: boolean
        directory?: string
        files?: { name: string; path: string }[]
        error?: string
        problems?: { studentNo: string; name: string; messages: string[] }[]
        /** 学籍专用章使用申请表（本批汇总一份；没生成出来时为空）。 */
        application?: { name: string; path: string }
        applicationError?: string
        /** 本批涉及的所有二级单位（>1 表示跨学院）。 */
        colleges?: string[]
        /** 学生记录里一个辅导员都没有。 */
        missingCounselor?: boolean
      }
      try {
        payload = JSON.parse(text) as typeof payload
      } catch {
        setError(text.trim() === ''
          ? `${t('cert.failed')}（HTTP ${response.status}）`
          : `${t('cert.failed')}：${text.slice(0, 200)}`)
        return
      }

      if (payload.ok !== true) {
        /*
         * 学生不合格时 Host 返回 `problems`，逐条列出 ——
         * 只显示「有 N 名学生不能开」，老师不知道该补什么。
         */
        if (Array.isArray(payload.problems) && payload.problems.length > 0) {
          setBlocked(payload.problems.map(item => ({
            studentNo: item.studentNo,
            name: item.name,
            status: '',
            missing: item.messages,
            reasons: item.messages,
          })) as unknown as BlockedStudent[])
          setError('')
          return
        }
        setError(payload.error ?? `${t('cert.failed')}（HTTP ${response.status}）`)
        return
      }

      const files = payload.files ?? []
      if (files.length === 0) {
        setError(t('cert.emptyFile'))
        return
      }

      /* 生成到本机了 —— 告诉老师存在哪儿，而不是「已下载」 */
      const lines = [
        `${t('cert.done').replace('{n}', String(files.length)).replace('{file}', '')}\n`
        + `已保存到：${payload.directory ?? ''}`,
      ]

      /*
       * 申请表是整批一份，和证明一起出的。
       *
       * 三种情况要分别说清楚：
       *   · 生成了          → 列在下面，老师知道盖章要带它
       *   · 模板出问题      → 证明不受影响，但要告诉老师补材料
       *   · 跨学院 / 缺辅导员 → 模板只有一个格子，盖章前得先处理
       */
      if (payload.application !== undefined) {
        lines.push(`盖章申请表：${payload.application.name}`)
      } else if ((payload.applicationError ?? '') !== '') {
        lines.push(`申请表没生成出来（证明不受影响）：${payload.applicationError ?? ''}`)
      }

      const colleges = payload.colleges ?? []
      if (colleges.length > 1) {
        lines.push(`注意：这批学生跨 ${String(colleges.length)} 个二级单位`
          + `（${colleges.join('、')}），申请表只填了第一个 —— 盖章前可能需要分开填。`)
      }
      if (payload.missingCounselor === true) {
        lines.push('注意：学生记录里没有辅导员姓名，申请表那一栏是空的，请手填。')
      }

      setNotice(lines.join('\n'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('cert.failed'))
    } finally {
      setBusy(false)
    }
  }

  /* ---------------- 未登录 / 需改密 ---------------- */
  if (!signedIn || mustChange) {
    return <div className="dcu-cert-page">
      <style>{CERT_STYLE}</style>
      <div className="dcu-cert-gate" data-dcu-cert-gate="">
        <p>{mustChange ? t('student.gateChangePassword') : t('student.gateNeedLogin')}</p>
        <button type="button" className="dcu-ttv-apply"
          onClick={() => { openLoginHub('xiaoshigong') }}>
          {mustChange ? t('student.gateChangePasswordAction') : t('student.gateOpen')}
        </button>
      </div>
    </div>
  }
  if (noClasses) {
    return <div className="dcu-cert-page">
      <style>{CERT_STYLE}</style>
      <div className="dcu-cert-gate" data-dcu-cert-gate="noclasses">
        <p>{t('loginHub.xsg.noClasses')}</p>
      </div>
    </div>
  }

  return <div className="dcu-cert-page" data-dcu-cert="">
    <style>{CERT_STYLE}</style>

    <div className="dcu-cert-head">
      <h2>{t('cert.title')}</h2>
      <p>{t('cert.desc')}</p>
    </div>

    {/* 模板选择 */}
    <div className="dcu-cert-templates" data-dcu-cert-templates="">
      <span className="dcu-cert-label">{t('cert.templateLabel')}</span>
      {templates.map(item => <label key={item.id} className="dcu-cert-radio"
        data-active={template === item.id}>
        <input type="radio" name="dcu-cert-template" value={item.id}
          checked={template === item.id} disabled={busy}
          data-dcu-cert-template={item.id}
          onChange={() => { setTemplate(item.id) }} />
        <span>{item.label}</span>
      </label>)}
    </div>

    {/* 学院（选了之后班级列表只列这个学院的） */}
    <div className="dcu-cert-filters" data-dcu-cert-filters="">
      <label>
        <span>{t('cert.college')}</span>
        <select value={filterCollege} disabled={searching}
          data-dcu-cert-college=""
          onChange={event => {
            // 换学院要清掉已勾的班级 —— 否则会留下别的学院的班
            setFilterCollege(event.target.value)
            setFilterClasses([])
          }}>
          <option value="">{t('cert.allColleges')}</option>
          {collegeOptions.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label>
        <span>{t('cert.studentNo')}</span>
        <input value={filterStudentNo} disabled={searching}
          data-dcu-cert-studentno="" placeholder={t('cert.fuzzy')}
          onChange={event => { setFilterStudentNo(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter') void search() }} />
      </label>
      <label>
        <span>{t('cert.name')}</span>
        <input value={filterName} disabled={searching}
          data-dcu-cert-name="" placeholder={t('cert.fuzzy')}
          onChange={event => { setFilterName(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter') void search() }} />
      </label>
      <label>
        <span>{t('cert.idCard')}</span>
        <input value={filterIdCard} disabled={searching}
          data-dcu-cert-idcard="" placeholder={t('cert.fuzzy')}
          onChange={event => { setFilterIdCard(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter') void search() }} />
      </label>
      <button type="button" className="dcu-ttv-reload" disabled={searching}
        data-dcu-cert-clear=""
        onClick={() => {
          setFilterCollege(''); setFilterClasses([])
          setFilterStudentNo(''); setFilterName(''); setFilterIdCard('')
          setStudents([]); setPicked([]); setSearched(false); setError('')
        }}>
        {t('cert.clear')}
      </button>
      <button type="button" className="dcu-ttv-apply" disabled={searching}
        data-dcu-cert-search=""
        onClick={() => { void search() }}>
        {searching ? t('cert.searching') : t('cert.search')}
      </button>
    </div>

    {/*
      班级多选：按专业分组。

      教务老师一次要给 8~9 个班开证明，这些班通常分散在同一个学院的
      几个专业下。按专业分组后一眼能定位，不用在长列表里翻。

      只列**被权限裁剪过的字典里的班**（后端对老师只下发自己管的班），
      所以这里天然选不到别人的。
    */}
    <div className="dcu-cert-classes" data-dcu-cert-classes="">
      <div className="dcu-cert-classes-head">
        <strong>{t('cert.pickClasses')}</strong>
        {classGroups.length > 0 && <>
          <button type="button" className="dcu-expdlg-link" disabled={searching}
            data-dcu-cert-classes-all=""
            onClick={() => {
              setFilterClasses(classGroups.flatMap(group => group.classes))
            }}>{t('cert.selectAllClasses')}</button>
          <button type="button" className="dcu-expdlg-link" disabled={searching}
            data-dcu-cert-classes-none=""
            onClick={() => { setFilterClasses([]) }}>{t('cert.clearClasses')}</button>
        </>}
        <span className="dcu-cert-classes-count" data-dcu-cert-classcount="">
          {t('cert.classPicked').replace('{n}', String(filterClasses.length))}
        </span>
      </div>

      {searching
        ? <p className="dcu-cert-hint">{t('cert.searching')}</p>
        : classGroups.length === 0
          ? <p className="dcu-cert-hint">{t('cert.noClass')}</p>
          : classGroups.map(group => <div key={group.major} className="dcu-cert-classgroup"
            data-dcu-cert-group={group.major}>
            <span className="dcu-cert-groupname">{group.major}</span>
            <div className="dcu-cert-classlist">
              {group.classes.map(name => <label key={name} className="dcu-cert-check"
                data-checked={filterClasses.includes(name)}>
                <input type="checkbox" checked={filterClasses.includes(name)}
                  disabled={searching} data-dcu-cert-pickclass={name}
                  onChange={event => {
                    setFilterClasses(prev => event.target.checked
                      ? [...prev, name]
                      : prev.filter(item => item !== name))
                  }} />
                <span>{name}</span>
              </label>)}
            </div>
          </div>)}
    </div>

    {error !== '' && <p className="dcu-cert-error" role="alert">{error}</p>}
    {notice !== '' && <p className="dcu-cert-notice">{notice}</p>}

    {!searched && <p className="dcu-cert-hint">{t('cert.needConditionHint')}</p>}

    {searched && students.length === 0 && <p className="dcu-cert-hint">{t('student.noResult')}</p>}

    {students.length > 0 && <>
      {/*
        **不提供「全选」**（用户明确要求）。

        原因：老师会挑一部分人开证明。有个全选按钮很容易手一滑把
        几百人全勾上 —— 那是几百页纸和几百次盖章，收不回来。
        所以只能一个个勾。
      */}
      <div className="dcu-cert-listhead">
        <span className="dcu-cert-count" data-dcu-cert-count="">
          {t('cert.pickedCount').replace('{n}', String(picked.length)).replace('{total}', String(students.length))}
        </span>
        <span className="dcu-cert-hint dcu-cert-listhint">{t('cert.noSelectAll')}</span>
        {/*
          生成按钮放在这一行右侧（用户指定位置）。
          原来在表格下方 —— 名单几十行时要滚到底才够得着，
          而「已选 N 人」正是决定要不要生成的判断依据，放一起更顺。
        */}
        <button type="button" className="dcu-ttv-apply dcu-cert-generate"
          disabled={busy || picked.length === 0}
          data-dcu-cert-generate=""
          onClick={() => { void generate() }}>
          {busy ? t('cert.generating') : t('cert.generate').replace('{n}', String(picked.length))}
        </button>
      </div>

      <table className="dcu-cert-table" data-dcu-cert-table="">
        <thead>
          <tr>
            <th />
            <th>{t('cert.colNo')}</th>
            <th>{t('cert.colName')}</th>
            <th>{t('cert.colClass')}</th>
            <th>{t('cert.colCollege')}</th>
            <th>{t('cert.colMajor')}</th>
          </tr>
        </thead>
        <tbody>
          {students.map(row => <tr key={row.id} data-dcu-cert-row={row.id}
            data-picked={picked.includes(row.id)}
            /*
             * 点整行就能勾选/取消 —— 一行一千多像素，复选框只有 13px，
             * 老师点偏了没反应会以为选不上。
             *
             * 复选框本身保留（老师可能习惯点它）；点它时由它自己处理，
             * handleRowClick 里用 closest('input') 排除了重复触发。
             */
            onClick={event => { handleRowClick(event, row.id) }}
            onMouseDown={handleRowMouseDown}>
            <td>
              <input type="checkbox" checked={picked.includes(row.id)} disabled={busy}
                data-dcu-cert-pick={row.id}
                onChange={() => { toggle(row.id) }} />
            </td>
            <td className="dcu-cert-mono">{row.studentNo}</td>
            <td>{row.name}</td>
            <td>{row.className}</td>
            <td>{row.college}</td>
            <td>{row.major}</td>
          </tr>)}
        </tbody>
      </table>
    </>}

    {/*
      量大确认：超过 LARGE_BATCH 人时先问一句。
      两三百页纸打出来、一张张盖章 —— 误操作代价不小，值得多一次点击。
    */}
    {confirmLarge && <div className="dcu-exp-mask" onClick={event => {
      if (event.target === event.currentTarget) setConfirmLarge(false)
    }}>
      <div className="dcu-cert-confirm" role="dialog" aria-modal="true" data-dcu-cert-confirm="">
        <strong>{t('cert.confirmTitle')}</strong>
        <p>{t('cert.confirmBody').replace('{n}', String(picked.length))}</p>
        <div className="dcu-cert-confirm-actions">
          <button type="button" className="dcu-ttv-reload"
            data-dcu-cert-confirm-cancel=""
            onClick={() => { setConfirmLarge(false) }}>
            {t('cert.cancel')}
          </button>
          <button type="button" className="dcu-ttv-apply"
            data-dcu-cert-confirm-ok=""
            onClick={() => { void generate() }}>
            {t('cert.confirmOk')}
          </button>
        </div>
      </div>
    </div>}

    {/*
      不能开证明的学生清单。

      **一次性列全** —— 不要让老师改一个、回来、再发现下一个。
      每条写清楚「谁」「哪个班」「为什么」，老师照着去学生资料里补。
    */}
    {blocked.length > 0 && <div className="dcu-exp-mask" onClick={event => {
      if (event.target === event.currentTarget) setBlocked([])
    }}>
      <div className="dcu-cert-confirm dcu-cert-blocked" role="dialog" aria-modal="true"
        data-dcu-cert-blocked="">
        <strong>{t('cert.blockedTitle').replace('{n}', String(blocked.length))}</strong>
        <p>{t('cert.blockedHint')}</p>
        <ul className="dcu-cert-blocked-list">
          {blocked.map(item => <li key={item.studentNo + item.name}
            data-dcu-cert-blocked-item={item.studentNo}>
            <span className="dcu-cert-blocked-who">
              {item.name}（{item.studentNo}）
            </span>
            <ul>
              {item.reasons.map((reason, index) =>
                <li key={index} className="dcu-cert-blocked-reason">{reason}</li>)}
            </ul>
          </li>)}
        </ul>
        <div className="dcu-cert-confirm-actions">
          <button type="button" className="dcu-ttv-apply"
            data-dcu-cert-blocked-ok=""
            onClick={() => { setBlocked([]) }}>
            {t('cert.blockedOk')}
          </button>
        </div>
      </div>
    </div>}
  </div>
}

const CERT_STYLE = `
/* 学生行：整行可点 */
.dcu-cert-table tbody tr{cursor:pointer;transition:background .12s}
.dcu-cert-table tbody tr:hover{background:rgba(0,0,0,.035)}
body[data-ds-dark-theme] .dcu-cert-table tbody tr:hover{background:rgba(255,255,255,.06)}
.dcu-cert-table tbody tr[data-picked=true]:hover{background:rgba(21,169,60,.11)}
/* 复选框本身也能点（老师可能习惯点它），光标保持默认 */
.dcu-cert-table tbody tr input[type=checkbox]{cursor:pointer}
/* 不能开证明的学生清单 */
.dcu-cert-blocked{width:min(520px,100%)}
.dcu-cert-blocked-list{margin:0 0 16px;padding:0 0 0 2px;list-style:none;max-height:300px;overflow:auto}
.dcu-cert-blocked-list>li{padding:8px 0;border-bottom:1px dashed rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-cert-blocked-list>li{border-bottom-color:rgba(255,255,255,.1)}
.dcu-cert-blocked-list>li:last-child{border-bottom:0}
.dcu-cert-blocked-who{font-size:12.5px;font-weight:600;display:block;margin-bottom:4px}
.dcu-cert-blocked-reason{font-size:12px;line-height:18px;color:#c0362c;list-style:none;padding-left:0}
.dcu-cert-blocked-reason::before{content:'· ';opacity:.6}
/* 班级多选：按专业分组 */
.dcu-cert-classes{margin:0 0 14px;padding:12px 14px;border-radius:10px;background:rgba(0,0,0,.03);max-height:260px;overflow:auto}
body[data-ds-dark-theme] .dcu-cert-classes{background:rgba(255,255,255,.05)}
.dcu-cert-classes-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px;font-size:12.5px}
.dcu-cert-classes-head strong{font-weight:600}
.dcu-cert-classes-count{margin-left:auto;font-size:12px;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cert-classes-count{color:rgba(255,255,255,.55)}
.dcu-cert-classgroup{display:flex;gap:12px;align-items:flex-start;padding:5px 0;border-top:1px dashed rgba(0,0,0,.07)}
body[data-ds-dark-theme] .dcu-cert-classgroup{border-top-color:rgba(255,255,255,.08)}
.dcu-cert-classgroup:first-of-type{border-top:0}
.dcu-cert-groupname{flex:none;width:190px;font-size:12px;color:var(--dcu-ttv-slot,#5b6961);padding-top:3px}
body[data-ds-dark-theme] .dcu-cert-groupname{color:rgba(255,255,255,.6)}
.dcu-cert-classlist{display:flex;flex-wrap:wrap;gap:4px 14px;flex:1}
.dcu-cert-classlist .dcu-cert-check{font-size:12.5px;padding:2px 4px;border-radius:6px;cursor:pointer}
.dcu-cert-classlist .dcu-cert-check[data-checked=true]{background:rgba(21,169,60,.1)}
.dcu-cert-listhint{margin:0;font-size:11.5px;color:var(--dcu-ttv-slot,#8a948e)}
/* 量大确认 */
.dcu-cert-confirm{width:min(420px,100%);padding:20px 22px;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 24px 64px rgba(16,24,20,.28);box-sizing:border-box}
body[data-ds-dark-theme] .dcu-cert-confirm{background:#22271f;color:#e6ebe8}
.dcu-cert-confirm strong{font-size:14px;display:block;margin-bottom:8px}
.dcu-cert-confirm p{margin:0 0 16px;font-size:12.5px;line-height:19px;color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-cert-confirm p{color:rgba(255,255,255,.65)}
.dcu-cert-confirm-actions{display:flex;justify-content:flex-end;gap:10px}
.dcu-cert-page{padding:20px 24px;font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b);overflow:auto;height:100%;box-sizing:border-box}
body[data-ds-dark-theme] .dcu-cert-page{color:#e6ebe8}
.dcu-cert-head h2{margin:0 0 6px;font-size:16px;font-weight:600}
.dcu-cert-head p{margin:0 0 16px;color:var(--dcu-ttv-slot,#5b6961);font-size:12.5px;line-height:19px;max-width:760px}
body[data-ds-dark-theme] .dcu-cert-head p{color:rgba(255,255,255,.6)}
.dcu-cert-gate{display:flex;flex-direction:column;align-items:center;gap:12px;margin:30px auto;padding:20px 24px;max-width:560px;border-radius:12px;border:1px dashed rgba(0,0,0,.16);text-align:center}
body[data-ds-dark-theme] .dcu-cert-gate{border-color:rgba(255,255,255,.2)}
.dcu-cert-gate p{margin:0;font-size:13px;line-height:20px;color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-cert-gate p{color:rgba(255,255,255,.65)}
.dcu-cert-templates{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:14px;padding:12px 14px;border-radius:10px;background:rgba(0,0,0,.03)}
body[data-ds-dark-theme] .dcu-cert-templates{background:rgba(255,255,255,.05)}
.dcu-cert-label{font-size:12.5px;font-weight:600;color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-cert-label{color:rgba(255,255,255,.6)}
.dcu-cert-radio{display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:8px;border:1px solid rgba(0,0,0,.14);cursor:pointer;font-size:12.5px}
.dcu-cert-radio[data-active=true]{border-color:#15a93c;background:rgba(21,169,60,.08);font-weight:600}
body[data-ds-dark-theme] .dcu-cert-radio{border-color:rgba(255,255,255,.2)}
.dcu-cert-filters{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.dcu-cert-filters label{display:flex;flex-direction:column;gap:3px;font-size:12px}
.dcu-cert-filters label span{color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-cert-filters label span{color:rgba(255,255,255,.55)}
.dcu-cert-filters select,.dcu-cert-filters input{font:inherit;font-size:12.5px;padding:6px 9px;border-radius:7px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit;min-width:130px}
body[data-ds-dark-theme] .dcu-cert-filters select,body[data-ds-dark-theme] .dcu-cert-filters input{border-color:rgba(255,255,255,.2)}
.dcu-cert-error{margin:8px 0;padding:8px 11px;border-radius:8px;background:rgba(192,54,44,.09);color:#c0362c;font-size:12.5px}
.dcu-cert-notice{margin:8px 0;padding:8px 11px;border-radius:8px;background:rgba(21,169,60,.08);color:#128a34;font-size:12.5px;line-height:1.7;white-space:pre-line}
.dcu-cert-hint{margin:14px 0;font-size:12.5px;line-height:19px;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cert-hint{color:rgba(255,255,255,.55)}
.dcu-cert-listhead{display:flex;align-items:center;gap:14px;margin:10px 0 6px}
/* 生成按钮：靠右，和「已选 N 人」同一行 */
.dcu-cert-generate{margin-left:auto;flex:none}
.dcu-cert-check{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer}
.dcu-cert-count{font-size:12px;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cert-count{color:rgba(255,255,255,.55)}
.dcu-cert-table{width:100%;border-collapse:collapse;font-size:12.5px}
.dcu-cert-table th{text-align:left;font-weight:600;padding:7px 10px;border-bottom:1px solid rgba(0,0,0,.12);color:var(--dcu-ttv-slot,#5b6961);white-space:nowrap}
body[data-ds-dark-theme] .dcu-cert-table th{border-bottom-color:rgba(255,255,255,.16);color:rgba(255,255,255,.6)}
.dcu-cert-table td{padding:6px 10px;border-bottom:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-cert-table td{border-bottom-color:rgba(255,255,255,.08)}
.dcu-cert-table tr[data-picked=true]{background:rgba(21,169,60,.07)}
.dcu-cert-mono{font-variant-numeric:tabular-nums;font-family:ui-monospace,monospace}
`
