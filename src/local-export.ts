/**
 * 导出：学生数据 + 照片打成一个 zip。
 *
 * ## 为什么自己拼 zip
 *
 * 需要「数据表 + 照片文件夹」一起下载，但项目里没有 zip 库，
 * 也不该为这一个功能引入原生依赖（压缩库常有 ABI 问题）。
 * zip 的格式足够简单，用内置 `zlib` 的 `deflateRawSync` 就能拼出来。
 *
 * ## 为什么数据用 CSV 而不是 xlsx
 *
 * xlsx 要引入第三方库；CSV 零依赖，Excel 双击就能打开，
 * 且中文表头正是需求清单里的名称，老师一眼能对上。
 * 唯一注意点：**必须带 UTF-8 BOM**，否则 Excel 打开中文乱码。
 *
 * ## 结构
 *
 * ```
 * 学生数据.zip
 *   ├─ 学生数据.csv          71 列，表头是中文名
 *   └─ photos/
 *        ├─ 2025001.jpg
 *        └─ ...
 * ```
 * CSV 里的「个人照片」列写**相对路径**（`photos/2025001.jpg`），
 * 和 zip 解压后的目录结构对得上。
 */
import { deflateRawSync } from 'node:zlib'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { photoDir } from './local-db.ts'
import { STUDENT_FIELD_BY_KEY, TEMPLATE_COLUMN_ORDER } from './local-student-schema.ts'
import { buildXlsxParts } from './xlsx.ts'
import type { LocalStudentRecord } from './local-store.ts'

/**
 * 模板里「会拆成多列」的地址字段。
 *
 * 和 `shzgc-server/app/import_template.py` 的 `REGION_FIELDS` 一一对应：
 * 数据库里存一列（用 / 分隔），导出时要拆成省/市/区（带详细地址的多一列）。
 */
const REGION_SPLIT: Record<string, { title: string; detail: boolean }> = {
  birthplace: { title: '籍贯', detail: false },
  examProvince: { title: '高考报名省市区', detail: false },
  idCardAddress: { title: '身份证地址', detail: true },
  hukouAddress: { title: '户口本地址', detail: true },
  homeAddress: { title: '现居住家庭地址', detail: true },
}

/** 地址的哪一段。 */
type RegionPart = 'province' | 'city' | 'district' | 'detail'

/** zip 中的一个条目。 */
type ZipEntry = { name: string; data: Uint8Array }

/** CRC32 查表（zip 必须的校验字段）。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]!) & 0xFF]! ^ (crc >>> 8)
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

/**
 * 拼 zip（不压缩也合法，但压缩能显著减小体积）。
 *
 * 结构：本地文件头 + 数据，最后集中写中央目录 + 结尾记录。
 * 所有偏移量都是相对文件开头的字节位置。
 */
function buildZip(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const raw = Buffer.from(entry.data)
    // 小文件压缩收益不大，但照片能压掉不少，统一压
    const deflated = deflateRawSync(raw)
    const useDeflate = deflated.length < raw.length
    const payload = useDeflate ? deflated : raw
    const method = useDeflate ? 8 : 0
    const crc = crc32(raw)

    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)          // 本地文件头签名
    local.writeUInt16LE(20, 4)                   // 解压所需版本
    local.writeUInt16LE(0x0800, 6)               // 标志位：文件名 UTF-8
    local.writeUInt16LE(method, 8)               // 压缩方式
    local.writeUInt16LE(0, 10)                   // 修改时间
    local.writeUInt16LE(0, 12)                   // 修改日期
    local.writeUInt32LE(crc, 14)                 // CRC32
    local.writeUInt32LE(payload.length, 18)      // 压缩后大小
    local.writeUInt32LE(raw.length, 22)          // 原始大小
    local.writeUInt16LE(nameBytes.length, 26)    // 文件名长度
    local.writeUInt16LE(0, 28)                   // 扩展字段长度
    nameBytes.copy(local, 30)

    localParts.push(local, payload)

    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)         // 中央目录签名
    central.writeUInt16LE(20, 4)                 // 创建版本
    central.writeUInt16LE(20, 6)                 // 解压版本
    central.writeUInt16LE(0x0800, 8)             // 标志位 UTF-8
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)                 // 扩展字段
    central.writeUInt16LE(0, 32)                 // 注释
    central.writeUInt16LE(0, 34)                 // 磁盘号
    central.writeUInt16LE(0, 36)                 // 内部属性
    central.writeUInt32LE(0, 38)                 // 外部属性
    central.writeUInt32LE(offset, 42)            // 本地头偏移
    nameBytes.copy(central, 46)
    centralParts.push(central)

    offset += local.length + payload.length
  }

  const centralDir = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)               // 结尾记录签名
  end.writeUInt16LE(0, 4)                        // 磁盘号
  end.writeUInt16LE(0, 6)                        // 中央目录起始磁盘
  end.writeUInt16LE(entries.length, 8)           // 本条磁盘条目数
  end.writeUInt16LE(entries.length, 10)          // 总条目数
  end.writeUInt32LE(centralDir.length, 12)       // 中央目录大小
  end.writeUInt32LE(offset, 16)                  // 中央目录偏移
  end.writeUInt16LE(0, 20)                       // 注释长度

  return Buffer.concat([...localParts, centralDir, end])
}

