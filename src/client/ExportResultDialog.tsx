/**
 * 导出结果提示弹窗。
 *
 * 单张导出成功后必须有明确反馈：原来只在按钮旁显示一行小字，容易被
 * 忽略，用户不知道文件到底存到哪了。这里给出落盘路径，并提供
 * 「打开所在文件夹」。
 */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'

export type ExportResultDialogProps = {
  t: TranslateNS<typeof NS>
  /** 成功写出的文件绝对路径。 */
  files: readonly string[]
  /** 失败项。 */
  failures: readonly { name: string; reason: string }[]
  /** 是否是批量导出（决定标题措辞）。 */
  batch: boolean
  onClose: () => void
  /** 打开文件所在文件夹；缺省时不显示该按钮。 */
  onOpenFolder?: (directory: string) => void
}

/** 从文件路径取出所在目录（同时支持 / 与 \）。 */
export function directoryOf(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return index <= 0 ? filePath : filePath.slice(0, index)
}

export function ExportResultDialog({ t, files, failures, batch, onClose, onOpenFolder }: ExportResultDialogProps) {
  const ok = files.length > 0
  const directory = files.length > 0 ? directoryOf(files[0]!) : ''
  return <div className="dcu-exp-mask" role="dialog" aria-modal="true" aria-label={t('timetable.export.resultTitle')} data-dcu-export-result="">
    <div className="dcu-exp-panel dcu-exp-result">
      <div className="dcu-exp-head">
        <strong>{ok ? t('timetable.export.resultTitle') : t('timetable.export.failed')}</strong>
        <button type="button" className="dcu-exp-close" onClick={onClose} aria-label={t('timetable.export.close')}>×</button>
      </div>

      <div className="dcu-exp-result-body">
        {ok && <p className="dcu-exp-result-ok" data-dcu-export-result-ok="">
          {batch
            ? t('timetable.export.resultBatch').replace('{count}', String(files.length))
            : t('timetable.export.resultOne')}
        </p>}

        {directory !== '' && <p className="dcu-exp-result-dir">
          <span>{t('timetable.export.savedTo')}</span>
          <code data-dcu-export-result-dir="">{directory}</code>
        </p>}

        {ok && files.length <= 5 && <ul className="dcu-exp-result-files" data-dcu-export-result-files="">
          {files.map(file => <li key={file}>{file.split(/[\\/]/).pop()}</li>)}
        </ul>}
        {ok && files.length > 5 && <p className="dcu-exp-result-more">
          {t('timetable.export.resultMore').replace('{count}', String(files.length))}
        </p>}

        {failures.length > 0 && <div className="dcu-exp-result-fail">
          <strong>{t('timetable.export.resultFailed').replace('{count}', String(failures.length))}</strong>
          <ul>{failures.map((item, index) => <li key={`${item.name}-${index}`}>{item.name}：{item.reason}</li>)}</ul>
        </div>}
      </div>

      <div className="dcu-exp-foot">
        <span className="dcu-exp-gap" />
        {directory !== '' && onOpenFolder !== undefined && <button
          type="button"
          className="dcu-exp-cancel"
          data-dcu-export-open-folder=""
          onClick={() => { onOpenFolder(directory) }}
        >{t('timetable.export.openFolder')}</button>}
        <button type="button" className="dcu-exp-go" onClick={onClose} data-dcu-export-result-close="">{t('timetable.export.close')}</button>
      </div>
    </div>
  </div>
}
