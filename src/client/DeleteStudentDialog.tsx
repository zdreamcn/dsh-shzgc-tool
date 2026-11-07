/**
 * 删除学生确认框（需求：点删除要弹确认）。
 *
 * ## 为什么不用 `window.confirm`
 *
 * 宿主是 Electron，「原生 confirm」在某些情况下会被拦或样式很丑，
 * 而且**没法把学生姓名排成好看的样子**。
 * 自己写还能把「不可恢复」这句用红字强调。
 *
 * ## 文案（和用户确认过）
 *
 * ```
 * 确定要删除「张三（2025001）」吗？
 * 删除后不可恢复，照片文件也会一并删除。
 * ```
 *
 * 「删除」按钮用红色 —— 和页面里普通的绿色主按钮区分开，避免误点。
 */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { Z } from './dialog-style.ts'

type Props = {
  t: TranslateNS<typeof NS>
  /** 要删的学生姓名。 */
  name: string
  /** 要删的学生学号。 */
  studentNo: string
  /** 正在执行删除。 */
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function DeleteStudentDialog({ name, studentNo, busy, onCancel, onConfirm }: Props) {
  return <div className="dcu-del-mask" data-dcu-delete-dialog=""
    onClick={event => { if (event.target === event.currentTarget && !busy) onCancel() }}>
    <div className="dcu-del" role="alertdialog" aria-modal="true"
      aria-labelledby="dcu-del-title"
      onClick={event => event.stopPropagation()}>
      <h3 className="dcu-del-title" id="dcu-del-title">确认删除</h3>

      <p className="dcu-del-body">
        确定要删除「<strong>{name}</strong>（{studentNo}）」吗？
      </p>
      {/* 这句用红色强调 —— 删了就没了，不能让人事后才发现 */}
      <p className="dcu-del-warn">
        删除后<strong>不可恢复</strong>，照片文件也会一并删除。
      </p>

      <div className="dcu-del-actions">
        <button type="button" className="dcu-del-cancel" disabled={busy}
          data-dcu-delete-cancel="" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="dcu-del-confirm" disabled={busy}
          data-dcu-delete-confirm="" onClick={onConfirm}>
          {busy ? '删除中…' : '删除'}
        </button>
      </div>
    </div>
  </div>
}

export const DELETE_DIALOG_STYLE = `
.dcu-del-mask{position:fixed;inset:0;z-index:${Z.dialogNested};display:grid;place-items:center;padding:24px;background:rgba(15,23,20,.42);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
.dcu-del{width:min(420px,100%);box-sizing:border-box;padding:20px 22px;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);border:1px solid rgba(0,0,0,.08);box-shadow:0 20px 48px rgba(20,30,26,.24);font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b)}
body[data-ds-dark-theme] .dcu-del{background:#242827;border-color:rgba(255,255,255,.14);color:#e6ebe8}
.dcu-del-title{margin:0 0 12px;font-size:15px;font-weight:600}
.dcu-del-body{margin:0 0 6px;font-size:13.5px;line-height:22px}
.dcu-del-warn{margin:0;font-size:12.5px;line-height:20px;color:#c0362c}
body[data-ds-dark-theme] .dcu-del-warn{color:#ff8a8f}
.dcu-del-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:20px}
.dcu-del-cancel,.dcu-del-confirm{appearance:none;font:inherit;font-size:13px;padding:7px 18px;border-radius:8px;cursor:pointer;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit}
.dcu-del-cancel:hover:not(:disabled){background:rgba(0,0,0,.05)}
/* 删除用红色：和页面里的绿色主按钮区分，避免误点 */
.dcu-del-confirm{border-color:transparent;background:#c0362c;color:#fff;font-weight:600}
.dcu-del-confirm:hover:not(:disabled){background:#a52b23}
.dcu-del-cancel:disabled,.dcu-del-confirm:disabled{opacity:.6;cursor:default}
body[data-ds-dark-theme] .dcu-del-cancel{border-color:rgba(255,255,255,.18)}
body[data-ds-dark-theme] .dcu-del-cancel:hover{background:rgba(255,255,255,.08)}
`
