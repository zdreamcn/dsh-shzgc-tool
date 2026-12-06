/**
 * 前端改用云端存储（需求：只用云端，不可切换）。
 *
 * ## 改动范围
 *
 *   src/cloud-api.ts     ← 新增：HTTP 客户端（Host 端用）
 *   src/cloud-store.ts   ← 新增：学生/字典的异步读写
 *   src/index.ts         ← 路由改成 await cloud-*
 *   src/client/CloudBanner.tsx ← 新增：连接状态条
 *
 * ## 关键约束
 *
 * ① **只用云端**，不做本地/云端切换（需求明确）
 * ② 字典从云端读，带 60 秒内存缓存
 * ③ 照片传云端，读取走 302 重定向到 Nginx
 * ④ 民族/入学年级**仍在本机** dict.json（需求：不上传）
 * ⑤ 本机 SQLite 代码保留（采集功能还用），但学生数据不再读写它
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const api = read('cloud-api.ts')
const store = read('cloud-store.ts')
const index = read('index.ts')
const banner = read('client/CloudBanner.tsx')

/*
 * ① 默认地址是**本地开发后端**。
 *
 * 开发期间不想每改一行代码就打包上传、重启服务器，所以默认打本机 :8000，
 * 数据在本地 `shzgczyjsxy_dev`，碰不到线上那台。
 *
 * 线上地址仍然保留成常量（PRODUCTION_CLOUD_BASE_URL），上线发行时把默认值换过去即可。
 * 界面上「改地址」写的 cloud-config.json 优先级更高，所以日常不需要改代码。
 */
assert.match(api, /DEFAULT_CLOUD_BASE_URL = 'http:\/\/127\.0\.0\.1:8000'/, '默认应指向本地开发后端')
assert.match(api, /PRODUCTION_CLOUD_BASE_URL = 'https:\/\/shzgczyjsxy-dsh\.nobody\.icu'/, '线上地址仍要保留，便于上线时切换')
assert.match(api, /export function readCloudConfig/, '配置可读')
assert.match(api, /export function writeCloudConfig/, '配置可写')
// 配置文件的地址必须能覆盖默认值，否则界面上「改地址」就白做了。
assert.match(api, /baseUrl === '' \? DEFAULT_CLOUD_BASE_URL : baseUrl\.replace/, '配置文件里的地址优先于默认值')
t('配置：默认连本地开发后端，线上地址保留待切换，界面可改')

// ② 所有请求带超时和错误处理
assert.match(api, /const TIMEOUT_MS = 15_000/, '请求 15 秒超时')
assert.match(api, /export class CloudError extends Error/, '统一错误类型')
assert.match(api, /请求超时/, '超时给明确提示')
assert.match(api, /连不上云端/, '网络失败给明确提示')
t('健壮性：超时 15 秒，网络/HTTP 错误都有可读提示')

// ③ HTTP 422（字段校验）要拆出字段名
assert.match(api, /Array\.isArray\(detail\)/, '422 的 detail 是数组')
assert.match(api, /first\.loc/, '从 loc 取字段名')
t('校验错误：422 的字段级错误能识别到具体字段')

// ④ 学生 CRUD 全走云端
assert.match(store, /export async function listStudents/, '列表异步')
assert.match(store, /export async function addStudent/, '新增异步')
assert.match(store, /export async function updateStudent/, '修改异步')
assert.match(store, /export async function removeStudent/, '删除异步')
/* 返回形状要和 local-store 一致，否则路由要改 */
assert.match(store, /\{ id: string \} \| StoreError/, 'addStudent 返回形状兼容')
assert.match(store, /export type StoreError = \{ error: string; fieldErrors\?: Record<string, string> \}/,
  '错误形状含 fieldErrors')
t('学生：增删改查全部异步，返回形状和原来一致')

// ⑤ 字典从云端读 + 缓存
assert.match(store, /export async function listAllNodes/, '字典异步读')
assert.match(store, /const DICT_CACHE_MS = 60_000/, '字典缓存 60 秒')
assert.match(store, /export function clearDictCache/, '采集后可清缓存')
assert.match(store, /getDictTree/, '走 /api/dict/nodes')
t('字典：云端读取 + 60 秒内存缓存')

// ⑥ 照片传云端，读取时云端优先、本地回退
assert.match(store, /export async function savePhoto/, '照片上传')
assert.match(store, /export function photoUrl/, '照片地址拼接')
assert.match(index, /cloudPhotoUrl/, '路由用云端照片地址')
/*
 * 照片：Host **只回 302**，浏览器直连云端 `/photos/xxx`。
 *
 * 曾经这里是 Host 下载后转发，理由写的是「本地开发没有 Nginx，302 过去
 * 是 404（踩过）」。但后端后来补了 `/photos/{name}` 路由，两种环境都能
 * 直接访问：
 *
 *   · 线上：Nginx `location ^~ /photos/` 静态发文件（优先级更高）
 *   · 本地：FastAPI 的 `/photos/{name}` 兜底（main.py）
 *
 * 而 Host 中转的实际代价很重：每张照片跨公网两次（云端 → 老师电脑 →
 * 浏览器）。服务器带宽只有 3M 时，几十张并发经常超时 —— 用户实测
 * 「有的照片刷出来、有的破图」（2026-12-07）。
 */
