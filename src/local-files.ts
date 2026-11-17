/**
 * Host 侧的本地文件能力：读插件里的模板、把生成的文件存到老师电脑上。
 *
 * ## 为什么放在 Host 层
 *
 * 这两个操作都是「本机专属」的：
 *   · 模板在插件的 `assets/templates/` 目录里
 *   · 生成的 docx 要存到老师电脑（桌面、下载、或自选目录）
 *
 * 浏览器端（client）做不到这两件事 —— 它只能下载，
 * 没法直接读写任意路径。所以走 Host 的 Node 能力。
 *
 * ## 和「后端」的区别
 *
 * 这里**完全不走网络**。以前生成在校证明要 POST 到服务器、
 * 服务器填完再传回来；现在全程在老师电脑上，秒出。
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

/**
 * 插件根目录（`lib/` 的上一层）。
 *
 * ## 为什么用 `import.meta.url`
 *
 * 这个文件最终编进 `lib/index.mjs`，运行时 `import.meta.url` 指向那个文件。
 * `lib/` 的上一层就是插件根目录 —— 也就是 `assets/`、`locale/` 所在的位置。
 *
 * ⚠️ 这里**可以用** `import.meta.url`，因为 Host 侧是真正的 Node ESM，
 * 不是浏览器 bundle。client 侧用不了（会变成 `require("url")`）。
 */
export function pluginRoot(): string {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')), '..')
}

/** 模板根目录。 */
export function templateDir(root: string): string {
  return path.join(root, 'assets', 'templates')
}

/**
 * 造一个「读模板」的函数。
 *
 * @param root 插件根目录
 * @returns `(分类, 文件名) => 字节`
 */
export function makeTemplateReader(root: string):
(fileGroup: 'certificate' | 'doorplate', fileName: string) => Promise<Uint8Array> {
  const base = templateDir(root)
  return async (fileGroup, fileName) => {
    /*
     * 只允许读模板目录下的文件 —— 防目录穿越（`../../etc/passwd`）。
     *
     * 文件名来自代码常量（`TEMPLATE_FILES`），正常不会出问题，
     * 但多一道校验没坏处。
     */
    if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) {
      throw new Error(`非法的模板文件名：${fileName}`)
    }
    const full = path.join(base, fileGroup, fileName)
    return fsp.readFile(full)
  }
}

/**
 * 选一个「输出目录」。
 *
 * 默认用系统的「下载」目录 —— 老师在浏览器里下载东西都去那儿，
 * 不会找不到。
 */
export function defaultOutputDir(): string {
  const home = os.homedir()
  const candidates = [
    path.join(home, 'Downloads'),
    path.join(home, '下载'),
    path.join(home, 'Desktop'),
    path.join(home, '桌面'),
  ]
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate
    } catch {
      // 不存在就试下一个
    }
  }
  return home
}

/**
 * 把生成的文件写到本地目录。
 *
 * ## 重名怎么办
 *
 * 加 `(1)`、`(2)` 后缀，**不覆盖**已有文件 —— 老师可能刚打印完一份，
 * 又生成一份同名的，覆盖掉会让人以为「没生成成功」。
 *
 * @returns 实际写入的完整路径
 */
export async function writeGeneratedFile(
  directory: string,
  fileName: string,
  data: Uint8Array,
): Promise<string> {
  await fsp.mkdir(directory, { recursive: true })

  // 文件名同样防穿越
  const safeName = path.basename(fileName)
  const ext = path.extname(safeName)
  const stem = safeName.slice(0, safeName.length - ext.length)

  let target = path.join(directory, safeName)
  let index = 1
  while (fs.existsSync(target)) {
    target = path.join(directory, `${stem}(${index})${ext}`)
    index += 1
    // 保险：极端情况下别死循环
    if (index > 999) break
  }

  await fsp.writeFile(target, data)
  return target
}

/**
 * 读一个本地文件（老师选的 Excel）。
 *
 * @returns 字节 + 文件名
 */
export async function readLocalFile(filePath: string): Promise<{ name: string; data: Uint8Array }> {
  const data = await fsp.readFile(filePath)
  return { name: path.basename(filePath), data }
}


/** 地区三级数据的形状（省 → 市 → 区）。 */
export type RegionNode = {
  name: string
  children?: RegionNode[]
}

/**
 * 读插件内置的地区三级数据。
 *
 * ## 为什么从插件读，不让前端传
 *
 * `region-3.json` 有 124 KB（34 个省 + 全部市区）。每生成一次模板就
 * 让前端把这份数据传上来，纯属浪费带宽 —— 插件里本来就有。
 *
 * 文件打包在 `src/data/` 里，tsdown 会把它作为代码内联进 `lib/index.mjs`，
 * 所以运行时直接读常量即可。
 */
export async function readRegionTree(_root: string): Promise<RegionNode[]> {
  const module = await import('./data/region-3.json', { with: { type: 'json' } })
  return (module.default ?? []) as RegionNode[]
}
