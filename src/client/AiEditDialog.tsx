/**
 * 科研绘图：AI 修改弹窗。
 *
 * ## 界面
 *
 *     ┌──────────────────────────────────────────────┐
 *     │ 🤖 AI 修改图形                         [×]   │
 *     ├──────────────────────────────────────────────┤
 *     │ 模型  [DeepSeek ▾]  [deepseek-chat ▾]        │
 *     │──────────────────────────────────────────────│
 *     │ 当前选中：<rect> x=50 y=40                   │
 *     │                                              │
 *     │ ┌──────────────────────────────────────────┐ │
 *     │ │ 把这个框改成蓝色                         │ │
 *     │ └──────────────────────────────────────────┘ │
 *     │                                              │
 *     │ 快捷指令：[换配色][字号加大][加粗][简化]     │
 *     │                                              │
 *     │ ┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐ │
 *     │   拖入图片 / Word / Excel / PPT / PDF      │ │
 *     │   （也可以点这里选择文件）                  │ │
 *     │ └ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘ │
 *     │                                              │
 *     │ 📎 需求.docx  42 KB                      [×] │
 *     │ 🖼 截图.png   210 KB                     [×] │
 *     │                                              │
 *     │                     [关闭] [生成修改]        │
 *     ├──────────────────────────────────────────────┤
 *     │ 正在生成…（已收到 1234 字符）  [取消]         │
 *     └──────────────────────────────────────────────┘
 *
 * ## 文件上传为什么分两步（先上传再发消息）
 *
 * 照 DSH 的做法：
 *
 *     ① 拖入文件 → POST /drawings/ai-upload → 拿到 attachmentId
 *     ② 生成时只带 attachmentId，不带文件内容
 *
 * 好处：一次上传可以多次生成、消息体小、同一文件只存一份。
 *
 * ## 为什么文件在拖入时就上传，不是等到点「生成」
 *
 * 老师拖进来一个大 PDF，如果等到点生成才上传，会先等几十秒上传、
 * 再等几十秒生成 —— 中间没有任何反馈，像是卡死了。
 * 拖入时就上传，能看到每个文件的进度。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'

/** 快捷指令（key 写全，词典的未引用键断言靠静态扫描）。 */
const PRESETS = [
  'ai.presetColors',
  'ai.presetFont',
  'ai.presetStroke',
  'ai.presetSimplify',
] as const

/** 允许拖入的图片类型。 */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** 单个文件上限。 */
const MAX_BYTES = 50 * 1024 * 1024

/** 一个已上传（或正在上传）的附件。 */
type PendingFile = {
  /** 本地 id，仅用于 React key 和删除。 */
  localId: string
  name: string
  size: number
  kind: 'image' | 'file'
  status: 'uploading' | 'done' | 'error'
  /** 上传成功后由 Host 返回。 */
  attachmentId?: string
  /**
   * Host 从文件里提取出来的文字。
   *
   * 文件类附件（docx/pdf/txt）才有 —— `type: 'file'` 的内容块模型不读，
   * 必须把文字塞进提示词它才能看到内容。
   */
  extractedText?: string
  /** 是不是扫描件（PDF 没有文字层）。 */
  looksScanned?: boolean
  /** 上传失败的原因。 */
  error?: string
}

/** 模型信息。 */
type ModelGroup = {
  id: string
  name: string
  models: { id: string, name: string, description?: string }[]
}

export type AiEditDialogProps = {
  t: TranslateNS<typeof NS>
  onClose: () => void
  /** 生成成功后回调，参数是干净的 SVG 源码。 */
  onApply: (svg: string) => void
  /** 当前 SVG 源码。 */
  getSvg: () => string
  /**
   * 模板自带的那段说明，作为输入框的**初始内容**。
   *
   * 用户能看到完整的提示词、可以随意改 —— 所见即所发。
   */
  templatePrompt: string
  /** 当前选中的元素。 */
  selected?: {
    tag: string
    attrs: Record<string, string>
    text?: string
  }
  /** 接口地址前缀。 */
  endpoint: string
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'running', chars: number, slow?: boolean }
  | { kind: 'error', message: string }