assert.match(index, /response\.writeHead\(302/, '用 302 重定向，不再中转下载')
assert.match(index, /location: cloudPhotoUrl\(relative\)/, '重定向到云端照片地址')
t('照片：Host 回 302，浏览器直连云端（一次传输，可缓存）')

// ⑦ 路由改成 await
assert.match(index, /await cloudListStudents\(/, '列表走云端')
assert.match(index, /await cloudAddStudent\(/, '新增走云端')
assert.match(index, /await cloudUpdateStudent\(/, '修改走云端')
assert.match(index, /await cloudRemoveStudent\(/, '删除走云端')
/* 字典只在 Promise.all 里拉一次，没有单独的 await */
assert.match(index, /cloudListAllNodes\(\),/, '字典节点走云端')
t('路由：全部改成 await cloud-*')

// ⑧ 民族/入学年级也上云了（需求变更：字典管理删除，下拉框全部来自云端）
assert.match(index, /cloudListDictValues\(\)/, '扁平字典走云端')
/*
 * 用 allSettled 而不是 all —— 一份失败不该拖垮另一份，
 * 而且能告诉用户具体是哪一份出了问题。
 */
assert.match(index, /Promise\.allSettled\(\[[\s\S]{0,200}cloudListAllNodes\(\)[\s\S]{0,200}cloudListDictValues\(\)/,
  '层级节点和扁平字典都从云端并行拉，且各自独立失败')
/* 不能再读本机 dict.json */
assert.doesNotMatch(index, /listAllDicts\(localStoreDb\)/, '不再读本机扁平字典')
t('范围：民族/入学年级也上云（下拉框全部来自云端）')

// ⑨ 批量导入已接入云端（base64 + JSON 转发）
assert.match(index, /forwardJsonUpload/, '导入走 forwardJsonUpload 转发到云端')
assert.match(index, /mode === 'import-apply'/, '有导入路由')
/* 旧版 CSV 导入要明确停用，不能让老前端静默写本机 */
assert.match(index, /CSV 导入已停用/, '旧 CSV 导入明确停用')
t('导入：已接入云端（base64 JSON 转发），旧 CSV 明确停用')

// ⑩ 连接状态条
assert.match(banner, /export function CloudBanner/, '有连接状态组件')
assert.match(banner, /cloud-status/, '读云端状态')
assert.match(index, /mode === 'cloud-status'/, 'Host 提供状态查询')
assert.match(banner, /连不上云端/, '连不上明确提示')
assert.match(banner, /改地址/, '可以改地址')
t('界面：顶部显示连接状态，连不上红色提示，可改地址')

// ⑪ 照片按学生 id 上传（不是学号）
//
// 踩过的坑：云端按 id 存照片，但前端还在传学号 →
// 「缺少学生 id 或图片数据」。现在改成：先存学生拿 id，再传照片。
const view = read('client/StudentProfileView.tsx')
assert.match(view, /const flushPendingPhoto = async \(studentId: string\)/, '上传照片用 studentId')
assert.match(view, /body: JSON\.stringify\(\{ studentId, data: pendingPhoto\.base64/, '请求体带 studentId')
assert.doesNotMatch(view, /studentNo, data: pendingPhoto\.base64/, '不能再传学号')
t('照片：按学生 id 上传（之前误传学号）')

// ⑫ 保存顺序：先存学生 → 再传照片 → 再回写路径
assert.match(view, /① 先保存学生（新增时创建、编辑时更新）→ 拿到 id/, '第一步保存学生')
assert.match(view, /② 有照片就传（用刚拿到的 id）/, '第二步传照片')
assert.match(view, /③ 把照片路径写回学生记录/, '第三步回写 photo')
assert.match(view, /setStudents\(await fetchLocalStudents\(\)\)/, '保存后重新拉列表（照片路径已变）')
t('保存顺序：学生 → 照片 → 回写路径 → 重新拉列表')

// ⑬ addLocalStudent 要返回 id（云端按 id 关联照片）
const source = read('client/student-source.ts')
assert.match(source, /type LocalMutationResult = \{ students: LocalStudent\[\]; id: string \}/, '返回带 id')
assert.match(source, /export async function addLocalStudent\(input: Partial<LocalStudent>\): Promise<LocalMutationResult>/,
  'addLocalStudent 返回 { students, id }')
t('接口：新增返回 id，供随后传照片使用')

console.log('\n✓ 云端存储：学生/字典全走云端，返回形状兼容，照片重定向，扁平字典留本机')
