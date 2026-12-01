/**
 * `word-extractor` 的类型声明。
 *
 * 这个包自带 JS 但没有 .d.ts（v1.0.4），而项目开了
 * `noImplicitAny`，不补声明会编译失败。
 *
 * 只声明实际用到的 API —— 它的 `Document` 还能取页眉页脚/脚注，
 * 我们只用正文（`getBody`）。
 */
declare module 'word-extractor' {
  /** 解析出来的 Word 文档。 */
  export class WordDocument {
    /** 正文文字（段落之间是 `\n`）。 */
    getBody(): string
    /** 页眉。 */
    getHeaders(): string
    /** 页脚。 */
    getFooters(): string
    /** 脚注。 */
    getFootnotes(): string
    /** 尾注。 */
    getEndnotes(): string
    /** 批注。 */
    getAnnotations(): string
    /** 文本框。 */
    getTextboxes(): string
  }

  /**
   * 提取器。
   *
   * `source` 可以是文件路径，也可以是文件内容的 Buffer ——
   * 我们用 Buffer，避免落临时文件。
   */
  export default class WordExtractor {
    extract(source: string | Buffer): Promise<WordDocument>
  }
}
