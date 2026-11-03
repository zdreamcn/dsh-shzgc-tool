/**
 * 从教务采集的**预览确认框**（需求）。
 *
 * ## 为什么要有这一步
 *
 * 需求原话：「采集到数据后，让用户浏览采集到的数据，点击确认后再清空，
 * 别数据没采集到，原来的数据也丢了」。
 *
 * 所以流程是：拉数据 → **这个框** → 用户点确认 → 才清空重写。
 * 用户点取消，库里的旧字典一点不动。
 *
 * ## 框里要让用户看到什么
 *
 * 1. **采到了多少**（校区/学院/专业/班级）
 * 2. **会替换掉多少**（现有量）—— 让他知道影响范围
 * 3. **哪些班级会保留**（有学生在用的）—— 这是最重要的保护
 * 4. **哪些会被清掉**（没学生用的）
 * 5. 采集失败的部分（如果有）
 *
 * 用户最关心的是「会不会丢东西」，所以「保留」和「清掉」必须分开列。
 */
import { useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { Z } from './dialog-style.ts'
import type { CollectPreview, MovedClass } from './student-source.ts'

export function CollectPreviewDialog({
  t, preview, busy, onConfirm, onCancel, onSyncStudents,
}: {
  t: TranslateNS<typeof NS>
  preview: CollectPreview
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
  /** 用户点「同步这些学生的学院和专业」时调用（需求 C）。 */
  onSyncStudents: (moved: MovedClass[]) => void
}) {
  /** 展开/收起「会被清掉的班级」长列表（可能几十个）。 */
  const [showDropped, setShowDropped] = useState(false)

  const { incoming, current, kept, dropped, moved, failures, terms } = preview
  const totalIncoming = incoming.classes

  return <div className="dcu-exp-mask" role="dialog" aria-modal="true"
    data-layer="alert" data-dcu-collect-preview="" onClick={onCancel}>
    <style>{COLLECT_STYLE}</style>
    <div className="dcu-exp-panel dcu-cpv-panel" onClick={event => event.stopPropagation()}>
      <div className="dcu-exp-head">
        <strong>采集预览</strong>
        <button type="button" className="dcu-exp-close" aria-label={t('timetable.export.close')}
          onClick={onCancel}>×</button>
      </div>

      <div className="dcu-cpv-body">
        {/* 采到了什么 */}
        <section className="dcu-cpv-section">
          <h4>从教务采集到</h4>
          <div className="dcu-cpv-grid">
            <Stat label="校区" value={incoming.campuses} />
            <Stat label="学院" value={incoming.colleges} />
            <Stat label="专业" value={incoming.majors} />
            <Stat label="班级" value={incoming.classes} highlight />
          </div>
          {terms.length > 0 && <p className="dcu-cpv-note">
            采集范围：{terms.map(item => `${item.label}（${item.classes} 个班）`).join('、')}
          </p>}
          {/*
            时间来源要显示出来：范围是按「当前日期」算的，
            用户得知道这个日期是联网取的还是降级到了本机时间。
            降级时要让人能判断范围对不对。
          */}
          <p className="dcu-cpv-note" data-dcu-cpv-clock={preview.clock.source}>
            {preview.clock.source === 'network'
              ? '学年范围按国家授时中心（中国科学院）的网络时间计算。'
              : '⚠ 未能连接国家授时中心，已改用本机时间判断学年范围。如果范围不对，请检查系统时间。'}
            （当前：{formatBeijing(preview.clock.iso)}）
          </p>
        </section>

        {/* 会替换掉什么 */}
        <section className="dcu-cpv-section">
          <h4>将替换现有</h4>
          <div className="dcu-cpv-grid">
            <Stat label="校区" value={current.campuses} muted />
            <Stat label="学院" value={current.colleges} muted />
            <Stat label="专业" value={current.majors} muted />
            <Stat label="班级" value={current.classes} muted />
          </div>
          <p className="dcu-cpv-note">
            只替换校区、学院、专业、班级。专业代码、入学年级、民族、宿舍楼、宿舍号
            <strong>不受影响</strong>。
          </p>
        </section>

        {/* 会保留的（有学生在用）*/}
        {kept.length > 0 && <section className="dcu-cpv-section dcu-cpv-keep">
          <h4>以下 {kept.length} 个班级在采集结果中没有，但有学生在用，将<strong>保留</strong></h4>
          <ul className="dcu-cpv-list">
            {kept.map(item => <li key={`${item.collegeName}/${item.majorName}/${item.name}`}>
              <span className="dcu-cpv-name">{item.name}</span>
              <span className="dcu-cpv-meta">{item.collegeName} / {item.majorName}</span>
              <span className="dcu-cpv-count">{item.studentCount} 个学生</span>
            </li>)}
          </ul>
        </section>}

        {/* 会被清掉的（没学生用）*/}
        {dropped.length > 0 && <section className="dcu-cpv-section">
          <h4>
            以下 {dropped.length} 个班级在采集结果中没有、也没有学生使用，将被
            <strong className="dcu-cpv-danger">清除</strong>
            <button type="button" className="dcu-cpv-toggle"
              onClick={() => setShowDropped(prev => !prev)}>
              {showDropped ? '收起' : '展开查看'}
            </button>
          </h4>
          {showDropped && <ul className="dcu-cpv-list dcu-cpv-dropped">
            {dropped.map(name => <li key={name}><span className="dcu-cpv-name">{name}</span></li>)}
          </ul>}
        </section>}

        {/*
          归属变化（需求 C：只提示，用户自己决定要不要同步学生）。

          字典会自动换成新归属（采集以教务为准），但学生记录里的
          college/major 是旧字符串 —— 这里把差异摆出来，
          用户点「同步」才改学生。
        */}
        {moved.length > 0 && <section className="dcu-cpv-section dcu-cpv-moved">
          <h4>
            以下 {moved.length} 个班级的归属变了（字典会按教务更新，但
            <strong>学生记录不会自动改</strong>）
          </h4>
          <ul className="dcu-cpv-list">
            {moved.map(item => <li key={item.name}>
              <span className="dcu-cpv-name">{item.name}</span>
              <span className="dcu-cpv-meta">
                {item.from.collegeName} / {item.from.majorName} → {item.to.collegeName} / {item.to.majorName}
              </span>
              <span className="dcu-cpv-count">{item.studentCount} 个学生</span>
            </li>)}
          </ul>
          <div className="dcu-cpv-sync">
            <button type="button" className="dcu-ttv-reload" data-dcu-cpv-sync=""
              disabled={busy || moved.every(item => item.studentCount === 0)}
              onClick={() => onSyncStudents(moved.filter(item => item.studentCount > 0))}>
              同步这些学生的学院和专业
            </button>
            <span className="dcu-cpv-hint">
              不改也能继续保存，只是学生资料里的学院/专业会和字典不一致。
            </span>
          </div>
        </section>}

        {/* 采集失败的部分 */}
        {failures.length > 0 && <section className="dcu-cpv-section dcu-cpv-warn">
          <h4>以下学期采集失败（不影响其它学期）</h4>
          <ul className="dcu-cpv-list">
            {failures.map(item => <li key={item}><span className="dcu-cpv-name">{item}</span></li>)}
          </ul>
        </section>}

        {/* 最终确认提示 */}
        <p className="dcu-cpv-final">
          确认后将<strong>先备份现有字典</strong>，再替换为上面的 {totalIncoming} 个班级。
          学生数据<strong>不受影响</strong>。
        </p>
      </div>

      <div className="dcu-cpv-actions">
        <button type="button" className="dcu-ttv-reload" onClick={onCancel} disabled={busy}>
          取消（不改动）
        </button>
        <button type="button" className="dcu-ttv-apply" data-dcu-collect-confirm=""
          onClick={onConfirm} disabled={busy}>
          {busy ? '写入中…' : '确认替换'}
        </button>
      </div>
    </div>
  </div>
}

/**
 * 把 `clock.iso` 显示成北京时间的可读串。
 *
 * 注意 `iso` 存的是「按北京时间构造的时刻」（Host 侧 +8h 后的结果），
 * 所以要用 `timeZone: 'UTC'` 格式化 —— 用 Asia/Shanghai 会再加 8 小时。
 */
function formatBeijing(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      timeZone: 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function Stat({ label, value, muted, highlight }: {
  label: string
  value: number
  muted?: boolean
  highlight?: boolean
}) {
  return <div className="dcu-cpv-stat" data-muted={muted === true} data-highlight={highlight === true}>
    <span className="dcu-cpv-stat-value">{value}</span>
    <span className="dcu-cpv-stat-label">{label}</span>
  </div>
}

const COLLECT_STYLE = `
.dcu-cpv-panel{width:min(720px,100%);max-height:88vh}
.dcu-cpv-body{flex:1;min-height:0;overflow-y:auto;padding:4px 20px 8px;display:flex;flex-direction:column;gap:18px}
.dcu-cpv-section{display:flex;flex-direction:column;gap:8px}
.dcu-cpv-section h4{
  margin:0;font-size:13px;font-weight:600;line-height:1.5;
  color:var(--dcu-ttv-slot,#3d4a44);display:flex;align-items:center;gap:8px;flex-wrap:wrap;
}
body[data-ds-dark-theme] .dcu-cpv-section h4{color:#c9d6d0}
.dcu-cpv-section h4 strong{color:#127a2e;font-weight:700}
body[data-ds-dark-theme] .dcu-cpv-section h4 strong{color:#7fd79a}
.dcu-cpv-danger{color:#d13438 !important}
body[data-ds-dark-theme] .dcu-cpv-danger{color:#ff8a8f !important}

.dcu-cpv-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.dcu-cpv-stat{
  display:flex;flex-direction:column;align-items:center;gap:2px;
  padding:12px 8px;border-radius:10px;border:1px solid rgba(0,0,0,.08);
  background:rgba(21,169,60,.04);
}
.dcu-cpv-stat[data-muted=true]{background:rgba(0,0,0,.025);border-color:rgba(0,0,0,.06)}
.dcu-cpv-stat[data-highlight=true]{border-color:rgba(21,169,60,.4);background:rgba(21,169,60,.1)}
body[data-ds-dark-theme] .dcu-cpv-stat{background:rgba(127,215,154,.08);border-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-cpv-stat[data-muted=true]{background:rgba(255,255,255,.04)}
.dcu-cpv-stat-value{font-size:22px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums}
.dcu-cpv-stat[data-muted=true] .dcu-cpv-stat-value{color:var(--dcu-ttv-slot,#8b9490)}
.dcu-cpv-stat-label{font-size:11.5px;color:var(--dcu-ttv-slot,#6d7a72)}

.dcu-cpv-note{margin:0;font-size:12px;line-height:1.6;color:var(--dcu-ttv-slot,#6d7a72)}
.dcu-cpv-note strong{color:inherit;font-weight:600}

.dcu-cpv-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px;max-height:220px;overflow-y:auto}
.dcu-cpv-list li{
  display:flex;align-items:center;gap:10px;padding:6px 10px;border-radius:7px;
  font-size:12.5px;background:rgba(0,0,0,.02);
}
body[data-ds-dark-theme] .dcu-cpv-list li{background:rgba(255,255,255,.04)}
.dcu-cpv-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-cpv-meta{flex:none;font-size:11.5px;color:var(--dcu-ttv-slot,#7d8c84);max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-cpv-count{flex:none;font-size:11px;padding:1px 8px;border-radius:999px;background:rgba(21,169,60,.12);color:#127a2e}
body[data-ds-dark-theme] .dcu-cpv-count{background:rgba(127,215,154,.15);color:#7fd79a}
.dcu-cpv-keep .dcu-cpv-list li{background:rgba(21,169,60,.06)}
.dcu-cpv-dropped li{color:var(--dcu-ttv-slot,#7d8c84)}
.dcu-cpv-toggle{
  appearance:none;font:inherit;font-size:11.5px;padding:2px 8px;border-radius:6px;
  border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit;cursor:pointer;
}
.dcu-cpv-toggle:hover{border-color:#15a93c;color:#127a2e}
.dcu-cpv-moved .dcu-cpv-list li{background:rgba(245,158,11,.08)}
.dcu-cpv-sync{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:4px}
.dcu-cpv-hint{font-size:11.5px;color:var(--dcu-ttv-slot,#7d8c84)}
.dcu-cpv-warn h4{color:#b45309}
body[data-ds-dark-theme] .dcu-cpv-warn h4{color:#fbbf24}

.dcu-cpv-final{
  margin:0;padding:12px 14px;border-radius:10px;font-size:12.5px;line-height:1.7;
  background:rgba(21,169,60,.07);border:1px solid rgba(21,169,60,.2);
  color:var(--dcu-ttv-slot,#3d4a44);
}
body[data-ds-dark-theme] .dcu-cpv-final{background:rgba(127,215,154,.1);border-color:rgba(127,215,154,.25);color:#c9d6d0}
.dcu-cpv-final strong{color:#127a2e}
body[data-ds-dark-theme] .dcu-cpv-final strong{color:#7fd79a}

.dcu-cpv-actions{
  display:flex;justify-content:flex-end;gap:10px;flex:none;
  padding:14px 20px;border-top:1px solid rgba(0,0,0,.08);
}
body[data-ds-dark-theme] .dcu-cpv-actions{border-top-color:rgba(255,255,255,.1)}
@media (max-width:560px){
  .dcu-cpv-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
`
