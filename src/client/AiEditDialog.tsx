/**
 * 科研绘图：AI 修改弹窗。
 *
 * ## 交互
 *
 *     ┌──────────────────────────────────────────┐
 *     │ 🤖 AI 修改图形                     [×]  │
 *     ├──────────────────────────────────────────┤
 *     │ 当前选中：<rect> x=50 y=40 fill=#f5f5f5   │
 *     │                                          │
 *     │ ┌──────────────────────────────────────┐ │
 *     │ │ 把这个框改成蓝色，圆角大一点          │ │
 *     │ └──────────────────────────────────────┘ │
 *     │                                          │
 *     │ 快捷指令：                                │
 *     │ [整体换配色][字号加大][加粗线条][简化]   │
 *     │                                          │
 *     │                     [取消] [生成修改]    │
 *     ├──────────────────────────────────────────┤
 *     │ 正在生成… ████████░░░░  [取消]           │
 *     └──────────────────────────────────────────┘
 *
 * ## 为什么显示「已收到的字符数」而不显示百分比
 *
 * 模型不会告诉我们「总共要生成多少」，所以没法算百分比。
 * 显示已收到的字符数（比如「已生成 1234 字符」）比一个乱跳的
 * 进度条诚实 —— 用户能看出它在动，也能看出快慢。
 *
 * ## 流式怎么读
 *
 * 用 `fetch` + `ReadableStream` 手动解析 SSE：
 *
 *     event: delta
 *     data: {"text":"<svg"}
 *     ← 空行分隔
 *
 * 不能用 `EventSource` —— 它只支持 GET，我们的接口是 POST。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'

/**
 * 快捷指令。
 *
 * key 写全（`ai.presetColors` 而不是 `presetColors` + 拼接）——
 * 词典的「未引用键」断言靠静态扫描，拼接出来的 key 它认不出来。
 */
const PRESETS = [
  'ai.presetColors',
  'ai.presetFont',
  'ai.presetStroke',
  'ai.presetSimplify',
] as const

export type AiEditDialogProps = {
  t: TranslateNS<typeof NS>
  /** 关闭弹窗。 */
  onClose: () => void
  /**
   * 生成成功后回调，参数是干净的 SVG 源码。
   *
   * 调用方负责替换画布 + 记撤销点。
   */
  onApply: (svg: string) => void
  /** 当前 SVG 源码（生成时发给 Host）。 */
  getSvg: () => string
  /** 当前选中的元素信息（若没有选中传 undefined）。 */
  selected?: {
    tag: string
    attrs: Record<string, string>
    text?: string
  }
  /** 接口地址前缀，由调用方传。 */
  endpoint: string
}

/** 一次生成的状态。 */
type Phase =
  | { kind: 'idle' }
  | { kind: 'running', chars: number }
  | { kind: 'error', message: string }

