/**
 * 导出学生：xlsx + 照片，打成 zip。
 *
 * ## 照片从哪来
 *
 * 照片存在**云端服务器磁盘**（`/app/photos`），插件本机没有。
 * 所以导出时要从后端拉：
 *
 *     ① 后端提供一个批量接口：给一堆学生 id，返回 { id → base64 }
 *     ② Host 拿去喂给 `buildExportZip` 的 `readPhoto` 回调
 *     ③ zip 里就有了 photos/ 目录
 *
 * ## 为什么不让后端直接打包
 *
 * 原来就是后端打包（xlsx + photos 一起生成，再整包下载）。问题：
 *   · 老师改了导出字段，也要传一遍整个请求
 *   · xlsx 生成在本机很快，没必要绕服务器
 *   · 照片**只有这一次要走网络**，其余都在本地
 *
 * 现在只有照片需要下载，xlsx 本地生成 —— 网络传输量一样少（照片是主体），
 * 但生成过程快了，而且不会因为服务器忙而卡住。
 */
import { buildExportZip, buildStudentsXlsx } from './export-students.ts'
import { writeGeneratedFile } from './local-files.ts'

/** 从后端拿照片的函数（学生 id → 字节）。 */
export type PhotoFetcher = (
  studentIds: readonly string[],
) => Promise<Map<string, { name: string; data: Uint8Array }>>

/**
 * 导出学生（可选带照片）。
 *
 * @param students   学生记录（含 id、photo 字段）
 * @param options.fields        只导这些字段
 * @param options.outputDir     输出目录
 * @param options.fileName      文件名（不带扩展名）
 * @param options.includePhotos 是否打包照片
 * @param options.fetchPhotos   拉照片的回调（includePhotos 为 true 时必传）
 */
export async function exportStudents(
  students: readonly Record<string, unknown>[],
  options: {
    fields?: readonly string[]
    outputDir: string
    fileName: string
    includePhotos: boolean
    fetchPhotos?: PhotoFetcher
  },
): Promise<{ path: string; photos: number; missing: number; bytes: number }> {
  const { outputDir, fileName, includePhotos, fetchPhotos, fields } = options

  if (!includePhotos) {
    const data = await buildStudentsXlsx(students, fields)
    const full = await writeGeneratedFile(outputDir, `${fileName}.xlsx`, data)
    return { path: full, photos: 0, missing: 0, bytes: data.length }
  }

  if (fetchPhotos === undefined) {
    throw new Error('要打包照片但没提供拉取方式。')
  }

  /*
   * 只拉**有照片**的学生 id。
   *
   * `photo` 字段存的是文件名（如 `650102200501011234.jpg`），
   * 空字符串表示没照片。
   */
  const withPhoto = students.filter(item => {
    const key = String(item['photo'] ?? '').trim()
    return key !== ''
  })
  const ids = withPhoto
    .map(item => String(item['id'] ?? '').trim())
    .filter(id => id !== '')

  const photos = ids.length === 0 ? new Map() : await fetchPhotos(ids)

  // 学生 id → 照片字节，转成 `readPhoto(key)` 需要的形状
  const byKey = new Map<string, Uint8Array>()
  for (const item of withPhoto) {
    const id = String(item['id'] ?? '').trim()
    const key = String(item['photo'] ?? '').trim()
    const found = photos.get(id)
    if (found !== undefined) byKey.set(key, found.data)
  }

  const result = await buildExportZip(students, {
    fields,
    readPhoto: key => byKey.get(key),
  })

  const full = await writeGeneratedFile(outputDir, `${fileName}.zip`, result.data)
  return {
    path: full,
    photos: result.photos,
    missing: result.missing,
    bytes: result.data.length,
  }
}
