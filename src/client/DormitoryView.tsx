/**
 * 宿舍管理 —— 看自己分管的学生都住在哪些宿舍，支持批量换宿舍。
 *
 * ## 数据从哪来
 *
 * 直接读学生资料上的 `dormBuilding` / `dormRoom` 字段（后端 `/dormitory/overview`
 * 已经按「宿舍楼 → 房间 → 班级」分好组）。**不另建宿舍表** ——
 * 宿舍是学生的属性，学生资料那边永远一致。
 *
 * ## 权限
 *
 * 和学生资料同一套班级范围：老师只能看/改自己班的学生。
 *
 * ## 未分配
 *
 * 宿舍楼或房间号**任一为空**就算未分配，单独列一个分组 ——
 * 老师得能看见谁还没安排，而不是被悄悄塞进某个宿舍。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NS } from './locales.ts'
import type { DoorplateRoom } from '../doorplate.ts'
import { openLoginHub, useLoginHub } from './login-hub.ts'

type DormStudent = {
  id: string
  studentNo: string
  name: string
  className: string
  college: string
  major: string
  nation: string
  gender: string
  phone: string
  dormBuilding: string
  dormRoom: string
}

type RoomGroup = {
  room: string
  total: number
  /** 这个房间最多住几人（后端算好，没设过就是 6）。 */
  capacity: number
  /** 人数 > 容量。 */
  overCapacity: boolean
  /** 同一间宿舍里同时有男生和女生。 */
  isMixed: boolean
  /** 房间里出现的性别（空字符串已过滤）。 */
  genders: string[]
  classes: { className: string; students: DormStudent[] }[]
}

type BuildingGroup = {
  building: string
  total: number
  rooms: RoomGroup[]
}

type Overview = {
  ok: boolean
  total: number
  buildings: BuildingGroup[]
  unassigned: { total: number; students: DormStudent[] }
}