export function AiEditDialog({
  t, onClose, onApply, getSvg, selected, endpoint,
}: AiEditDialogProps) {
  const [instruction, setInstruction] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  /** 取消用。 */
  const controller = useRef<AbortController | null>(null)

  /* 弹窗打开时自动聚焦输入框 */
  const input = useRef<HTMLTextAreaElement | null>(null)
  useEffect(() => {
    input.current?.focus()
  }, [])

  /* Esc 关闭（生成中也允许，会连带取消） */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      controller.current?.abort()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [onClose])

  /** 取消当前生成。 */
  const cancel = useCallback((): void => {
    controller.current?.abort()
    controller.current = null
    setPhase({ kind: 'idle' })
  }, [])

  /** 开始生成。 */
  const run = useCallback(async (): Promise<void> => {
    const text = instruction.trim()
    if (text === '') return

    const abort = new AbortController()
    controller.current = abort
    setPhase({ kind: 'running', chars: 0 })

    try {
      const response = await fetch(`${endpoint}/drawings/ai-edit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          svg: getSvg(),
          instruction: text,
          selected,
        }),
        signal: abort.signal,
      })

      if (!response.ok || response.body === null) {
        throw new Error(`请求失败（HTTP ${response.status}）`)
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let chars = 0
      /** 最终结果。 */
      let result: string | undefined
      /** Host 那边报的错。 */
      let hostError: string | undefined

      /*
       * SSE 按「空行」切块。一块长这样（可能有多行 data）：
       *
       *     event: delta
       *     data: {"text":"<svg"}
       */
      const handleBlock = (block: string): void => {
        let event = 'message'
        const dataLines: string[] = []
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        if (dataLines.length === 0) return

        let payload: unknown
        try {
          payload = JSON.parse(dataLines.join('\n'))
        } catch {
          return
        }

        if (event === 'delta') {
          const delta = (payload as { text?: unknown }).text
          if (typeof delta === 'string') {
            chars += delta.length
            setPhase({ kind: 'running', chars })
          }
          return
        }
        if (event === 'done') {
          const svg = (payload as { svg?: unknown }).svg
          if (typeof svg === 'string') result = svg
          return
        }
        if (event === 'error') {
          const message = (payload as { message?: unknown }).message
          hostError = typeof message === 'string' ? message : '生成失败。'
        }
      }

      /* 逐块读，边读边解析 */
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })

        /* 按空行切块（\n\n 或 \r\n\r\n） */
        let index = buffer.search(/\r?\n\r?\n/)
        while (index >= 0) {
          const block = buffer.slice(0, index)
          buffer = buffer.slice(index + buffer.slice(index).match(/^\r?\n\r?\n/)![0].length)
          handleBlock(block)
          index = buffer.search(/\r?\n\r?\n/)
        }
      }
      /* 处理最后一块（没有以空行结尾的情况） */
      if (buffer.trim() !== '') handleBlock(buffer)

      if (hostError !== undefined) throw new Error(hostError)
      if (result === undefined) throw new Error(t('ai.emptyResult'))

      onApply(result)
      onClose()
    } catch (error) {
      /* 用户主动取消不算错误 */
      if (error instanceof DOMException && error.name === 'AbortError') return
      const message = error instanceof Error ? error.message : String(error)
      setPhase({ kind: 'error', message })
    } finally {
      controller.current = null
    }
  }, [instruction, endpoint, getSvg, selected, onApply, onClose, t])

  const running = phase.kind === 'running'

  return <div className="dcu-ai-mask" role="dialog" aria-modal="true" aria-label={t('ai.title')}
    onMouseDown={(event) => {
      /* 点遮罩关闭（生成中不关，避免误触丢进度） */
      if (event.target === event.currentTarget && !running) onClose()
    }}>
    <div className="dcu-ai-panel">
      <header className="dcu-ai-head">
        <span className="dcu-ai-title">🤖 {t('ai.title')}</span>
        <button type="button" className="dcu-ai-close" onClick={() => {
          if (running) cancel()
          onClose()
        }}>×</button>
      </header>

      <div className="dcu-ai-body">
        {selected !== undefined && <div className="dcu-ai-context">
          <span className="dcu-ai-context-label">{t('ai.selected')}</span>
          <code>&lt;{selected.tag}&gt;</code>
          <span className="dcu-ai-context-attrs">
            {Object.entries(selected.attrs).slice(0, 4)
              .map(([name, value]) => `${name}=${value}`).join('  ')}
          </span>
        </div>}

        <textarea
          ref={input}
          className="dcu-ai-input"
          data-dcu-ai-input=""
          rows={4}
          placeholder={t('ai.placeholder')}
          value={instruction}
          disabled={running}
          onChange={(event) => { setInstruction(event.target.value) }}
          onKeyDown={(event) => {
            /* Ctrl/Cmd + Enter 快速提交 */
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault()
              void run()
            }
          }}
        />

        <div className="dcu-ai-presets">
          <span className="dcu-ai-presets-label">{t('ai.presets')}</span>
          {PRESETS.map(key => <button
            key={key}
            type="button"
            className="dcu-ai-preset"
            disabled={running}
            onClick={() => { setInstruction(t(key)) }}
          >
            {t(key)}
          </button>)}
        </div>

        {phase.kind === 'error' && <div className="dcu-ai-error" role="alert">
          {phase.message}
        </div>}
      </div>

      <footer className="dcu-ai-foot">
        {running
          ? <>
            <span className="dcu-ai-progress" role="status">
              {t('ai.generating').replace('{n}', String(phase.chars))}
            </span>
            <button type="button" className="dcu-ai-btn" onClick={cancel}>
              {t('ai.cancel')}
            </button>
          </>
          : <>
            <span className="dcu-ai-hint">{t('ai.shortcutHint')}</span>
            <button type="button" className="dcu-ai-btn" onClick={onClose}>
              {t('ai.close')}
            </button>
            <button type="button" className="dcu-ai-primary" data-dcu-ai-run=""
              disabled={instruction.trim() === ''}
              onClick={() => { void run() }}>
              {t('ai.generate')}
            </button>
          </>}
      </footer>
    </div>
  </div>
}

export const AI_DIALOG_STYLE = `
.dcu-ai-mask{position:fixed;inset:0;z-index:99800;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.34);padding:24px}
.dcu-ai-panel{width:100%;max-width:560px;max-height:86vh;display:flex;flex-direction:column;border-radius:12px;background:var(--dcu-ai-bg,#fff);box-shadow:0 18px 48px rgba(0,0,0,.22);overflow:hidden}
.dcu-ai-head{display:flex;align-items:center;gap:10px;padding:13px 16px;border-bottom:1px solid rgba(0,0,0,.08);flex:none}
.dcu-ai-title{font-size:13.5px;font-weight:600}
.dcu-ai-close{margin-left:auto;width:26px;height:26px;border:none;border-radius:6px;background:transparent;color:inherit;font-size:18px;line-height:1;cursor:pointer}
.dcu-ai-close:hover{background:rgba(0,0,0,.06)}

.dcu-ai-body{padding:14px 16px;overflow-y:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:10px}
.dcu-ai-context{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:6px;background:rgba(40,106,255,.07);font-size:11.5px}
.dcu-ai-context-label{color:var(--dcu-ai-mute,#6b7280)}
.dcu-ai-context code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;color:#286aff}
.dcu-ai-context-attrs{color:var(--dcu-ai-mute,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.dcu-ai-input{width:100%;padding:10px 12px;border:1px solid rgba(0,0,0,.16);border-radius:8px;background:transparent;color:inherit;font-size:13px;line-height:1.65;resize:vertical;outline:none;font-family:inherit;box-sizing:border-box}
.dcu-ai-input:focus{border-color:#286aff}
.dcu-ai-input:disabled{opacity:.6}

.dcu-ai-presets{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dcu-ai-presets-label{font-size:11.5px;color:var(--dcu-ai-mute,#6b7280)}
.dcu-ai-preset{padding:3px 9px;border:1px solid rgba(0,0,0,.14);border-radius:20px;background:transparent;color:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}
.dcu-ai-preset:hover:not(:disabled){background:rgba(40,106,255,.08);border-color:#286aff;color:#286aff}
.dcu-ai-preset:disabled{opacity:.45;cursor:default}

.dcu-ai-error{font-size:12px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:8px 10px;border-radius:4px;line-height:1.6}

.dcu-ai-foot{display:flex;align-items:center;gap:9px;padding:11px 16px;border-top:1px solid rgba(0,0,0,.08);flex:none}
.dcu-ai-hint{font-size:11px;color:var(--dcu-ai-mute,#9ca3af)}
.dcu-ai-progress{font-size:12px;color:#286aff;font-variant-numeric:tabular-nums}
.dcu-ai-btn{padding:6px 14px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer}
.dcu-ai-btn:hover{background:rgba(0,0,0,.04)}
.dcu-ai-primary{margin-left:auto;padding:6px 16px;border:none;border-radius:6px;background:#286aff;color:#fff;font-size:12.5px;font-weight:500;cursor:pointer}
.dcu-ai-primary:hover:not(:disabled){background:#1a5ae8}
.dcu-ai-primary:disabled{opacity:.45;cursor:default}

body[data-ds-dark-theme] .dcu-ai-panel{--dcu-ai-bg:#1e1f22;--dcu-ai-mute:#9ca3af}
body[data-ds-dark-theme] .dcu-ai-head,body[data-ds-dark-theme] .dcu-ai-foot{border-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-ai-input{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ai-preset{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ai-btn{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ai-btn:hover{background:rgba(255,255,255,.08)}
body[data-ds-dark-theme] .dcu-ai-close:hover{background:rgba(255,255,255,.1)}
`
