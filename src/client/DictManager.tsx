/**
 * 字典管理。
 *
 * ## 两类字典，两种界面
 *
 * 1. **层级字典**（校区 / 学院 / 专业 / 班级）—— 有从属关系：
 *
 *    ```
 *    学院 ─┬─ 专业 ─┬─ 班级
 *          │        └─ 班级
 *          └─ 专业 ─── 班级
 *    ```
 *
 *    添加专业必须选学院，添加班级必须选专业（需求）。
 *    校区**不参与层级** —— 学校只有一个校区，硬绑一层只是多一次点击。
 *
 * 2. **扁平字典**（民族 / 入学年级 / 宿舍楼 / 宿舍号）—— 就是一串名字。
 *
 * ## 为什么不用树形控件
 *
 * 专业可能有几十个、班级上百个，全部铺开的树又长又难找。
 * 这里用「左侧选种类 + 上方级联下拉 + 下方列表」：
 * 用户先选学院，右侧就只剩这个学院的专业，比在一棵大树里翻快得多。
 */
import { useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { Z } from './dialog-style.ts'

/** 层级节点的种类。 */
export type NodeKind =
  | 'campus' | 'college' | 'major' | 'class'
  | 'dormBuilding' | 'dormRoom'
  | 'majorSection' | 'majorCategory' | 'majorClass' | 'majorCode'

/** 一个层级节点（与 Host 端 Node 对应）。 */
export type DictNode = {
  id: string
  kind: NodeKind
  name: string
  parentId: string
  externalId: string
  sortOrder: number
  /** 数据来源：manual / jw / excel。 */
  source?: string
}

/** 左侧导航项：层级种类 or 扁平字典分类。 */
type NavItem =
  | { type: 'node'; key: NodeKind; label: string }
  | { type: 'flat'; key: string; label: string; hint?: string }

const NAV: NavItem[] = [
  { type: 'node', key: 'campus', label: '校区' },
  { type: 'node', key: 'college', label: '学院' },
  { type: 'node', key: 'major', label: '专业' },
  { type: 'node', key: 'class', label: '班级' },
  /* 宿舍楼 → 宿舍号 也是层级（7 栋 / 911 间），与学院树同构 */
  { type: 'node', key: 'dormBuilding', label: '宿舍楼' },
  { type: 'node', key: 'dormRoom', label: '宿舍号' },
  /*
   * 专业代码目录（《职业教育专业目录（2021年）》，1469 个专业）。
   * 四层：区块（中职/高职专科/职业本科）→ 大类 → 类 → 专业。
   * 拆成四个导航项而不是一棵树：1469 个一次铺开没法用。
   */
  { type: 'node', key: 'majorSection', label: '专业代码·区块' },
  { type: 'node', key: 'majorCategory', label: '专业代码·大类' },
  { type: 'node', key: 'majorClass', label: '专业代码·类' },
  { type: 'node', key: 'majorCode', label: '专业代码' },
  { type: 'flat', key: 'enrollYear', label: '入学年级', hint: '新年级在这里加，例如「2034级」' },
  { type: 'flat', key: 'nation', label: '民族', hint: '常用 7 个已排在最前，一般不用改' },
]

/** 层级种类的中文名。 */
const KIND_LABEL: Record<NodeKind, string> = {
  campus: '校区',
  college: '学院',
  major: '专业',
  class: '班级',
  dormBuilding: '宿舍楼',
  dormRoom: '宿舍号',
  majorSection: '区块',
  majorCategory: '大类',
  majorClass: '类',
  majorCode: '专业',
}

/** 每种层级需要在上面选什么上级（空表示不需要）。 */
const PARENT_OF: Record<NodeKind, NodeKind | undefined> = {
  campus: undefined,
  college: undefined,
  major: 'college',
  class: 'major',
  /* 宿舍号挂在宿舍楼下，与「专业挂学院」同构 */
  dormBuilding: undefined,
  dormRoom: 'dormBuilding',
  /* 专业代码四层：区块 → 大类 → 类 → 专业 */
  majorSection: undefined,
  majorCategory: 'majorSection',
  majorClass: 'majorCategory',
  majorCode: 'majorClass',
}

export function DictManager({ t, dicts, nodes, onAddFlat, onRemoveFlat, onAddNode, onRemoveNode, onCollect, collecting, onClose, busy }: {
  t: TranslateNS<typeof NS>
  dicts: Record<string, string[]>
  nodes: DictNode[]
  onAddFlat: (category: string, value: string) => void
  onRemoveFlat: (category: string, value: string) => void
  onAddNode: (kind: NodeKind, name: string, parentId: string) => void
  onRemoveNode: (id: string) => void
  /** 从教务采集（手动触发）。 */
  onCollect: () => void
  /** 正在采集（要跑四次远程请求，约 7 秒）。 */
  collecting: boolean
  onClose: () => void
  busy: boolean
}) {
  const [active, setActive] = useState<NavItem>(NAV[0]!)
  const [draft, setDraft] = useState('')
  /**
   * 逐级选中的上级 id。
   *
   * 专业：`[学院id]`
   * 班级：`[学院id, 专业id]` —— 先选学院缩小范围，再选专业。
   * 用数组而不是单个 id，是因为班级的上级链有两级。
   */
  const [parentIdOf, setParentIdOf] = useState<string[]>([])

  const isNode = active.type === 'node'
  const parentKind = isNode ? PARENT_OF[active.key] : undefined

  /** 改某一级上级时，把它后面几级清掉（避免出现「学院换了但专业还留着旧的」）。 */
  const setParentAt = (index: number, value: string): void => {
    setParentIdOf(previous => {
      const next = previous.slice(0, index)
      next[index] = value
      return next
    })
    setDraft('')
  }

  /**
   * 从当前种类往上推，需要依次选哪些上级。
   *
   * 专业：`[学院]`
   * 班级：`[学院, 专业]` —— 需求：先选学院再选专业，班级才准确定位。
   *       数据模型没变（班级仍只挂专业），学院那一级纯粹是**筛选器**：
   *       学院 → 缩小专业列表 → 选专业 → 定班级。
   *       专业一多的时候，直接从几十个专业里找会很痛苦。
   */
  const parentChain = useMemo((): NodeKind[] => {
    if (!isNode) return []
    const chain: NodeKind[] = []
    let cursor = PARENT_OF[active.key]
    while (cursor !== undefined) {
      chain.unshift(cursor)
      cursor = PARENT_OF[cursor]
    }
    return chain
  }, [active, isNode])

  /**
   * 每一级上级的候选。第 0 级从全部里取，后面几级按上一级的选择过滤。
   */
  const parentLevels = useMemo(() => {
    const levels: { kind: NodeKind; options: DictNode[] }[] = []
    for (let i = 0; i < parentChain.length; i += 1) {
      const kind = parentChain[i]!
      const previous = i === 0 ? undefined : parentIdOf[i - 1]
      const options = nodes.filter(node => node.kind === kind
        && (previous === undefined || previous === '' || node.parentId === previous))
      levels.push({ kind, options })
    }
    return levels
  }, [parentChain, nodes, parentIdOf])

  /** 最终选定的上级（链条最后一级）id —— 这才是真正要挂的 parentId。 */
  const finalParentId = parentChain.length === 0 ? '' : (parentIdOf[parentChain.length - 1] ?? '')

  /** 当前要列出的节点。 */
  const currentNodes = useMemo(() => {
    if (!isNode) return []
    const ofKind = nodes.filter(node => node.kind === active.key)
    // 有上级要求的，只在连上级都选完之后才列
    if (parentChain.length === 0) return ofKind
    if (finalParentId === '') return []
    return ofKind.filter(node => node.parentId === finalParentId)
  }, [nodes, active, isNode, parentChain, finalParentId])

  const flatValues = isNode ? [] : (dicts[active.key] ?? [])

  /** 最终上级的名字（用于列表标题和输入框提示）。 */
  const parentName = useMemo(() => {
    if (finalParentId === '') return ''
    return nodes.find(node => node.id === finalParentId)?.name ?? ''
  }, [nodes, finalParentId])

  const canSubmit = draft.trim() !== '' && !busy
    && (parentChain.length === 0 || finalParentId !== '')

  const submit = (): void => {
    if (!canSubmit) return
    if (isNode) onAddNode(active.key, draft.trim(), finalParentId)
    else onAddFlat(active.key, draft.trim())
    setDraft('')
  }

  return <div className="dcu-dict-mask" role="dialog" aria-modal="true"
    aria-label="字典管理" data-dcu-dict-manager="" onClick={onClose}>
    <style>{DICT_STYLE}</style>
    <div className="dcu-dict-panel" onClick={event => event.stopPropagation()}>
      <div className="dcu-dict-head">
        <strong>字典管理</strong>
        {/*
          从教务采集（需求：手动触发）。
          要跑四次远程请求（两个学年 × 两学期），约 7 秒 ——
          采集中禁用按钮并显示进度文案，避免重复点。
        */}
        <button type="button" className="dcu-ttv-reload dcu-dict-collect"
          data-dcu-dict-collect="" disabled={collecting || busy}
          title="从教务系统的班级课表采集校区/学院/专业/班级（2025-2026、2026-2027 学年）"
          onClick={onCollect}>
          {collecting ? '采集中…（约 7 秒）' : '从教务采集'}
        </button>
        <button type="button" className="dcu-exp-close" aria-label={t('timetable.export.close')}
          onClick={onClose}>×</button>
      </div>

      <div className="dcu-dict-body">
        {/* 左侧：种类 */}
        <div className="dcu-dict-cats">
          {NAV.map(item => {
            const count = item.type === 'node'
              ? nodes.filter(node => node.kind === item.key).length
              : (dicts[item.key] ?? []).length
            return <button type="button" key={item.key}
              data-dcu-dict-cat={item.key}
              data-node={item.type === 'node'}
              data-active={item.key === active.key}
              onClick={() => { setActive(item); setDraft(''); setParentIdOf([]) }}>
              {item.label}
              <span className="dcu-dict-count">{count}</span>
            </button>
          })}
        </div>

        {/* 右侧：内容 */}
        <div className="dcu-dict-values">
          {active.type === 'flat' && active.hint !== undefined && <p className="dcu-dict-hint">{active.hint}</p>}

          {/*
            层级模式：逐级选上级。
            专业 → 只选学院；班级 → 先学院、再专业（需求）。
            每一级都按上一级的选择过滤，所以选完学院，专业下拉里就只剩
            这个学院的专业。
          */}
          {parentChain.length > 0 && <div className="dcu-dict-parent">
            {parentLevels.map((level, index) => <div key={level.kind} className="dcu-dict-field">
              <label>所属{KIND_LABEL[level.kind]}<span className="dcu-dict-req">*</span></label>
              <select value={parentIdOf[index] ?? ''} data-dcu-dict-parent={level.kind}
                disabled={index > 0 && (parentIdOf[index - 1] ?? '') === ''}
                onChange={event => setParentAt(index, event.target.value)}>
                <option value="">请选择{KIND_LABEL[level.kind]}</option>
                {level.options.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
              </select>
              {level.options.length === 0 && <p className="dcu-dict-hint">
                {index === 0
                  ? `还没有${KIND_LABEL[level.kind]}。请先到左侧「${KIND_LABEL[level.kind]}」里添加。`
                  : `所选的${KIND_LABEL[parentLevels[index - 1]!.kind]}下还没有${KIND_LABEL[level.kind]}。`}
              </p>}
            </div>)}
          </div>}

          {/* 新增输入 */}
          <div className="dcu-dict-add">
            <input value={draft} data-dcu-dict-input=""
              placeholder={parentKind === undefined
                ? `新增${active.label}…`
                : `在「${parentName}」下新增${active.label}…`}
              disabled={parentChain.length > 0 && finalParentId === ''}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') submit() }} />
            <button type="button" className="dcu-ttv-apply" disabled={!canSubmit}
              data-dcu-dict-add="" onClick={submit}>添加</button>
          </div>

          {/* 列表 */}
          {isNode
            ? (parentChain.length > 0 && finalParentId === ''
              ? <p className="dcu-dict-empty">
                请先选择{parentChain.map(kind => KIND_LABEL[kind]).join('和')}。
              </p>
              : currentNodes.length === 0
                ? <p className="dcu-dict-empty">
                  {parentChain.length === 0
                    ? `还没有${active.label}。`
                    : `「${parentName}」下还没有${active.label}。`}
                </p>
                : <ul className="dcu-dict-list">
                  {currentNodes.map(node => <li key={node.id} data-dcu-dict-node={node.id}>
                    <span>{node.name}</span>
                    {/*
                      来源标记。**不能只看 externalId 是否为空** ——
                      宿舍楼/宿舍号也有 externalId（来自 Excel），
                      但它们不是教务来的，标「教务」就是错的。
                    */}
                    {node.source === 'jw' && <span className="dcu-dict-ext" title="从教务系统采集">教务</span>}
                    {node.source === 'excel' && <span className="dcu-dict-ext" title="从《学校宿舍信息》导入">Excel</span>}
                    <button type="button" className="dcu-dict-del" title="删除" disabled={busy}
                      onClick={() => onRemoveNode(node.id)}>×</button>
                  </li>)}
                </ul>)
            : (flatValues.length === 0
              ? <p className="dcu-dict-empty">还没有任何取值。</p>
              : <ul className="dcu-dict-list">
                {flatValues.map(value => <li key={value} data-dcu-dict-item={value}>
                  <span>{value}</span>
                  <button type="button" className="dcu-dict-del" title="删除" disabled={busy}
                    onClick={() => onRemoveFlat(active.key, value)}>×</button>
                </li>)}
              </ul>)}
        </div>
      </div>
    </div>
  </div>
}

const DICT_STYLE = `
.dcu-dict-mask{position:fixed;inset:0;z-index:${Z.dialogNested};display:grid;place-items:center;padding:24px;background:rgba(12,20,16,.42);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
.dcu-dict-panel{display:flex;flex-direction:column;width:min(760px,100%);height:min(560px,86vh);border-radius:14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 24px 64px rgba(16,24,20,.28);overflow:hidden}
body[data-ds-dark-theme] .dcu-dict-panel{background:#1e2222}
.dcu-dict-head{display:flex;align-items:center;padding:12px 16px;border-bottom:1px solid rgba(0,0,0,.08);flex:none}
.dcu-dict-head strong{flex:1;font-size:13.5px}
body[data-ds-dark-theme] .dcu-dict-head{border-bottom-color:rgba(255,255,255,.1)}
.dcu-dict-body{display:flex;min-height:0;flex:1}
.dcu-dict-cats{display:flex;flex-direction:column;gap:2px;width:150px;flex:none;padding:8px;border-right:1px solid rgba(0,0,0,.08);overflow:auto}
body[data-ds-dark-theme] .dcu-dict-cats{border-right-color:rgba(255,255,255,.1)}
.dcu-dict-cats button{appearance:none;display:flex;align-items:center;gap:6px;font:inherit;font-size:12.5px;padding:7px 10px;border:0;border-radius:7px;background:transparent;color:inherit;cursor:pointer;text-align:left}
.dcu-dict-cats button:hover{background:rgba(0,0,0,.04)}
.dcu-dict-cats button[data-active=true]{background:rgba(21,169,60,.12);color:#127a2e;font-weight:600}
.dcu-dict-cats button[data-node=true]:not([data-active=true]){color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-dict-cats button:hover{background:rgba(255,255,255,.06)}
body[data-ds-dark-theme] .dcu-dict-cats button[data-active=true]{color:#7fd79a}
.dcu-dict-count{margin-left:auto;font-size:11px;opacity:.6;font-variant-numeric:tabular-nums}
.dcu-dict-values{display:flex;flex-direction:column;gap:8px;flex:1;min-width:0;padding:12px;overflow:auto}
.dcu-dict-hint{margin:0;font-size:11.5px;color:var(--dcu-ttv-slot,#78857e);line-height:1.6}
.dcu-dict-req{color:#d9534f;margin-left:2px}
/* 上级选择：级联的第一环 */
.dcu-dict-parent{display:flex;flex-direction:column;gap:8px}
.dcu-dict-field{display:flex;flex-direction:column;gap:4px}
.dcu-dict-field label{font-size:11.5px;color:var(--dcu-ttv-slot,#5b6961)}
.dcu-dict-field select{font:inherit;font-size:12.5px;padding:5px 9px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-dict-field select:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-dict-field select{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-dict-field select:disabled{opacity:.55;cursor:not-allowed}
.dcu-dict-add{display:flex;gap:6px}
.dcu-dict-add input{flex:1;font:inherit;font-size:12.5px;padding:5px 9px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-dict-add input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
.dcu-dict-add input:disabled{opacity:.55;cursor:not-allowed}
body[data-ds-dark-theme] .dcu-dict-add input{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-dict-list{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}
.dcu-dict-list li{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:6px;font-size:12.5px}
.dcu-dict-list li:hover{background:rgba(0,0,0,.04)}
body[data-ds-dark-theme] .dcu-dict-list li:hover{background:rgba(255,255,255,.06)}
.dcu-dict-list li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-dict-ext{flex:none;font-size:10px;padding:1px 6px;border-radius:999px;background:rgba(21,169,60,.12);color:#127a2e}
.dcu-dict-del{appearance:none;flex:none;width:20px;height:20px;border:0;border-radius:5px;background:transparent;color:var(--dcu-ttv-slot,#9aa0a1);font-size:14px;line-height:1;cursor:pointer}
.dcu-dict-del:hover{background:rgba(217,83,79,.15);color:#c0392b}
.dcu-dict-empty{margin:0;font-size:12px;color:var(--dcu-ttv-slot,#78857e);line-height:1.7}
`