/**
 * 生成 Excel（.xlsx）。
 *
 * ## 全部按**文本**导出
 *
 * 需求：所有字段都是文本类型。这样：
 *   • 身份证号 18 位不会被 Excel 转成科学计数（否则后三位变 000）
 *   • 学号 `0123` 的前导 0 不会丢
 *   • 电话不会被当成数字
 *
 * 实现见 `xlsx.ts` —— 单元格用 `t="inlineStr"`。
 *
 * ## 字段可选
 *
 * `keys` 传了哪些字段就只导哪些列。
 *
 * ## 列顺序必须和**导入模板**一致（需求）
 *
 * 老师拿导出的表当导入模板用，两边列不一样就没法操作。
 * 所以这里用 `TEMPLATE_COLUMN_ORDER`（教务处清单顺序）而不是
 * `STUDENT_FIELDS`（前端录入表单的历史顺序）。
 *
 * 另外地址字段在模板里是**拆开**的（籍贯省/市/区），这里也要拆 ——
 * 数据库里存的是一列「新疆维吾尔自治区/石河子市/东城街道」。
 */
export function buildXlsx(
  rows: readonly LocalStudentRecord[],
  keys?: readonly string[],
): Buffer {
  /* 选了哪些字段（keys 为空 = 全选） */
  const wanted = keys === undefined || keys.length === 0
    ? TEMPLATE_COLUMN_ORDER
    : TEMPLATE_COLUMN_ORDER.filter(key => keys.includes(key))

  /*
   * 把字段展开成**列**：地址字段拆成 3~4 列，
   * 和 `shzgc-server/app/import_template.py` 的 `plan_columns()` 一致。
   */
  const columns: { header: string; key: string; regionPart?: RegionPart }[] = []
  for (const key of wanted) {
    const split = REGION_SPLIT[key]
    if (split === undefined) {
      const field = STUDENT_FIELD_BY_KEY.get(key)
      if (field === undefined) continue
      columns.push({ header: field.label, key })
      continue
    }
    for (const suffix of ['省', '市', '区'] as const) {
      columns.push({
        header: `${split.title}${suffix}`,
        key,
        regionPart: suffix === '省' ? 'province' : suffix === '市' ? 'city' : 'district',
      })
    }
    if (split.detail) {
      columns.push({
        header: `${split.title}（详细）`,
        key,
        regionPart: 'detail',
      })
    }
  }

  const header = columns.map(column => column.header)
  const body = rows.map(row => columns.map(column => {
    /* 地址列：把「省/市/区/详细」拆出来 */
    if (column.regionPart !== undefined) {
      const parts = String(row[column.key as keyof LocalStudentRecord] ?? '').split('/')
      const index = column.regionPart === 'province' ? 0
        : column.regionPart === 'city' ? 1
          : column.regionPart === 'district' ? 2
            : 3
      return (parts[index] ?? '').trim()
    }
    const value = row[column.key as keyof LocalStudentRecord]
    return typeof value === 'string' ? value : ''
  }))

  const parts = buildXlsxParts({
    name: '学生数据',
    header,
    rows: body,
  })

  return buildZip(parts)
}

/** 导出结果：zip 内容 + 统计。 */
export type ExportResult = {
  zip: Buffer
  /** CSV 行数（不含表头）。 */
  students: number
  /** 成功打包的照片数。 */
  photos: number
  /** 记录里提到但磁盘上没有的照片数。 */
  missingPhotos: number
}

/**
 * 打包导出。
 *
 * 照片缺失**不报错**：数据里有路径但文件被删了是常见情况
 *（换机器、手工清理过），这时跳过并在结果里计数，
 * 让用户知道有几张没带上，而不是整个导出失败。
 *
 * `keys`：只导这些字段（导出对话框选的）。不传则全部。
 * 选了「个人照片」才打包 photos\ 目录 —— 没选就没必要带上几 MB 图片。
 */
export function exportStudents(
  rows: readonly LocalStudentRecord[],
  keys?: readonly string[],
): ExportResult {
  const entries: ZipEntry[] = []
  entries.push({ name: '学生数据.xlsx', data: buildXlsx(rows, keys) })

  /*
   * **全量导出时总是打包照片**（需求：「要有个 photo 文件夹存放图片」）。
   *
   * 注意：`photo` 已经不在模板列里了（模板 84 列没有照片列），
   * 所以不能像以前那样判断 `keys.includes('photo')` —— 那个永远为 false，
   * 照片会被整个漏掉（踩过）。
   *
   * 现在：**总是打包照片** —— 照片是附件，和选了哪些列无关。
   */
  let photos = 0
  let missingPhotos = 0
  const seen = new Set<string>()

  for (const row of rows) {
    const relative = (row.photo ?? '').trim()
    if (relative === '') continue
    // 同一张照片被多条记录引用时只打一次
    if (seen.has(relative)) continue
    seen.add(relative)

    const name = basename(relative)
    const full = join(photoDir(), name)
    if (!existsSync(full)) { missingPhotos += 1; continue }
    try {
      entries.push({ name: `photos/${name}`, data: readFileSync(full) })
      photos += 1
    } catch {
      missingPhotos += 1
    }
  }

  return { zip: buildZip(entries), students: rows.length, photos, missingPhotos }
}