export function AiEditDialog({
  t, onClose, onApply, getSvg, templatePrompt, selected, endpoint,
}: AiEditDialogProps) {
  /*
   * 输入框初值 = 模板那段文字。
   *
   * 「所见即所发」：用户能完整看到要发给 AI 的提示词，可以随意改，
   * 点生成时输入框全文原样发出。
   */
  const [instruction, setInstruction] = useState(templatePrompt)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [files, setFiles] = useState<PendingFile[]>([])
  const [dragging, setDragging] = useState(false)
  const controller = useRef<AbortController | null>(null)
  /** 「生成较慢」提示的定时器。 */
  const slowTimer = useRef<number | null>(null)

  /* 模型列表 */
  const [groups, setGroups] = useState<ModelGroup[]>([])
  const [current, setCurrent] = useState<{ provider: string, model: string } | null>(null)
  const [modelError, setModelError] = useState('')

  const input = useRef<HTMLTextAreaElement | null>(null)
  const fileInput = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const element = input.current
    if (element === null) return
    element.focus()
    /*
     * 光标放到**末尾** —— 预填的是引导语，用户应该往后接着写。
     * 放开头的话一打字就把引导语挤开了。
     */
    const end = element.value.length
    element.setSelectionRange(end, end)
  }, [])

  /* Esc 关闭 */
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

  /* ---- 拉模型列表 ---- */
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(`${endpoint}/drawings/models`)
        const data = JSON.parse(await response.text()) as {
          ok?: boolean
          error?: string
          providers?: ModelGroup[]
          current?: { provider: string, model: string } | null
        }
        if (cancelled) return
        if (data.ok !== true) {
          setModelError(data.error ?? t('ai.modelListFailed'))
          return
        }
        setGroups(data.providers ?? [])
        setCurrent(data.current ?? null)
      } catch (cause) {
        if (!cancelled) {
          setModelError(cause instanceof Error ? cause.message : t('ai.modelListFailed'))
        }
      }
    })()
    return () => { cancelled = true }
  }, [endpoint, t])

  /* ---- 上传一个文件 ---- */
  const upload = useCallback(async (file: File): Promise<void> => {
    const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const isImage = IMAGE_TYPES.has(file.type)
    const kind: 'image' | 'file' = isImage ? 'image' : 'file'

    if (file.size > MAX_BYTES) {
      setFiles(list => [...list, {
        localId, name: file.name, size: file.size, kind,
        status: 'error', error: t('ai.fileTooLarge'),
      }])
      return
    }

    setFiles(list => [...list, {
      localId, name: file.name, size: file.size, kind, status: 'uploading',
    }])

    try {
      /* 读成 base64 */
      const data = await readAsBase64(file)

      const response = await fetch(`${endpoint}/drawings/ai-upload`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind,
          name: file.name,
          /* 图片要声明 mediaType，附件库会验证和实际字节是否一致 */
          ...(isImage ? { mediaType: file.type } : {}),
          data,
        }),
      })
      const result = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        attachmentId?: string
        text?: string
        textError?: string
        looksScanned?: boolean
      }

      setFiles(list => list.map(item => {
        if (item.localId !== localId) return item
        if (result.ok === true && typeof result.attachmentId === 'string') {
          return {
            ...item,
            status: 'done',
            attachmentId: result.attachmentId,
            extractedText: typeof result.text === 'string' ? result.text : '',
            looksScanned: result.looksScanned === true,
          }
        }
        return { ...item, status: 'error', error: result.error ?? t('ai.uploadFailed') }
      }))
    } catch (cause) {
      setFiles(list => list.map(item => item.localId === localId
        ? { ...item, status: 'error', error: cause instanceof Error ? cause.message : t('ai.uploadFailed') }
        : item))
    }
  }, [endpoint, t])

  /* ---- 接收拖入 / 选择的文件 ---- */
  const accept = useCallback((list: FileList | null): void => {
    if (list === null) return
    for (const file of [...list]) void upload(file)
  }, [upload])

  /** 取消生成。 */
  const cancel = useCallback((): void => {
    controller.current?.abort()
    controller.current = null
    setPhase({ kind: 'idle' })
  }, [])

  /* ---- 生成 ---- */
  const run = useCallback(async (): Promise<void> => {
    const text = instruction.trim()
    /* 有文件但没写文字也允许（让 AI 自己看文件） */
    const ready = files.filter(item => item.status === 'done')
    const uploading = files.some(item => item.status === 'uploading')
    if (uploading) return
    if (text === '' && ready.length === 0) return

    const abort = new AbortController()
    controller.current = abort
    setPhase({ kind: 'running', chars: 0 })

    /*
     * 20 秒还没收到第一个字符 → 提示「还在处理」。
     *
     * 上传了大文档时，模型读文件 + 推理可能要一两分钟，中间什么都不显示
     * 会让人以为卡死了。
     */
    slowTimer.current = window.setTimeout(() => {
      slowTimer.current = null
      setPhase(current => (current.kind === 'running' && current.chars === 0
        ? { kind: 'running', chars: 0, slow: true }
        : current))
    }, 20_000)

    try {
      /*
       * ## 文件提取的文字拼在输入框内容后面
       *
       * 文件类附件（`kind: 'file'`）模型不会去读 `attachment`，
       * 必须把文字直接放进提示词。图片不用 ——
       * `kind: 'image'` 的附件模型能直接看。
       */
      const fileTexts = ready
        .filter(item => item.kind === 'file' && (item.extractedText ?? '') !== '')
        .map(item => `【文件：${item.name}】\n${item.extractedText ?? ''}`)

      const fullInstruction = fileTexts.length === 0
        ? text
        : `${text}\n\n---\n\n${fileTexts.join('\n\n')}`

      const response = await fetch(`${endpoint}/drawings/ai-edit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          svg: getSvg(),
          /*
           * 输入框全文 + 文件里提取的文字。
           * Host 不再重复拼模板那段（已经在输入框里了）。
           */
          instruction: fullInstruction,
          selected,
          ...(current === null ? {} : { model: current }),
          attachments: ready.map(item => ({
            attachmentId: item.attachmentId,
            kind: item.kind,
            name: item.name,
          })),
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
      let result: string | undefined
      let hostError: string | undefined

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
            /* 第一次收到内容就停掉「等待中」计时 */
            if (slowTimer.current !== null) {
              window.clearTimeout(slowTimer.current)
              slowTimer.current = null
            }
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
          hostError = typeof message === 'string' ? message : t('ai.generateFailed')
        }
      }

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let index = buffer.search(/\r?\n\r?\n/)
        while (index >= 0) {
          const block = buffer.slice(0, index)
          const separator = buffer.slice(index).match(/^\r?\n\r?\n/)![0]
          buffer = buffer.slice(index + separator.length)
          handleBlock(block)
          index = buffer.search(/\r?\n\r?\n/)
        }
      }
      if (buffer.trim() !== '') handleBlock(buffer)

      console.log('[AI] 流结束', {
        收到字符数: chars,
        hostError,
        结果长度: result?.length ?? 0,
        结果开头: result?.slice(0, 80) ?? '(无)',
        结果结尾: result?.slice(-40) ?? '(无)',
        有svg开头: result === undefined ? false : /<svg\b/i.test(result),
        有svg结尾: result === undefined ? false : /<\/svg>/i.test(result),
      })

      if (hostError !== undefined) throw new Error(hostError)
      if (result === undefined) throw new Error(t('ai.emptyResult'))

      /*
       * 校验拿到的确实是 SVG。
       *
       * 之前不管拿到什么都直接 `onApply` + `onClose` —— 如果模型返回了
       * 半截内容（比如被 maxTokens 截断），画布会被替换成无效内容变成
       * 空白，用户看到「弹窗关了 + 图没了」，以为是崩了。
       */
      if (!/<svg\b/i.test(result) || !/<\/svg>/i.test(result)) {
        console.warn('[AI] SVG 校验失败', {
          开头: result.slice(0, 150),
          结尾: result.slice(-150),
        })
        throw new Error(t('ai.invalidSvg'))
      }

      /*
       * **先关弹窗再应用**。
       *
       * `onApply` 会触发画布重渲染（effect 重跑、事件重挂），
       * 那一段如果抛错会被这里的 catch 住，但弹窗已经关了 ——
       * 结果就是「弹窗没了，也没看到图」，完全没法排查。
       *
       * 调换顺序：先关（生成确实成功了），再应用。apply 出错是画布的事，
       * 不影响弹窗状态机。
       */
      console.log('[AI] 准备关闭弹窗并应用，长度', result.length)
      onClose()
      try {
        onApply(result)
        console.log('[AI] 应用成功')
      } catch (applyError) {
        console.error('[AI] 应用失败', applyError)
        throw applyError
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        console.log('[AI] 用户取消')
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      console.error('[AI] 生成失败', error)
      setPhase({ kind: 'error', message })
    } finally {
      controller.current = null
      if (slowTimer.current !== null) {
        window.clearTimeout(slowTimer.current)
        slowTimer.current = null
      }
    }
  }, [instruction, files, endpoint, getSvg, selected, current, onApply, onClose, t])

  const running = phase.kind === 'running'
  const uploading = files.some(item => item.status === 'uploading')
  const readyCount = files.filter(item => item.status === 'done').length
  const canRun = !running && !uploading && (instruction.trim() !== '' || readyCount > 0)

  /* 当前选中的模型名，用于下拉显示 */
  const currentValue = current === null ? '' : `${current.provider}/${current.model}`

  return <div className="dcu-ai-mask" role="dialog" aria-modal="true" aria-label={t('ai.title')}
    onMouseDown={(event) => {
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

      {/* 模型选择 */}
      <div className="dcu-ai-model">
        <label htmlFor="dcu-ai-model">{t('ai.model')}</label>
        {modelError !== ''
          ? <span className="dcu-ai-model-error">{modelError}</span>
          : <select
            id="dcu-ai-model"
            className="dcu-ai-select"
            data-dcu-ai-model=""
            value={currentValue}
            disabled={running || groups.length === 0}
            onChange={(event) => {
              const [provider, model] = event.target.value.split('/')
              if (provider !== undefined && model !== undefined) {
                setCurrent({ provider, model })
              }
            }}
          >
            {currentValue === '' && <option value="">{t('ai.modelDefault')}</option>}
            {groups.map(group => <optgroup key={group.id} label={group.name}>
              {group.models.map(model => <option
                key={`${group.id}/${model.id}`}
                value={`${group.id}/${model.id}`}
              >
                {model.name}
              </option>)}
            </optgroup>)}
          </select>}
      </div>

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

        {/* 文件拖拽区 */}
        <div
          className={dragging ? 'dcu-ai-drop dcu-ai-drop-active' : 'dcu-ai-drop'}
          data-dcu-ai-drop=""
          onDragOver={(event) => {
            event.preventDefault()
            if (!running) setDragging(true)
          }}
          onDragLeave={() => { setDragging(false) }}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            if (running) return
            accept(event.dataTransfer.files)
          }}
          onClick={() => { if (!running) fileInput.current?.click() }}
        >
          <span className="dcu-ai-drop-icon">📎</span>
          <span className="dcu-ai-drop-text">{t('ai.dropHint')}</span>
          <span className="dcu-ai-drop-sub">{t('ai.dropSub')}</span>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-dcu-ai-file=""
            onChange={(event) => {
              accept(event.target.files)
              /* 清空，否则选同一个文件不触发 change */
              event.target.value = ''
            }}
          />
        </div>

        {/* 已选文件 */}
        {files.length > 0 && <ul className="dcu-ai-files">
          {files.map(item => <li key={item.localId} className="dcu-ai-file">
            <span className="dcu-ai-file-icon">{item.kind === 'image' ? '🖼' : '📄'}</span>
            <span className="dcu-ai-file-name" title={item.name}>{item.name}</span>
            <span className="dcu-ai-file-size">{formatSize(item.size)}</span>
            {item.status === 'uploading' && <span className="dcu-ai-file-state">
              {t('ai.uploading')}
            </span>}
            {item.status === 'error' && <span className="dcu-ai-file-error" title={item.error}>
              {item.error ?? t('ai.uploadFailed')}
            </span>}
            {item.status === 'done' && (item.kind === 'file'
              ? <span className="dcu-ai-file-ok" title={
                item.looksScanned === true
                  ? t('ai.scannedWarn')
                  : t('ai.extracted').replace('{n}', String((item.extractedText ?? '').length))
              }>
                {item.looksScanned === true
                  ? '⚠'
                  : `✓ ${(item.extractedText ?? '').length} 字`}
              </span>
              : <span className="dcu-ai-file-ok">✓</span>)}
            <button
              type="button"
              className="dcu-ai-file-remove"
              disabled={running}
              onClick={() => {
                setFiles(list => list.filter(file => file.localId !== item.localId))
              }}
            >×</button>
          </li>)}
        </ul>}

        {phase.kind === 'error' && <div className="dcu-ai-error" role="alert">
          {phase.message}
        </div>}
      </div>

      <footer className="dcu-ai-foot">
        {running
          ? <>
            <span className="dcu-ai-progress" role="status">
              {phase.chars === 0
                ? (phase.slow === true ? t('ai.stillWorking') : t('ai.waiting'))
                : t('ai.generating').replace('{n}', String(phase.chars))}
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
              disabled={!canRun}
              onClick={() => { void run() }}>
              {t('ai.generate')}
            </button>
          </>}
      </footer>
    </div>
  </div>
}

/** 文件读成 base64（去掉 `data:…;base64,` 前缀）。 */
function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const text = String(reader.result ?? '')
      const comma = text.indexOf(',')
      resolve(comma < 0 ? text : text.slice(comma + 1))
    }
    reader.onerror = () => { reject(new Error('读取文件失败')) }
    reader.readAsDataURL(file)
  })
}

/** 文件大小格式化。 */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export const AI_DIALOG_STYLE = `
.dcu-ai-mask{position:fixed;inset:0;z-index:99800;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.34);padding:24px}
.dcu-ai-panel{width:100%;max-width:580px;max-height:88vh;display:flex;flex-direction:column;border-radius:12px;background:var(--dcu-ai-bg,#fff);box-shadow:0 18px 48px rgba(0,0,0,.22);overflow:hidden}
.dcu-ai-head{display:flex;align-items:center;gap:10px;padding:13px 16px;border-bottom:1px solid rgba(0,0,0,.08);flex:none}
.dcu-ai-title{font-size:13.5px;font-weight:600}
.dcu-ai-close{margin-left:auto;width:26px;height:26px;border:none;border-radius:6px;background:transparent;color:inherit;font-size:18px;line-height:1;cursor:pointer}
.dcu-ai-close:hover{background:rgba(0,0,0,.06)}

.dcu-ai-model{display:flex;align-items:center;gap:9px;padding:9px 16px;border-bottom:1px solid rgba(0,0,0,.06);flex:none;background:rgba(0,0,0,.015)}
.dcu-ai-model label{font-size:11.5px;color:var(--dcu-ai-mute,#6b7280);white-space:nowrap}
.dcu-ai-select{flex:1;min-width:0;padding:4px 8px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12px;outline:none;cursor:pointer}
.dcu-ai-select:disabled{opacity:.5;cursor:default}
.dcu-ai-model-error{font-size:11.5px;color:#c07a00}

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

/* ---- 拖拽区 ---- */
.dcu-ai-drop{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;padding:16px;border:2px dashed rgba(0,0,0,.16);border-radius:8px;cursor:pointer;transition:border-color .15s,background .15s;text-align:center}
.dcu-ai-drop:hover{border-color:rgba(40,106,255,.5);background:rgba(40,106,255,.03)}
.dcu-ai-drop-active{border-color:#286aff !important;background:rgba(40,106,255,.08) !important}
.dcu-ai-drop-icon{font-size:18px}
.dcu-ai-drop-text{font-size:12.5px;color:inherit}
.dcu-ai-drop-sub{font-size:11px;color:var(--dcu-ai-mute,#9ca3af)}

/* ---- 文件列表 ---- */
.dcu-ai-files{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px}
.dcu-ai-file{display:flex;align-items:center;gap:8px;padding:6px 9px;border-radius:6px;background:rgba(0,0,0,.035);font-size:11.5px}
.dcu-ai-file-icon{flex:none}
.dcu-ai-file-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-ai-file-size{flex:none;color:var(--dcu-ai-mute,#9ca3af);font-variant-numeric:tabular-nums}
.dcu-ai-file-state{flex:none;color:#286aff}
.dcu-ai-file-ok{flex:none;color:#16a34a}
.dcu-ai-file-error{flex:none;color:#c00000;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-ai-file-remove{flex:none;width:18px;height:18px;border:none;border-radius:4px;background:transparent;color:inherit;font-size:14px;line-height:1;cursor:pointer;opacity:.55}
.dcu-ai-file-remove:hover:not(:disabled){opacity:1;background:rgba(0,0,0,.08)}
.dcu-ai-file-remove:disabled{opacity:.25;cursor:default}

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
body[data-ds-dark-theme] .dcu-ai-head,body[data-ds-dark-theme] .dcu-ai-foot,body[data-ds-dark-theme] .dcu-ai-model{border-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-ai-model{background:rgba(255,255,255,.025)}
body[data-ds-dark-theme] .dcu-ai-input,body[data-ds-dark-theme] .dcu-ai-select,body[data-ds-dark-theme] .dcu-ai-drop{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ai-preset{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ai-btn{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ai-btn:hover{background:rgba(255,255,255,.08)}
body[data-ds-dark-theme] .dcu-ai-close:hover{background:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-ai-file{background:rgba(255,255,255,.06)}
body[data-ds-dark-theme] .dcu-ai-file-remove:hover:not(:disabled){background:rgba(255,255,255,.12)}
`