export function DormitoryView({ t }: { t: TranslateNS<typeof NS> }) {
  const hub = useLoginHub()
  const signedIn = hub.status.xiaoshigong.kind === 'in'
  const mustChange = hub.extra.xiaoshigong.mustChangePassword === true
  const noClasses = signedIn
    && hub.extra.xiaoshigong.role !== 'admin'
    && (hub.extra.xiaoshigong.classes ?? []).length === 0

  const [data, setData] = useState<Overview | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  /** 展开的节点：`b:4号公寓` / `r:4号公寓/331室` */
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  /** 筛选 */
  const [filterBuilding, setFilterBuilding] = useState('')
  const [filterClass, setFilterClass] = useState('')
  const [filterName, setFilterName] = useState('')

  /** 多选（用于批量换宿舍） */
  const [picked, setPicked] = useState<string[]>([])
  const [moving, setMoving] = useState(false)

  /**
   * 是不是管理员 —— **只有管理员能改宿舍容量**（用户确认）。
   *
   * 容量是客观事实（401 就是 6 人间），不该随老师个人想法变；
   * 而且老师人多手杂，谁都能改迟早吵起来。
   */
  const isAdmin = hub.extra.xiaoshigong.role === 'admin'

  /** 改容量时正在保存的房间（`楼/房间`），用来禁用输入避免连点。 */
  const [savingCapacity, setSavingCapacity] = useState('')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.dormitory}/overview`, {
        cache: 'no-store',
      })
      if (!response.ok) {
        setError(`${t('dorm.loadFailed')}（HTTP ${response.status}）`)
        return
      }
      const payload = await response.json() as Overview
      setData(payload)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('dorm.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    if (!signedIn || mustChange) return
    void load()
  }, [signedIn, mustChange, load])

  /* ---------------- 筛选后的树 ---------------- */

  const keyword = filterName.trim()

  /** 一个学生是否命中当前筛选。 */
  const hit = useCallback((student: DormStudent): boolean => {
    if (filterClass !== '' && student.className !== filterClass) return false
    if (keyword !== '' && !student.name.includes(keyword) && !student.studentNo.includes(keyword)) {
      return false
    }
    return true
  }, [filterClass, keyword])

  /**
   * 过滤后的树。
   *
   * 筛选是**逐层往下筛**的：楼 → 房间 → 班级 → 学生，
   * 空掉的房间/楼整个不显示（而不是显示成 0 人，那样反而乱）。
   */
  const tree = useMemo(() => {
    if (data === undefined) return { buildings: [] as BuildingGroup[], unassigned: [] as DormStudent[] }

    const buildings: BuildingGroup[] = []
    for (const building of data.buildings) {
      if (filterBuilding !== '' && building.building !== filterBuilding) continue
      const rooms: RoomGroup[] = []
      for (const room of building.rooms) {
        const classes = room.classes
          .map(group => ({
            className: group.className,
            students: group.students.filter(hit),
          }))
          .filter(group => group.students.length > 0)
        if (classes.length === 0) continue
        rooms.push({
          room: room.room,
          total: classes.reduce((sum, group) => sum + group.students.length, 0),
          /*
           * 这几项**原样用后端的值**，不在前端重算：
           *
           * `isMixed` / `overCapacity` / `capacity` 是拿**整间宿舍**算出来的。
           * 前端筛选（按班级/姓名）只显示一部分人，但"这间宿舍是否混住、
           * 是否超员"不因为筛选而改变 —— 重算会得出错误的结论。
           */
          capacity: room.capacity,
          overCapacity: room.overCapacity,
          isMixed: room.isMixed,
          genders: room.genders,
          classes,
        })
      }
      if (rooms.length === 0) continue
      buildings.push({
        building: building.building,
        total: rooms.reduce((sum, room) => sum + room.total, 0),
        rooms,
      })
    }

    return {
      buildings,
      unassigned: data.unassigned.students.filter(hit),
    }
  }, [data, filterBuilding, filterClass, hit])

  /** 筛选下拉的数据来源（始终用全量，不用过滤后的，否则选项会越选越少）。 */
  const buildingOptions = useMemo(
    () => (data?.buildings ?? []).map(item => item.building),
    [data],
  )
  const classOptions = useMemo(() => {
    const names = new Set<string>()
    for (const building of data?.buildings ?? []) {
      for (const room of building.rooms) {
        for (const group of room.classes) names.add(group.className)
      }
    }
    for (const student of data?.unassigned.students ?? []) names.add(student.className)
    return [...names].sort()
  }, [data])

  const matchedCount = useMemo(() => {
    const fromRooms = tree.buildings.reduce((sum, b) => sum + b.total, 0)
    return fromRooms + tree.unassigned.length
  }, [tree])

  /* ---------------- 交互 ---------------- */

  const toggleNode = (key: string): void => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const allStudents = useMemo(() => {
    const list: DormStudent[] = []
    for (const building of tree.buildings) {
      for (const room of building.rooms) {
        for (const group of room.classes) list.push(...group.students)
      }
    }
    list.push(...tree.unassigned)
    return list
  }, [tree])

  const toggleStudent = (id: string): void => {
    setPicked(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id])
  }

  /** 拖选文字时不误触（和在校证明同一个处理）。 */
  const pressAtRef = useRef<{ x: number; y: number } | null>(null)
  const DRAG_THRESHOLD = 5
  const handleRowMouseDown = (event: React.MouseEvent): void => {
    pressAtRef.current = { x: event.clientX, y: event.clientY }
  }
  const handleRowClick = (event: React.MouseEvent, id: string): void => {
    const target = event.target as HTMLElement
    if (target.closest('input, a, button') !== null) return
    const start = pressAtRef.current
    pressAtRef.current = null
    if (start !== null) {
      const moved = Math.abs(event.clientX - start.x) > DRAG_THRESHOLD
        || Math.abs(event.clientY - start.y) > DRAG_THRESHOLD
      if (moved) return
    }
    toggleStudent(id)
  }

  /* ---------------- 改容量（管理员） ---------------- */

  /**
   * 设置某个房间的人数上限。
   *
   * 传默认值（6）时后端会把覆盖记录删掉，回到默认 ——
   * 免得表里堆一堆"设成 6 人"的无意义行。
   */
  const saveCapacity = async (building: string, room: string, value: number): Promise<void> => {
    if (!Number.isInteger(value) || value < 1 || value > 50) {
      setError(t('dorm.capacityFailed'))
      return
    }
    const key = `${building}/${room}`
    setSavingCapacity(key)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.dormitory}/set-capacity`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ building, room, capacity: value }),
      })
      const payload = await response.json() as { ok?: boolean; message?: string; detail?: unknown }
      if (!response.ok || payload.ok !== true) {
        setError(typeof payload.detail === 'string'
          ? payload.detail
          : t('dorm.capacityFailed'))
        return
      }
      setNotice(payload.message ?? t('dorm.capacitySaved').replace('{n}', String(value)))
      // 重新拉一遍，让超员标记按新容量重算
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('dorm.capacityFailed'))
    } finally {
      setSavingCapacity('')
    }
  }

  /* ---------------- 导出 ---------------- */

  /*
   * 导出分两步：**先弹窗填辅导员电话，再生成**。
   *
   * 门牌要印「辅导员姓名（电话）」，但学生表里只有辅导员姓名、
   * 没有电话（`phone` 是学生本人的）。用户确认：导出时弹窗让老师填，
   * **不保存**，每次重填。
   */
  const [exporting, setExporting] = useState(false)

  /** 真正生成并下载（弹窗里点「生成门牌」时调）。 */
  const runExport = async (
    rooms: DoorplateRoom[],
    counselorPhones: Record<string, string>,
  ): Promise<boolean> => {
    setError('')
    setNotice('')
    try {
      /*
       * ## 门牌在**本机生成**
       *
       * 原来走后端 `/dormitory/export`：后端填模板，把 docx 二进制吐回来，
       * 前端 `blob()` 下载。
       *
       * 现在：Host 读插件里的模板、本地填、直接写盘，返回 JSON：
       *
       *     { ok: true, directory, path }
       */
      /*
       * 先让老师选存到哪儿 —— 和「导出学生数据」保持一致。
       * 取消就中止（不静默存默认目录）。
       */
      const pickResponse = await fetch(
        `${CODEX_UI_API_ENDPOINTS.preferences}/pick-directory`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: '选择宿舍门牌的保存位置' }),
        })
      let outputDir = ''
      if (pickResponse.ok) {
        const pickData = await pickResponse.json() as { path?: string }
        outputDir = pickData.path ?? ''
      }
      if (outputDir === '') {
        setError('已取消导出。')
        return false
      }

      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.dormitory}/export-docx`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rooms,
          counselorPhones,
          outputDir,
          fileName: `宿舍门牌-${rooms.length}间.docx`,
        }),
      })

      const text = await response.text()
      let payload: { ok?: boolean; directory?: string; path?: string; error?: string }
      try {
        payload = JSON.parse(text) as typeof payload
      } catch {
        setError(text.trim() === ''
          ? `${t('dorm.exportFailed')}（HTTP ${response.status}）`
          : `${t('dorm.exportFailed')}：${text.slice(0, 200)}`)
        return false
      }
      if (!response.ok || payload.ok !== true) {
        setError(payload.error ?? `${t('dorm.exportFailed')}（HTTP ${response.status}）`)
        return false
      }

      const savedPath = payload.path ?? ''
      setNotice(`${t('dorm.exported').replace('{file}', savedPath)}`)
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('dorm.exportFailed'))
      return false
    }
  }

  /* ---------------- 未登录 / 需改密 ---------------- */
  if (!signedIn || mustChange) {
    return <div className="dcu-dorm-page">
      <style>{DORM_STYLE}</style>
      <div className="dcu-dorm-gate">
        <p>{mustChange ? t('student.gateChangePassword') : t('student.gateNeedLogin')}</p>
        <button type="button" className="dcu-ttv-apply"
          onClick={() => { openLoginHub('xiaoshigong') }}>
          {mustChange ? t('student.gateChangePasswordAction') : t('student.gateOpen')}
        </button>
      </div>
    </div>
  }
  if (noClasses) {
    return <div className="dcu-dorm-page">
      <style>{DORM_STYLE}</style>
      <div className="dcu-dorm-gate"><p>{t('loginHub.xsg.noClasses')}</p></div>
    </div>
  }

  return <div className="dcu-dorm-page" data-dcu-dorm="">
    <style>{DORM_STYLE}</style>

    <div className="dcu-dorm-head">
      <h2>{t('dorm.title')}</h2>
      <p>{t('dorm.desc')}</p>
    </div>

    {/* 筛选 */}
    <div className="dcu-dorm-filters" data-dcu-dorm-filters="">
      <label>
        <span>{t('dorm.building')}</span>
        <select value={filterBuilding} data-dcu-dorm-building=""
          onChange={event => { setFilterBuilding(event.target.value) }}>
          <option value="">{t('dorm.allBuildings')}</option>
          {buildingOptions.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label>
        <span>{t('dorm.class')}</span>
        <select value={filterClass} data-dcu-dorm-class=""
          onChange={event => { setFilterClass(event.target.value) }}>
          <option value="">{t('dorm.allClasses')}</option>
          {classOptions.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label>
        <span>{t('dorm.student')}</span>
        <input value={filterName} data-dcu-dorm-name=""
          placeholder={t('dorm.namePlaceholder')}
          onChange={event => { setFilterName(event.target.value) }} />
      </label>
      <button type="button" className="dcu-ttv-reload" data-dcu-dorm-refresh=""
        disabled={loading} onClick={() => { void load() }}>
        {loading ? t('dorm.loading') : t('dorm.refresh')}
      </button>
      <button type="button" className="dcu-ttv-apply" data-dcu-dorm-export=""
        onClick={() => { setExporting(true) }}>
        {t('dorm.exportDoorplate')}
      </button>
    </div>

    {error !== '' && <p className="dcu-dorm-error" role="alert">{error}</p>}
    {notice !== '' && <p className="dcu-dorm-notice">{notice}</p>}

    <div className="dcu-dorm-summary" data-dcu-dorm-summary="">
      {t('dorm.summary')
        .replace('{n}', String(matchedCount))
        .replace('{all}', String(data?.total ?? 0))}
      {picked.length > 0 && <span className="dcu-dorm-picked">
        {t('dorm.picked').replace('{n}', String(picked.length))}
      </span>}
      {picked.length > 0 && <button type="button" className="dcu-ttv-apply dcu-dorm-movebtn"
        data-dcu-dorm-move=""
        onClick={() => { setMoving(true) }}>
        {t('dorm.moveTitle')}
      </button>}
      {picked.length > 0 && <button type="button" className="dcu-expdlg-link"
        onClick={() => { setPicked([]) }}>{t('dorm.clearPick')}</button>}
    </div>

    {loading && data === undefined && <p className="dcu-dorm-hint">{t('dorm.loading')}</p>}
    {!loading && data !== undefined && allStudents.length === 0
      && <p className="dcu-dorm-hint">{t('dorm.empty')}</p>}
    {data !== undefined && allStudents.length > 0 && matchedCount === 0
      && <p className="dcu-dorm-hint">{t('dorm.noMatch')}</p>}

    {/* 折叠树 */}
    <div className="dcu-dorm-tree" data-dcu-dorm-tree="">
      {tree.buildings.map(building => {
        const bKey = `b:${building.building}`
        const open = expanded.has(bKey)
        return <section key={building.building} className="dcu-dorm-building"
          data-dcu-dorm-building-node={building.building}>
          <button type="button" className="dcu-dorm-node"
            data-dcu-dorm-toggle={bKey}
            onClick={() => { toggleNode(bKey) }}>
            <span className="dcu-dorm-caret">{open ? '▾' : '▸'}</span>
            <strong>{building.building}</strong>
            <span className="dcu-dorm-count">{t('dorm.people').replace('{n}', String(building.total))}</span>
          </button>

          {open && building.rooms.map(room => {
            const rKey = `r:${building.building}/${room.room}`
            const roomOpen = expanded.has(rKey)
            return <div key={room.room} className="dcu-dorm-room"
              data-dcu-dorm-room-node={`${building.building}/${room.room}`}>
              <button type="button" className="dcu-dorm-node dcu-dorm-roomhead"
                data-dcu-dorm-toggle={rKey}
                /* 有问题的宿舍整行变红底（混住优先级最高，其次超员） */
                data-flag={room.isMixed ? 'mixed' : room.overCapacity ? 'over' : undefined}
                onClick={() => { toggleNode(rKey) }}>
                <span className="dcu-dorm-caret">{roomOpen ? '▾' : '▸'}</span>
                <strong className="dcu-dorm-roomname"
                  data-flag={room.isMixed ? 'mixed' : room.overCapacity ? 'over' : undefined}>
                  {room.room}
                </strong>
                <span className="dcu-dorm-count">{t('dorm.people').replace('{n}', String(room.total))}</span>

                {/*
                  问题提示：红色文字 + 图标（用户要求）。
                  只标图标的话老师容易忽略，所以要把**具体什么毛病**写出来。
                */}
                {room.isMixed && <span className="dcu-dorm-flag dcu-dorm-flag-mixed"
                  data-dcu-dorm-mixed="">
                  ⚠ {t('dorm.mixedGender').replace('{genders}', room.genders.join('/'))}
                </span>}
                {room.overCapacity && <span className="dcu-dorm-flag dcu-dorm-flag-over"
                  data-dcu-dorm-over="">
                  ⚠ {t('dorm.overCapacityLabel')
                    .replace('{n}', String(room.total))
                    .replace('{max}', String(room.capacity))}
                </span>}

                <span className="dcu-dorm-classes">
                  {room.classes.map(group => (
                    <span key={group.className} className="dcu-dorm-tag">
                      {group.className} {group.students.length}
                    </span>
                  ))}
                </span>

                {/*
                  容量只给管理员改（用户确认）。
                  放在最右边，和班级标签分开 —— 免得老师误以为是筛选控件。
                  点输入框不要触发折叠，所以外层按钮要挡住事件。
                */}
                {isAdmin && <span className="dcu-dorm-capacity"
                  onClick={event => event.stopPropagation()}>
                  {t('dorm.capacityLabel')}
                  <input type="number" min={1} max={50}
                    key={room.capacity}
                    defaultValue={room.capacity}
                    disabled={savingCapacity === `${building.building}/${room.room}`}
                    data-dcu-dorm-capacity={`${building.building}/${room.room}`}
                    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
                    onBlur={event => {
                      const next = Number(event.target.value)
                      if (next === room.capacity) return   // 没改就不发请求
                      void saveCapacity(building.building, room.room, next)
                    }} />
                </span>}
              </button>

              {roomOpen && room.classes.map(group => <div key={group.className}
                className="dcu-dorm-classgroup">
                <div className="dcu-dorm-classname">{group.className}</div>
                <table className="dcu-dorm-table">
                  <thead>
                    <tr>
                      <th />
                      <th>{t('dorm.colName')}</th>
                      <th>{t('dorm.colNo')}</th>
                      <th>{t('dorm.colNation')}</th>
                      <th>{t('dorm.colGender')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.students.map(student => <tr key={student.id}
                      data-dcu-dorm-student={student.id}
                      data-picked={picked.includes(student.id)}
                      onClick={event => { handleRowClick(event, student.id) }}
                      onMouseDown={handleRowMouseDown}>
                      <td>
                        <input type="checkbox" checked={picked.includes(student.id)}
                          data-dcu-dorm-pick={student.id}
                          onChange={() => { toggleStudent(student.id) }} />
                      </td>
                      <td>{student.name}</td>
                      <td className="dcu-dorm-mono">{student.studentNo}</td>
                      <td>{student.nation}</td>
                      <td>{student.gender}</td>
                    </tr>)}
                  </tbody>
                </table>
              </div>)}
            </div>
          })}
        </section>
      })}

      {/* 未分配宿舍 */}
      {tree.unassigned.length > 0 && (() => {
        const uKey = 'b:__unassigned__'
        const open = expanded.has(uKey)
        const groups = new Map<string, DormStudent[]>()
        for (const student of tree.unassigned) {
          const key = student.className === '' ? '（未分班）' : student.className
          groups.set(key, [...(groups.get(key) ?? []), student])
        }
        return <section className="dcu-dorm-building dcu-dorm-unassigned"
          data-dcu-dorm-unassigned="">
          <button type="button" className="dcu-dorm-node" data-dcu-dorm-toggle={uKey}
            onClick={() => { toggleNode(uKey) }}>
            <span className="dcu-dorm-caret">{open ? '▾' : '▸'}</span>
            <strong>{t('dorm.unassigned')}</strong>
            <span className="dcu-dorm-count">
              {t('dorm.people').replace('{n}', String(tree.unassigned.length))}
            </span>
          </button>
          {open && [...groups.keys()].sort().map(classKey => <div key={classKey}
            className="dcu-dorm-classgroup">
            <div className="dcu-dorm-classname">{classKey}</div>
            <table className="dcu-dorm-table">
              <tbody>
                {groups.get(classKey)!.map(student => <tr key={student.id}
                  data-dcu-dorm-student={student.id}
                  data-picked={picked.includes(student.id)}
                  onClick={event => { handleRowClick(event, student.id) }}
                  onMouseDown={handleRowMouseDown}>
                  <td>
                    <input type="checkbox" checked={picked.includes(student.id)}
                      data-dcu-dorm-pick={student.id}
                      onChange={() => { toggleStudent(student.id) }} />
                  </td>
                  <td>{student.name}</td>
                  <td className="dcu-dorm-mono">{student.studentNo}</td>
                  <td>{student.nation}</td>
                  <td>{student.gender}</td>
                </tr>)}
              </tbody>
            </table>
          </div>)}
        </section>
      })()}
    </div>

    {moving && <MoveDialog
      t={t}
      ids={picked}
      buildings={buildingOptions}
      onClose={() => { setMoving(false) }}
      onDone={async message => {
        setMoving(false)
        setPicked([])
        setNotice(message)
        await load()
      }}
    />}

    {exporting && <ExportDialog
      t={t}
      buildings={data?.buildings ?? []}
      onClose={() => { setExporting(false) }}
      onExport={async (rooms, phones) => {
        const ok = await runExport(rooms, phones)
        if (ok) setExporting(false)
        return ok
      }}
    />}
  </div>
}

/* ------------------------------------------------------------------ */
/* 换宿舍弹窗                                                          */
/* ------------------------------------------------------------------ */

/**
 * 换宿舍：选宿舍楼 + 房间号，房间号支持**从字典模糊匹配**。
 *
 * 用户要求：可以手输，输入时自动跳出匹配项供选择。
 */
function MoveDialog({
  t, ids, buildings, onClose, onDone,
}: {
  t: TranslateNS<typeof NS>
  ids: string[]
  buildings: string[]
  onClose: () => void
  onDone: (message: string) => void | Promise<void>
}) {
  /*
   * 宿舍楼：优先用**字典里的全部楼**，而不只是 overview 里有人住的那些。
   *
   * overview 只返回"有学生入住"的楼 —— 老师想把学生调到空楼就选不到。
   * 所以这里进弹窗时单独拉一次字典，拿完整的宿舍楼清单
   *（含「未分配」）。拉不到时退回调用方传进来的那份。
   */
  const [buildingList, setBuildingList] = useState<string[]>(buildings)
  const [building, setBuilding] = useState(buildings[0] ?? '')
  const [room, setRoom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  /**
   * 宿舍楼 → 该楼下的房间。
   *
   * 为什么要这份映射：字典里 911 个房间，全铺在一个下拉里没法找
   *（4号公寓就有 178 间）。**按选中的楼过滤**之后只剩一两百个，
   * 还能靠输入首字母快速定位。
   */
  const [roomsByBuilding, setRoomsByBuilding] = useState<Map<string, string[]>>(new Map())

  /* 候选：从字典里取宿舍楼 / 宿舍号节点（进弹窗时拉一次） */
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const response = await fetch(
          `${CODEX_UI_API_ENDPOINTS.studentCloud}?mode=dicts`, { cache: 'no-store' })
        if (!response.ok) return
        const payload = await response.json() as {
          nodes?: { id: string; kind: string; name: string; parentId: string }[]
        }
        if (!alive) return
        const nodes = payload.nodes ?? []

        /*
         * 宿舍楼：保留字典里的顺序（「未分配」排第一），不要去重排序 ——
         * 后端已经按 sort_order 排好了，前端再 sort 会打乱。
         */
        const buildingNodes = nodes.filter(node => node.kind === 'dormBuilding')
        const buildingNames = buildingNodes
          .map(node => node.name.trim())
          .filter(name => name !== '')
        if (buildingNames.length > 0) {
          setBuildingList(buildingNames)
          // 当前没选东西时，默认选第一个（就是「未分配」）
          setBuilding(prev => prev === '' ? buildingNames[0]! : prev)
        }

        /* 房间按 parentId 归到各自楼下 */
        const nameById = new Map(
          buildingNodes.map(node => [node.id, node.name.trim()]),
        )
        const grouped = new Map<string, string[]>()
        for (const node of nodes) {
          if (node.kind !== 'dormRoom') continue
          const parentName = nameById.get(node.parentId)
          if (parentName === undefined) continue
          const roomName = node.name.trim()
          if (roomName === '') continue
          const list = grouped.get(parentName) ?? []
          if (!list.includes(roomName)) list.push(roomName)
          grouped.set(parentName, list)
        }
        // 房间按名字排序（101室、102室……），字典的 sort_order 不一定可靠
        for (const [key, list] of grouped) {
          grouped.set(key, [...list].sort((a, b) =>
            a.localeCompare(b, 'zh-CN', { numeric: true })))
        }
        setRoomsByBuilding(grouped)
      } catch {
        /* 拿不到字典时下拉会是空的，submit 会提示要选 */
      }
    })()
    return () => { alive = false }
  }, [])

  /** 当前宿舍楼下的房间列表。 */
  const roomOptions = roomsByBuilding.get(building) ?? []

  /*
   * 提交前校验：**必须是字典里存在的房间**。
   *
   * 用户要求房间号只能从下拉里选，不能手输。下拉本身已经限定了，
   * 这里再守一道 —— 万一以后有人把 select 改成 input，也不会漏进去。
   */
  const submit = async (): Promise<void> => {
    const targetBuilding = building.trim()
    const targetRoom = room.trim()
    if (targetBuilding === '' || targetRoom === '') {
      setError(t('dorm.needBoth'))
      return
    }
    if (!roomOptions.includes(targetRoom)) {
      setError(t('dorm.roomNotInList'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.dormitory}/move`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids, building: targetBuilding, room: targetRoom }),
      })
      const payload = await response.json() as {
        ok?: boolean
        moved?: number
        message?: string
        detail?: unknown
      }
      if (!response.ok || payload.ok !== true) {
        setError(typeof payload.detail === 'string'
          ? payload.detail
          : `${t('dorm.moveFailed')}（HTTP ${response.status}）`)
        return
      }
      await onDone(payload.message ?? t('dorm.moved').replace('{n}', String(payload.moved ?? ids.length)))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('dorm.moveFailed'))
    } finally {
      setBusy(false)
    }
  }

  return <div className="dcu-exp-mask" onClick={event => {
    if (event.target === event.currentTarget && !busy) onClose()
  }}>
    <div className="dcu-dorm-move" role="dialog" aria-modal="true" data-dcu-dorm-movedialog="">
      <strong>{t('dorm.moveTitle')}</strong>
      <p className="dcu-dorm-movehint">{t('dorm.moveHint').replace('{n}', String(ids.length))}</p>

      <label className="dcu-dorm-field">
        <span>{t('dorm.building')}</span>
        {/*
          用**原生下拉**而不是 datalist。
          datalist 必须先打字才会冒出选项，老师根本不知道能点 ——
          原生 select 点一下就是完整列表，不会有认知负担。
        */}
        <select value={building} disabled={busy}
          data-dcu-dorm-movebuilding=""
          onChange={event => {
            /*
             * 换楼必须清掉已选房间 —— 否则会留下
             * 「5号公寓 / 4号公寓的331室」这种实际不存在的组合。
             */
            setBuilding(event.target.value)
            setRoom('')
          }}>
          {buildingList.length === 0 && <option value="">（没有可选宿舍楼）</option>}
          {buildingList.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>

      <label className="dcu-dorm-field">
        <span>{t('dorm.room')}</span>
        {/*
          房间号也是**下拉，只能从字典里选**（用户要求）。
          选项按上面选的宿舍楼过滤 —— 否则 911 个房间铺在一起没法找。
        */}
        <select value={room} disabled={busy || roomOptions.length === 0}
          data-dcu-dorm-moveroom=""
          onChange={event => { setRoom(event.target.value) }}>
          <option value="">
            {roomOptions.length === 0 ? t('dorm.noRoomForBuilding') : t('dorm.pickRoom')}
          </option>
          {roomOptions.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>

      {error !== '' && <p className="dcu-dorm-error" role="alert">{error}</p>}

      <div className="dcu-dorm-moveactions">
        <button type="button" className="dcu-ttv-reload" disabled={busy}
          data-dcu-dorm-movecancel="" onClick={onClose}>{t('dorm.cancel')}</button>
        <button type="button" className="dcu-ttv-apply" disabled={busy}
          data-dcu-dorm-moveok="" onClick={() => { void submit() }}>
          {busy ? t('dorm.moving') : t('dorm.moveOk')}
        </button>
      </div>
    </div>
  </div>
}

/* ------------------------------------------------------------------ */
/* 导出弹窗：填辅导员电话                                              */
/* ------------------------------------------------------------------ */

/**
 * 导出宿舍门牌前，让老师填辅导员电话。
 *
 * ## 为什么需要这个弹窗
 *
 * 门牌上要印「辅导员姓名（电话）」，但学生表里只有辅导员**姓名**、
 * 没有电话（`phone` 是学生本人的）。学校也没在别处存这个。
 *
 * 用户确认：**导出时弹窗填，不保存**，每次重填。
 *
 * ## 校验
 *
 * 电话**可以留空**（用户确认：允许空、只是提示）；
 * 填了就必须是 11 位手机号（用户确认）。
 * 空的会在输入框下面显示一行提示，不阻止生成。
 */
function ExportDialog({
  t, buildings, onClose, onExport,
}: {
  t: TranslateNS<typeof NS>
  /** 页面上已经加载好的宿舍树，直接拿来给老师勾选。 */
  buildings: BuildingGroup[]
  onClose: () => void
  onExport: (
    /** 完整的门牌数据（含班级和学生），Host 直接拿去填模板。 */
    rooms: DoorplateRoom[],
    phones: Record<string, string>,
  ) => Promise<boolean>
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set())
  /**
   * 展开状态：**默认全部展开**（用户反馈）。
   *
   * 原来默认折叠 —— 打开弹窗只看到「4号公寓」「5号公寓」两行，
   * 老师根本不知道能点开看房间号（用户：「你说完后，我才知道能点开」）。
   * 展开状态由 `buildings` 初始化为全部楼，之后用户手动折叠才算数。
   */
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [expandedInit, setExpandedInit] = useState(false)
  const [classes, setClasses] = useState<{ className: string; counselor: string }[]>([])
  const [phones, setPhones] = useState<Record<string, string>>({})
  const [loadingClasses, setLoadingClasses] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  /** 宿舍的唯一键：`楼/房间`。 */
  const keyOf = (building: string, room: string): string => `${building}/${room}`

  /** 全部宿舍（扁平），给「全选」用。 */
  /*
   * 扁平化所有房间。
   *
   * 保留整个 RoomGroup（不只是房间号）：导出门牌要用到
   * `classes[].students` 来拼门牌上的学生格和班级人数 ——
   * 只传「楼 + 房间」的话 Host 拿不到学生，生成时直接炸
   *（Cannot read properties of undefined (reading 'length')）。
   */
  const allRooms = useMemo(() => {
    const list: { building: string; room: RoomGroup }[] = []
    for (const building of buildings) {
      for (const room of building.rooms) {
        list.push({ building: building.building, room })
      }
    }
    return list
  }, [buildings])

  /*
   * 首次拿到宿舍树时**全部展开** —— 让老师一眼看到所有房间号。
   * 只做一次（`expandedInit`），之后用户手动折叠就按用户的来，
   * 否则每次勾选触发重渲染都会把它们重新展开。
   */
  useEffect(() => {
    if (expandedInit || buildings.length === 0) return
    setExpanded(new Set(buildings.map(item => item.building)))
    setExpandedInit(true)
  }, [buildings, expandedInit])

  /** 展开 / 收起某个楼（`⊞` 按钮和楼名都调它）。 */
  const toggleExpand = (building: string): void => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(building)) next.delete(building)
      else next.add(building)
      return next
    })
  }

  const toggleRoom = (building: string, room: string): void => {
    const key = keyOf(building, room)
    setPicked(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleBuilding = (building: string, rooms: string[]): void => {
    setPicked(prev => {
      const next = new Set(prev)
      const keys = rooms.map(room => keyOf(building, room))
      const allPicked = keys.every(key => next.has(key))
      for (const key of keys) {
        if (allPicked) next.delete(key)
        else next.add(key)
      }
      return next
    })
  }

  /*
   * 辅导员电话列表**跟着选中的宿舍变**（用户要求）。
   *
   * 勾了 4号公寓 329室，就只拉那间宿舍里出现的班；
   * 一间都没勾时列全部（让老师先看到有哪些班）。
   */
  useEffect(() => {
    let alive = true
    const pickedRooms = allRooms.filter(item => picked.has(keyOf(item.building, item.room.room)))

    void (async () => {
      setLoadingClasses(true)
      try {
        const responses = await Promise.all(
          pickedRooms.length === 0
            ? [fetch(`${CODEX_UI_API_ENDPOINTS.dormitory}/counselors`, { cache: 'no-store' })]
            : pickedRooms.map(item => fetch(
                `${CODEX_UI_API_ENDPOINTS.dormitory}/counselors`
                + `?building=${encodeURIComponent(item.building)}&room=${encodeURIComponent(item.room.room)}`,
                { cache: 'no-store' })),
        )
        if (!alive) return
        const merged = new Map<string, string>()
        for (const response of responses) {
          if (!response.ok) continue
          const payload = await response.json() as {
            classes?: { className: string; counselor: string }[]
          }
          for (const item of payload.classes ?? []) {
            if (!merged.has(item.className) || merged.get(item.className) === '') {
              merged.set(item.className, item.counselor)
            }
          }
        }
        if (!alive) return
        setClasses([...merged.entries()]
          .map(([className, counselor]) => ({ className, counselor }))
          .sort((a, b) => a.className.localeCompare(b.className, 'zh-CN')))
      } catch {
        if (alive) setClasses([])
      } finally {
        if (alive) setLoadingClasses(false)
      }
    })()
    return () => { alive = false }
  }, [picked, allRooms])

  /** 手机号格式问题（空不算问题 —— 允许留空）。 */
  const phoneIssue = (value: string): string => {
    const text = value.trim()
    if (text === '') return ''
    return /^1\d{10}$/.test(text) ? '' : t('dorm.phoneInvalid')
  }

  const hasIssue = Object.values(phones).some(value => phoneIssue(value) !== '')

  const submit = async (): Promise<void> => {
    if (picked.size === 0) {
      setError(t('dorm.pickRoomFirst'))
      return
    }
    if (hasIssue) {
      setError(t('dorm.phoneInvalid'))
      return
    }
    setBusy(true)
    setError('')
    /*
     * 拼成 Host 要的完整结构。
     *
     * Host 的 `buildDoorplates` 需要每间宿舍的：
     *   classes  —— 班级名 + 人数 + 辅导员 + 电话
     *   students —— 姓名 / 职务 / 电话（门牌上每个格子一个）
     *
     * 这些都是页面上已有的数据，直接在本地拼好传过去；
     * 原来只传 {building, room}，Host 拿 room.students 就是 undefined，
     * 生成时报 "Cannot read properties of undefined (reading 'length')"。
     */
    const counselorOf = new Map(classes.map(item => [item.className, item.counselor]))
    const rooms: DoorplateRoom[] = allRooms
      .filter(item => picked.has(keyOf(item.building, item.room.room)))
      .map(item => ({
        building: item.building,
        room: item.room.room,
        classes: item.room.classes.map(group => ({
          className: group.className,
          count: group.students.length,
          counselor: counselorOf.get(group.className) ?? '',
          counselorPhone: (phones[group.className] ?? '').trim(),
        })),
        students: item.room.classes.flatMap(group => group.students.map(student => ({
          name: student.name,
          /* 宿舍数据里没有班级职务这一列，留空（模板那行会空着） */
          duty: '',
          phone: student.phone,
        }))),
      }))
    const cleaned: Record<string, string> = {}
    for (const [key, value] of Object.entries(phones)) {
      const text = value.trim()
      if (text !== '') cleaned[key] = text
    }
    const ok = await onExport(rooms, cleaned)
    if (!ok) setBusy(false)
  }

  return <div className="dcu-exp-mask" onClick={event => {
    if (event.target === event.currentTarget && !busy) onClose()
  }}>
    <div className="dcu-dorm-move dcu-dorm-exportdlg" role="dialog" aria-modal="true"
      data-dcu-dorm-exportdialog="">
      <strong>{t('dorm.exportTitle')}</strong>
      <p className="dcu-dorm-movehint">{t('dorm.exportHint')}</p>

      {/* 宿舍选择 */}
      <div className="dcu-dorm-exportrooms" data-dcu-dorm-exportrooms="">
        <div className="dcu-dorm-exportrooms-head">
          <span>{t('dorm.exportPickRooms')}</span>
          <button type="button" className="dcu-expdlg-link" disabled={busy}
            data-dcu-dorm-exportall=""
            onClick={() => { setPicked(new Set(allRooms.map(r => keyOf(r.building, r.room.room)))) }}>
            {t('dorm.selectAllRooms')}
          </button>
          <button type="button" className="dcu-expdlg-link" disabled={busy}
            onClick={() => { setPicked(new Set()) }}>{t('dorm.clearPick')}</button>
          <span className="dcu-dorm-exportcount">
            {t('dorm.roomsPicked').replace('{n}', String(picked.size))}
          </span>
        </div>

        {buildings.length === 0 && <p className="dcu-dorm-movehint">{t('dorm.empty')}</p>}

        {buildings.map(building => {
          const open = expanded.has(building.building)
          const rooms = building.rooms.map(room => room.room)
          const pickedInBuilding = rooms.filter(room => picked.has(keyOf(building.building, room)))
          return <div key={building.building} className="dcu-dorm-exportbuilding">
            {/*
              楼这一行的布局（用户指定）：

                  [⊞] 4号公寓  ☐  已选 2 间

              · 前面是 `⊞` / `⊟`（方框加/减，标准树形展开图标）
              · 楼名后面跟复选框 —— 勾它 = 整楼全选
              · 「已选 N 间」紧跟在复选框后面
            */}
            <div className="dcu-dorm-exportrow">
              <button type="button" className="dcu-dorm-exportcaret"
                data-dcu-dorm-exportcaret={building.building}
                aria-label={open ? t('dorm.collapse') : t('dorm.expand')}
                onClick={() => { toggleExpand(building.building) }}>
                {open ? '⊟' : '⊞'}
              </button>
              {/* 楼名也能点开/收起（用户要求保留） */}
              <strong className="dcu-dorm-exportname"
                data-dcu-dorm-exporttoggle={building.building}
                onClick={() => { toggleExpand(building.building) }}>
                {building.building}
              </strong>
              <label className="dcu-cert-check">
                <input type="checkbox" disabled={busy}
                  data-dcu-dorm-exportbuilding={building.building}
                  checked={rooms.length > 0 && pickedInBuilding.length === rooms.length}
                  onChange={() => { toggleBuilding(building.building, rooms) }} />
              </label>
              <span className="dcu-dorm-exportcount">
                {pickedInBuilding.length > 0
                  ? t('dorm.roomsPicked').replace('{n}', String(pickedInBuilding.length))
                  : ''}
              </span>
            </div>
            {open && <div className="dcu-dorm-exportrooms-list">
              {building.rooms.map(room => <label key={room.room} className="dcu-cert-check"
                data-checked={picked.has(keyOf(building.building, room.room))}>
                <input type="checkbox" disabled={busy}
                  data-dcu-dorm-exportroom={keyOf(building.building, room.room)}
                  checked={picked.has(keyOf(building.building, room.room))}
                  onChange={() => { toggleRoom(building.building, room.room) }} />
                <span>{room.room}</span>
                <em className="dcu-dorm-exportpeople">
                  {t('dorm.people').replace('{n}', String(room.total))}
                </em>
              </label>)}
            </div>}
          </div>
        })}
      </div>

      {/* 辅导员电话（跟着选中的宿舍变） */}
      <div className="dcu-dorm-exportphones">
        <div className="dcu-dorm-exportrooms-head">
          <span>{t('dorm.exportCounselorPhones')}</span>
        </div>
        {loadingClasses && <p className="dcu-dorm-movehint">{t('dorm.loading')}</p>}
        {!loadingClasses && classes.length === 0 && <p className="dcu-dorm-movehint">
          {t('dorm.exportNoClass')}
        </p>}
        {!loadingClasses && classes.map(item => {
          const value = phones[item.className] ?? ''
          const issue = phoneIssue(value)
          return <label key={item.className} className="dcu-dorm-field">
            <span>
              {item.className}
              {item.counselor !== '' && <em className="dcu-dorm-counselor">
                {' '}{item.counselor}
              </em>}
            </span>
            <input value={value} disabled={busy}
              data-dcu-dorm-counselorphone={item.className}
              placeholder={t('dorm.counselorPhonePlaceholder')}
              onChange={event => {
                setPhones(prev => ({ ...prev, [item.className]: event.target.value }))
              }} />
            {issue !== '' && <em className="dcu-dorm-fielderr">{issue}</em>}
            {issue === '' && value.trim() === '' && <em className="dcu-dorm-fieldhint">
              {t('dorm.counselorPhoneOptional')}
            </em>}
          </label>
        })}
      </div>

      {error !== '' && <p className="dcu-dorm-error" role="alert">{error}</p>}

      <div className="dcu-dorm-moveactions">
        <button type="button" className="dcu-ttv-reload" disabled={busy}
          data-dcu-dorm-exportcancel="" onClick={onClose}>{t('dorm.cancel')}</button>
        <button type="button" className="dcu-ttv-apply" disabled={busy}
          data-dcu-dorm-exportok="" onClick={() => { void submit() }}>
          {busy ? t('dorm.exporting') : t('dorm.exportOk')}
        </button>
      </div>
    </div>
  </div>
}



const DORM_STYLE = `
/* 楼行：⊞/⊟ + 楼名 + 复选框 + 已选数 */
.dcu-dorm-exportcaret{width:auto;font-size:14px;line-height:1;padding:2px 4px;border-radius:4px;opacity:.75}
.dcu-dorm-exportcaret:hover{opacity:1;background:rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-dorm-exportcaret:hover{background:rgba(255,255,255,.1)}
.dcu-dorm-exportrow .dcu-cert-check{margin-left:2px}
.dcu-dorm-exportrow .dcu-dorm-exportcount{margin-left:6px}
/* 导出弹窗：楼名可点，视觉上要像能点的 */
.dcu-dorm-exportname{cursor:pointer;user-select:none}
.dcu-dorm-exportname:hover{color:#15a93c}
.dcu-dorm-exportcaret{font-size:13px}
/* 导出弹窗：宿舍选择 */
.dcu-dorm-exportdlg{width:min(560px,100%);max-height:88vh;overflow:auto}
.dcu-dorm-exportrooms{border:1px solid rgba(0,0,0,.1);border-radius:8px;padding:8px 10px;margin-bottom:14px;max-height:220px;overflow:auto}
body[data-ds-dark-theme] .dcu-dorm-exportrooms{border-color:rgba(255,255,255,.14)}
.dcu-dorm-exportrooms-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;margin-bottom:6px;font-weight:600}
.dcu-dorm-exportcount{margin-left:auto;font-size:11.5px;font-weight:400;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-dorm-exportcount{color:rgba(255,255,255,.5)}
.dcu-dorm-exportbuilding{padding:2px 0}
.dcu-dorm-exportrow{display:flex;align-items:center;gap:6px;font-size:12.5px}
.dcu-dorm-exportcaret{width:16px;padding:0;border:0;background:transparent;cursor:pointer;color:inherit;opacity:.6;font:inherit}
.dcu-dorm-exportrooms-list{display:flex;flex-wrap:wrap;gap:4px 14px;padding:4px 0 6px 22px}
.dcu-dorm-exportrooms-list .dcu-cert-check{font-size:12.5px;padding:2px 4px;border-radius:6px;cursor:pointer}
.dcu-dorm-exportrooms-list .dcu-cert-check[data-checked=true]{background:rgba(21,169,60,.1)}
.dcu-dorm-exportpeople{font-style:normal;font-size:11px;color:var(--dcu-ttv-slot,#8a948e);margin-left:4px}
.dcu-dorm-exportphones{border-top:1px dashed rgba(0,0,0,.1);padding-top:10px;margin-bottom:10px}
body[data-ds-dark-theme] .dcu-dorm-exportphones{border-top-color:rgba(255,255,255,.12)}
/* 导出弹窗：辅导员电话 */
.dcu-dorm-counselor{font-style:normal;color:var(--dcu-ttv-slot,#6d7a72);font-weight:400}
body[data-ds-dark-theme] .dcu-dorm-counselor{color:rgba(255,255,255,.5)}
.dcu-dorm-fieldhint{font-style:normal;font-size:11px;color:var(--dcu-ttv-slot,#8a948e)}
.dcu-dorm-fielderr{font-style:normal;font-size:11px;color:#c0362c}
/* 有问题的宿舍：混住 / 超员 —— 红色文字 + 图标（用户要求） */
.dcu-dorm-roomhead[data-flag=mixed]{background:rgba(192,54,44,.09);border-left:3px solid #c0362c}
.dcu-dorm-roomhead[data-flag=over]{background:rgba(230,150,0,.09);border-left:3px solid #d68910}
body[data-ds-dark-theme] .dcu-dorm-roomhead[data-flag=mixed]{background:rgba(192,54,44,.18)}
body[data-ds-dark-theme] .dcu-dorm-roomhead[data-flag=over]{background:rgba(230,150,0,.16)}
.dcu-dorm-roomname[data-flag=mixed],.dcu-dorm-roomname[data-flag=over]{color:#c0362c;font-weight:700}
body[data-ds-dark-theme] .dcu-dorm-roomname[data-flag=mixed],
body[data-ds-dark-theme] .dcu-dorm-roomname[data-flag=over]{color:#ff8a80}
.dcu-dorm-flag{font-size:11.5px;font-weight:600;padding:1px 7px;border-radius:9px;white-space:nowrap}
.dcu-dorm-flag-mixed{color:#c0362c;background:rgba(192,54,44,.13)}
.dcu-dorm-flag-over{color:#a8620a;background:rgba(230,150,0,.16)}
body[data-ds-dark-theme] .dcu-dorm-flag-mixed{color:#ff8a80;background:rgba(192,54,44,.22)}
body[data-ds-dark-theme] .dcu-dorm-flag-over{color:#ffc46b;background:rgba(230,150,0,.22)}
/* 容量编辑（管理员） */
.dcu-dorm-capacity{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--dcu-ttv-slot,#6d7a72)}
.dcu-dorm-capacity input{width:52px;font:inherit;font-size:11.5px;padding:2px 5px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit;text-align:center}
body[data-ds-dark-theme] .dcu-dorm-capacity input{border-color:rgba(255,255,255,.2)}
.dcu-dorm-page{padding:20px 24px;font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b);overflow:auto;height:100%;box-sizing:border-box}
body[data-ds-dark-theme] .dcu-dorm-page{color:#e6ebe8}
.dcu-dorm-head h2{margin:0 0 6px;font-size:16px;font-weight:600}
.dcu-dorm-head p{margin:0 0 14px;color:var(--dcu-ttv-slot,#5b6961);font-size:12.5px;line-height:19px;max-width:760px}
body[data-ds-dark-theme] .dcu-dorm-head p{color:rgba(255,255,255,.6)}
.dcu-dorm-gate{display:flex;flex-direction:column;align-items:center;gap:12px;margin:30px auto;padding:20px 24px;max-width:560px;border-radius:12px;border:1px dashed rgba(0,0,0,.16);text-align:center}
body[data-ds-dark-theme] .dcu-dorm-gate{border-color:rgba(255,255,255,.2)}
.dcu-dorm-gate p{margin:0;color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-dorm-gate p{color:rgba(255,255,255,.65)}
.dcu-dorm-filters{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.dcu-dorm-filters label{display:flex;flex-direction:column;gap:3px;font-size:12px}
.dcu-dorm-filters label span{color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-dorm-filters label span{color:rgba(255,255,255,.55)}
.dcu-dorm-filters select,.dcu-dorm-filters input{font:inherit;font-size:12.5px;padding:6px 9px;border-radius:7px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit;min-width:130px}
body[data-ds-dark-theme] .dcu-dorm-filters select,body[data-ds-dark-theme] .dcu-dorm-filters input{border-color:rgba(255,255,255,.2)}
.dcu-dorm-error{margin:8px 0;padding:8px 11px;border-radius:8px;background:rgba(192,54,44,.09);color:#c0362c;font-size:12.5px}
.dcu-dorm-notice{margin:8px 0;padding:8px 11px;border-radius:8px;background:rgba(21,169,60,.08);color:#128a34;font-size:12.5px}
.dcu-dorm-hint{margin:12px 0;font-size:12.5px;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-dorm-hint{color:rgba(255,255,255,.55)}
.dcu-dorm-summary{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:4px 0 12px;font-size:12.5px;color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-dorm-summary{color:rgba(255,255,255,.6)}
.dcu-dorm-picked{font-weight:600;color:#15a93c}
.dcu-dorm-movebtn{margin-left:4px}
.dcu-dorm-tree{display:flex;flex-direction:column;gap:8px}
.dcu-dorm-building{border:1px solid rgba(0,0,0,.09);border-radius:10px;overflow:hidden}
body[data-ds-dark-theme] .dcu-dorm-building{border-color:rgba(255,255,255,.12)}
.dcu-dorm-unassigned{border-color:rgba(230,150,0,.45);background:rgba(230,150,0,.04)}
.dcu-dorm-node{display:flex;align-items:center;gap:8px;width:100%;padding:9px 12px;border:0;background:rgba(0,0,0,.03);font:inherit;font-size:13px;cursor:pointer;text-align:left;color:inherit}
body[data-ds-dark-theme] .dcu-dorm-node{background:rgba(255,255,255,.05)}
.dcu-dorm-node:hover{background:rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-dorm-node:hover{background:rgba(255,255,255,.09)}
.dcu-dorm-roomhead{padding-left:26px;background:rgba(0,0,0,.015)}
body[data-ds-dark-theme] .dcu-dorm-roomhead{background:rgba(255,255,255,.025)}
.dcu-dorm-caret{width:12px;flex:none;opacity:.6}
.dcu-dorm-count{font-size:12px;color:var(--dcu-ttv-slot,#6d7a72);font-weight:400}
body[data-ds-dark-theme] .dcu-dorm-count{color:rgba(255,255,255,.5)}
.dcu-dorm-classes{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto}
.dcu-dorm-tag{font-size:11.5px;padding:1px 8px;border-radius:10px;background:rgba(21,169,60,.1);color:#128a34;font-weight:400}
body[data-ds-dark-theme] .dcu-dorm-tag{background:rgba(21,169,60,.16);color:#6fd48a}
.dcu-dorm-classgroup{padding:8px 12px 10px 40px}
.dcu-dorm-classname{font-size:12px;font-weight:600;color:var(--dcu-ttv-slot,#5b6961);margin:6px 0 4px}
body[data-ds-dark-theme] .dcu-dorm-classname{color:rgba(255,255,255,.6)}
.dcu-dorm-table{width:100%;border-collapse:collapse;font-size:12.5px}
.dcu-dorm-table th{text-align:left;font-weight:500;padding:4px 8px;color:var(--dcu-ttv-slot,#7a8580);border-bottom:1px solid rgba(0,0,0,.07);font-size:11.5px}
body[data-ds-dark-theme] .dcu-dorm-table th{color:rgba(255,255,255,.5);border-bottom-color:rgba(255,255,255,.1)}
.dcu-dorm-table td{padding:4px 8px;border-bottom:1px solid rgba(0,0,0,.04)}
body[data-ds-dark-theme] .dcu-dorm-table td{border-bottom-color:rgba(255,255,255,.06)}
.dcu-dorm-table tbody tr{cursor:pointer}
.dcu-dorm-table tbody tr:hover{background:rgba(0,0,0,.035)}
body[data-ds-dark-theme] .dcu-dorm-table tbody tr:hover{background:rgba(255,255,255,.06)}
.dcu-dorm-table tbody tr[data-picked=true]{background:rgba(21,169,60,.09)}
.dcu-dorm-mono{font-variant-numeric:tabular-nums;font-family:ui-monospace,monospace}
.dcu-dorm-move{width:min(440px,100%);padding:20px 22px;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 24px 64px rgba(16,24,20,.28);box-sizing:border-box}
body[data-ds-dark-theme] .dcu-dorm-move{background:#22271f;color:#e6ebe8}
.dcu-dorm-move strong{font-size:14px;display:block;margin-bottom:6px}
.dcu-dorm-movehint{margin:0 0 14px;font-size:12.5px;color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-dorm-movehint{color:rgba(255,255,255,.6)}
.dcu-dorm-field{display:flex;flex-direction:column;gap:4px;margin-bottom:12px;font-size:12px}
.dcu-dorm-field span{color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-dorm-field span{color:rgba(255,255,255,.55)}
.dcu-dorm-field select,.dcu-dorm-field input{font:inherit;font-size:13px;padding:7px 10px;border-radius:8px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit}
body[data-ds-dark-theme] .dcu-dorm-field input{border-color:rgba(255,255,255,.2)}
.dcu-dorm-suggest{display:flex;gap:6px;flex-wrap:wrap;margin:-6px 0 12px}
.dcu-dorm-suggest button{font:inherit;font-size:12px;padding:3px 10px;border-radius:12px;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit;cursor:pointer}
.dcu-dorm-suggest button:hover{background:rgba(21,169,60,.1);border-color:#15a93c}
body[data-ds-dark-theme] .dcu-dorm-suggest button{border-color:rgba(255,255,255,.2)}
.dcu-dorm-moveactions{display:flex;justify-content:flex-end;gap:10px;margin-top:6px}
`
