/**
 * 宿舍管理的约定。
 *
 * 核心设计：**不另建「宿舍」表** —— 宿舍是学生的属性（`dorm_building` /
 * `dorm_room`），换宿舍就是改这两个字段，学生资料那边永远一致。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const backend = (path: string): string =>
  readFileSync(new URL(`../../shzgc-server/app/${path}`, import.meta.url), 'utf8')

const api = backend('api/dormitory.py')
const view = readFileSync(
  new URL('../src/client/DormitoryView.tsx', import.meta.url), 'utf8')
const panel = readFileSync(
  new URL('../src/client/WorkspacePanel.tsx', import.meta.url), 'utf8')

/* ---------------- 一、数据来源 ---------------- */

/*
 * 宿舍安排直接读学生表上的字段，不另建表。
 * 换宿舍 = 改 Student.dorm_building / dorm_room，
 * 「小石工云端数据」的学生资料那边立刻就是新的（同一行）。
 */
assert.match(api, /student\.dorm_building/, '宿舍楼读学生字段')
assert.match(api, /student\.dorm_room/, '房间号读学生字段')
assert.doesNotMatch(api, /class Dorm|dorm_table|Dormitory\(/, '不另建宿舍表')
t('数据来源：宿舍是学生属性，不另建表')

/* ---------------- 二、班级权限 ---------------- */

/*
 * 必须和自己管的班一致 —— 用户要求「必须的」。
 * 查看和修改都套同一个 class_scope_condition。
 */
assert.match(api, /class_scope_condition\(Student\.class_name, user\)/,
  '概览要按班级范围过滤')
assert.match(api, /require_password_changed/, '必须改过初始密码')
// 换宿舍也要过滤（否则能改别人班的学生）
const moveBlock = api.slice(api.indexOf('def move('), api.indexOf('class ExportIn'))
assert.match(moveBlock, /class_scope_condition\(Student\.class_name, user\)/,
  '换宿舍也要按班级范围过滤')
t('权限：查看和修改都只限自己班')

/* ---------------- 三、未分配判断 ---------------- */

/*
 * 宿舍楼或房间号**任一为空**就算未分配（用户确认）。
 * 老师得能看见谁还没安排，而不是被悄悄塞进某个宿舍。
 */
assert.match(api, /def _is_unassigned/, '要有未分配判断')
/*
 * 两种情况都算未分配（用户确认过）：
 *   ① 任一为空
 *   ② 存的是字典里的特殊值「未分配」
 * 对使用者来说这两种是一回事 —— 都是"还没安排"。
 */
assert.match(api, /if building == '' or room == '':\s*\n\s*return True/,
  '任一为空就算未分配')
assert.match(api, /return building == UNASSIGNED_LABEL or room == UNASSIGNED_LABEL/,
  '存成「未分配」字符串的也算')
assert.match(api, /unassigned/, '返回里要带未分配分组')
t('未分配：任一为空，或存的是字典里的「未分配」')

/* ---------------- 四、按班级分组 ---------------- */

/*
 * 一个宿舍里可能住不同班的学生，要按班级分类显示（用户要求）。
 * 服务端直接给出 building → room → class 三层结构，前端只管渲染。
 */
assert.match(api, /'classes': \[/, '房间内要按班级分组')
assert.match(api, /'className': class_name,/, '分组带班级名')
assert.match(api, /'students': \[_brief\(item\) for item in groups\[class_name\]\]/,
  '分组里带学生列表')
t('分组：宿舍楼 → 房间 → 班级 → 学生（服务端分好）')

/* ---------------- 五、换宿舍只改两个字段 ---------------- */

/*
 * 用户确认：只改宿舍楼和房间号，床号和住宿费不动。
 */
assert.match(moveBlock, /student\.dorm_building = building/, '改宿舍楼')
assert.match(moveBlock, /student\.dorm_room = room/, '改房间号')
assert.doesNotMatch(moveBlock, /student\.dorm_fee/, '不能动住宿费')
t('换宿舍：只改宿舍楼 + 房间号（不碰住宿费和床号）')

/* 越权的学生跳过而不是整批失败（界面刷新慢时可能勾到旧数据） */
assert.match(moveBlock, /skipped/, '越权的学生要报在 skipped 里')
t('换宿舍：越权的跳过并报出来，不让整批失败')

/* ---------------- 六、导出 ---------------- */

/*
 * 导出的是**学校的 Word 模板**，不是自制的 Excel。
 *
 * 门牌要贴在宿舍门上，版式是学校定好的（A4 横向、照片格 + 姓名职务电话），
 * 用户要求「所有宿舍合成一个 word」，打印一次、剪开贴。
 *
 * 按人数自动选模板：≤6 人用（6人）.docx，>6 人用（8人）.docx（用户确认）。
 */
/*
 * 门牌生成已经搬到插件（`src/doorplate.ts`）—— 老师电脑上不能有 Python，
 * 而填模板是纯文件操作。原来走后端 `app/doorplate.py`（已删除）。
 */
const doorplate = readFileSync(
  new URL('../src/doorplate.ts', import.meta.url), 'utf8')
/* OOXML 的底层操作（分支分组、清空括号）在这两个文件里 */
const ooxml = readFileSync(
  new URL('../src/ooxml.ts', import.meta.url), 'utf8')
/*
 * 门牌导出已经从 dormitory.py 里移走了（路由 /export 已删除）——
 * 现在由插件本地生成，走 POST /dormitory/export-docx。
 * 后端这边不该再有门牌相关的代码。
 */
assert.doesNotMatch(api, /build_doorplates|宿舍门牌/, '后端不再生成门牌（已搬到插件）')
assert.match(doorplate, /学生宿舍门牌（6人）\.docx/, '要有 6 人模板')
assert.match(doorplate, /学生宿舍门牌（8人）\.docx/, '要有 8 人模板')
assert.match(doorplate, /count <= 6 \? 6 : 8/, '按人数选模板：≤6 用 6 人版，>6 用 8 人版')

/*
 * ⚠️ WPS 的 `mc:AlternateContent` 陷阱：
 * 标题行是文本框，Choice 和 Fallback 各存一份**内容相同**的文字。
 * 直接 iter(w:t) 会把两份拼一起 —— 渲染出来变两行标题（踩过多次）。
 * 必须按分支分组处理。
 */
assert.match(ooxml, /export function branchGroups/, '要按 Choice/Fallback 分组处理文字')
assert.match(doorplate, /AlternateContent/, '要说明 AlternateContent 的处理')

/* 空班级要把整个括号去掉（用户要求），不能留 `（）` */
assert.match(ooxml, /export function collapseEmptyBrackets/, '要去掉残留的空括号')
assert.match(ooxml, /collapseAcrossRuns/, '要跨 run 清空括号（括号和占位符常在不同 run 里）')
t('导出：用学校 Word 模板（按人数选 6/8 人版），空括号去掉')

/* ---------------- 六·二、辅导员电话（导出时弹窗填） ---------------- */

/*
 * 用户要求：导出时弹窗让老师填辅导员电话。
 * **不保存** —— 每次导出重填（用户确认）。
 */
assert.match(api, /counselorPhones: dict\[str, str\]/, '导出接口要接收辅导员电话')
assert.match(api, /@router\.get\('\/counselors'\)/, '要能列出需要填电话的班级')
assert.match(api, /'className': name, 'counselor': by_class\[name\]/, '返回班级 + 辅导员姓名')
t('辅导员电话：导出时前端弹窗填，不落库')

/* ---------------- 七、前端 ---------------- */

assert.match(panel, /tab\.id === 'dormitory'/, '工作台要点到宿舍管理页面')
assert.match(panel, /<DormitoryView/, '渲染宿舍管理组件')

// 折叠树
assert.match(view, /data-dcu-dorm-toggle=/, '要能折叠展开')
assert.match(view, /data-dcu-dorm-building-node=/, '按宿舍楼分组')
assert.match(view, /data-dcu-dorm-room-node=/, '按房间分组')
assert.match(view, /data-dcu-dorm-unassigned=""/, '未分配宿舍单独一组')

// 筛选
assert.match(view, /data-dcu-dorm-building=""/, '按宿舍楼筛选')
assert.match(view, /data-dcu-dorm-class=""/, '按班级筛选')
assert.match(view, /data-dcu-dorm-name=""/, '按姓名/学号筛选')

// 导出按钮文案
assert.match(view, /dorm\.exportDoorplate/, '导出按钮叫「导出宿舍门牌」')
t('前端：折叠树 + 三级筛选 + 导出宿舍门牌')

/* ---------------- 八、换宿舍弹窗 ---------------- */

assert.match(view, /data-dcu-dorm-movedialog=""/, '要有换宿舍弹窗')
assert.match(view, /ids, building: targetBuilding, room: targetRoom/, '提交 ids + 楼 + 房间')

/*
 * 房间号是**下拉，只能从字典里选**（用户要求：不允许手输）。
 *
 * 但字典里有 911 个房间（4号公寓就 178 间），全铺在一个下拉里没法找 ——
 * 所以按选中的宿舍楼过滤，只列该楼下的房间。
 */
assert.match(view, /if \(node\.kind !== 'dormRoom'\) continue/, '房间候选来自字典 dormRoom 节点')
assert.match(view, /roomsByBuilding/, '要按宿舍楼把房间分好组')
assert.match(view, /const roomOptions = roomsByBuilding\.get\(building\) \?\? \[\]/,
  '只列当前宿舍楼下的房间')
assert.match(view, /data-dcu-dorm-moveroom=""/, '房间号要能选')

// 必须是 select，不能是 input（用户明确要求只能从列表里选）
const moveRoomBlock = view.slice(
  view.indexOf('data-dcu-dorm-moveroom=""') - 300,
  view.indexOf('data-dcu-dorm-moveroom=""') + 100,
)
assert.match(moveRoomBlock, /<select/, '房间号要用原生下拉')
assert.doesNotMatch(view, /knownRooms/, '手输候选列表已移除')

// 换楼要清掉已选房间，否则留下「5号公寓 / 4号公寓的331室」这种组合
assert.match(view, /setBuilding\(event\.target\.value\)\s*\n\s*setRoom\(''\)/,
  '换宿舍楼时要清空已选房间')

// 提交前再守一道：房间必须在当前楼的列表里
assert.match(view, /if \(!roomOptions\.includes\(targetRoom\)\)/,
  '提交前要校验房间在列表里')
t('换宿舍：房间号只能从下拉选（按楼过滤 + 提交前校验）')

/* ---------------- 九、点整行勾选 ---------------- */

/*
 * 和在校证明一样：整行可点，但拖选文字时不误触。
 */
assert.match(view, /const DRAG_THRESHOLD = 5/, '要有拖动阈值')
assert.match(view, /if \(moved\) return/, '拖动（选文字）时不触发勾选')
t('交互：点整行勾选，拖选文字不误触')
/* ---------------- 十、换宿舍必须留痕 ---------------- */

/*
 * 踩过的坑：写测试时直接改库，先记 id、恢复时**硬编码了房间号**，
 * 把两个学生的原房间覆盖没了 —— 事后查遍数据库和 audit_log 都找不回来
 * （因为当时 move 接口根本没写日志）。
 *
 * 所以换宿舍必须记 before/after，改错了能照着恢复。
 */
assert.match(api, /from \.\.audit import write_audit/, '要引入审计写入')
assert.match(api, /action='dorm\.move'/, '动作名 dorm.move')
assert.match(api, /'from': before,/, '日志里要带原值')
assert.match(api, /'to': after,/, '日志里要带新值')
assert.match(api, /if before == after:\s*\n\s*continue/, '没变化的不记日志')
t('换宿舍留痕：审计日志带 before/after，改错能恢复')
/* ---------------- 十一、「未分配」是字典里的真实值 ---------------- */

/*
 * 需求：宿舍楼、宿舍号都加一个「未分配」，在**下拉列表第一个**。
 *
 * 为什么需要：老师给新生建档案时常常还不知道住哪 ——
 * 没有这个值就只能瞎填一个房间，或者干脆卡住不填。
 *
 * 三处都要有这个值（都是读同一份字典）：
 *   · 新增/编辑学生的宿舍楼下拉
 *   · 导入模板的宿舍楼下拉
 *   · 导出（未分配的学生两列都写「未分配」）
 */
assert.match(api, /UNASSIGNED_LABEL = '未分配'/, '要有「未分配」这个常量')
assert.match(api, /return building == UNASSIGNED_LABEL or room == UNASSIGNED_LABEL/,
  '存成字符串「未分配」的也要算未分配')
/*
 * 导出（门牌）时未分配的学生**直接跳过** ——
 * 「未分配」不是一间真实的宿舍，没有门牌可贴。
 */
/*
 * 门牌导出已经从后端搬到插件（`src/doorplate.ts`）。
 * 未分配的宿舍在插件侧就被过滤掉了 —— 见 `roomsFromStudents()`
 * 里「楼或房间为空的学生跳过」那段。
 */
assert.match(doorplate, /if \(building === '' \|\| room === ''\) continue/,
  '门牌生成要跳过没分宿舍的学生')
// （已搬到插件）

/*
 * 「未分配」不能混进正常宿舍树 ——
 * 前端按「宿舍楼 → 房间」渲染，出现一个叫「未分配」的楼会很怪。
 */
const overviewBlock = api.slice(api.indexOf('def overview('), api.indexOf('class MoveIn'))
assert.match(overviewBlock, /if _is_unassigned\(student\):/,
  '概览里要先把未分配的学生摘出去')

/* 前端：宿舍楼选「未分配」时自动填宿舍号（用户要求省一步） */
const form = readFileSync(
  new URL('../src/client/StudentFormPanel.tsx', import.meta.url), 'utf8')
assert.match(form, /if \(field\.key === 'dormBuilding' && next\.trim\(\) === '未分配'\)/,
  '选「未分配」宿舍楼时要自动填宿舍号')
assert.match(form, /onChange\('dormRoom', '未分配'\)/, '自动填成「未分配」')
// 必须放在通用清除之后，否则会被清掉
const buildingAssign = form.indexOf("onChange('dormRoom', '未分配')")
const clearDependents = form.indexOf('for (const child of DEPENDENTS_OF.get(field.key)')
assert.ok(buildingAssign > clearDependents,
  '自动填要在「清空下级」之后执行，否则刚填就被清掉')
t('「未分配」：字典值 + 宿舍管理归组 + 表单自动填 + 导出')
/* ---------------- 十二、换宿舍弹窗的宿舍楼必须是**完整**列表 ---------------- */

/*
 * 踩过的问题：弹窗里宿舍楼是个空输入框（datalist），
 * 必须打字才冒出选项 —— 老师根本不知道能点。
 *
 * 更重要的是**数据来源不对**：原来用的是 overview 里的楼，
 * 而 overview 只返回"有学生入住"的楼。老师想把学生调到空楼就选不到。
 *
 * 现在：弹窗自己拉一次字典（全部宿舍楼，含「未分配」），
 * 并用原生 select —— 点一下就是完整列表。
 */
assert.match(view, /const \[buildingList, setBuildingList\] = useState<string\[\]>\(buildings\)/,
  '要有独立的宿舍楼列表状态')
assert.match(view, /filter\(node => node\.kind === 'dormBuilding'\)/,
  '宿舍楼列表要从字典取（不是从 overview 的已入住楼）')
assert.match(view, /data-dcu-dorm-movebuilding=""/, '要有宿舍楼选择控件')
// 必须是 select，不是 input + datalist
const moveBuildingBlock = view.slice(
  view.indexOf('data-dcu-dorm-movebuilding=""') - 400,
  view.indexOf('data-dcu-dorm-movebuilding=""') + 100,
)
assert.match(moveBuildingBlock, /<select/, '宿舍楼要用原生下拉，不能用 datalist')
assert.doesNotMatch(moveBuildingBlock, /list="dcu-dorm-buildings"/, '不要再有 datalist')
t('换宿舍弹窗：宿舍楼是完整下拉（含空楼和「未分配」）')
/* ---------------- 十三、男女不能混住 + 超员标红 ---------------- */

/*
 * 需求（用户）：
 *   ① 男女不能在同一个宿舍，换宿舍时弹窗报错
 *   ② 读取数据时如果在同一个宿舍（历史脏数据），那个宿舍标红
 *   ③ 宿舍人数超过上限，宿舍名标红
 *
 * 三条都不能只做前端 —— 前端只是显示，真正的拦截必须在后端，
 * 否则有人直接调接口就绕过去了。
 */
assert.match(api, /def _check_gender_conflict/, '要有男女混住校验')
assert.match(api, /_check_gender_conflict\(db, building, room, students, user\)/,
  '换宿舍时必须调这个校验')

/*
 * **减少人数不受限制**（用户确认）——
 * 否则一个已经混住的宿舍永远清理不掉：想把人调走也被拦。
 *
 * 实现方式：算现有住户性别时**排除本次要调入的人**。
 * 只往外调（这批人不进这间房）时，incoming_genders 为空，
 * 函数直接 return，不拦。
 */
assert.match(api, /if not resident_genders or not incoming_genders:\s*\n\s*return/,
  '没住户或没性别信息时不拦（保证"只往外调"能通过）')
assert.match(api, /if item\.id not in moving_ids and item\.gender\.strip\(\) != ''/,
  '算现有性别时要排除本次调入的人（自己不该算住户）')

/* 超员：人数 > 容量，等于不算 */
assert.match(api, /'overCapacity': room_total > capacity/, '超员判断：人数 > 容量')
assert.match(api, /'isMixed': is_mixed/, '要返回混住标记')
assert.match(api, /is_mixed = '男' in genders and '女' in genders/, '混住判断：同时出现男女')

/* 容量：每个房间单独设，未设按默认 6 人 */
assert.match(api, /capacities\.get\(\(building, room\), DEFAULT_CAPACITY\)/,
  '没设过容量的房间按默认值')
const models = backend('models_sql.py')
assert.match(models, /DEFAULT_CAPACITY = 6/, '默认 6 人')
assert.match(models, /class DormCapacity/, '要有容量表')
assert.match(models, /UniqueConstraint\('building', 'room'/, '楼+房间唯一')

/* 改容量只有管理员能改（用户确认） */
const capacityBlock = api.slice(api.indexOf("def set_capacity("))
assert.match(capacityBlock.slice(0, 500), /require_admin/, '改容量要管理员权限')

/* 前端标红 */
assert.match(view, /data-dcu-dorm-mixed=""/, '混住要有标记')
assert.match(view, /data-dcu-dorm-over=""/, '超员要有标记')
assert.match(view, /\.dcu-dorm-roomname\[data-flag=mixed\],\.dcu-dorm-roomname\[data-flag=over\]\{color:#c0362c/,
  '宿舍名要标红')
/* 红色文字 + 图标（用户要求） */
assert.match(view, /⚠ \{t\('dorm\.mixedGender'\)/, '混住提示要带图标')
assert.match(view, /⚠ \{t\('dorm\.overCapacityLabel'\)/, '超员提示要带图标')

/*
 * 筛选不改变混住/超员结论 —— 这几项用后端的值，前端不重算。
 * 否则按班级筛选后只看得到一部分人，重算会得出错误结论。
 */
assert.match(view, /capacity: room\.capacity,/, '容量用后端值')
assert.match(view, /overCapacity: room\.overCapacity,/, '超员用后端值')
assert.match(view, /isMixed: room\.isMixed,/, '混住用后端值')
t('宿舍：男女混住拦截 + 混住/超员标红（红色文字+图标）+ 容量可配')

/* ---------------- 十四、「未分配」不是真实宿舍，不参与混住判断 ---------------- */

/*
 * 踩过的问题：把男生调到「未分配」时，弹窗报
 *   「未分配 未分配 现在是女、男生宿舍，不能把男生调进去」
 *
 * 「未分配」是"还没安排"的占位值，不是一间真实的房子 ——
 * 一堆男女学生都可以是"未分配"，这不叫混住。
 * 把某人调进/调出「未分配」都不该被性别规则拦。
 */
assert.match(api, /if building == UNASSIGNED_LABEL or room == UNASSIGNED_LABEL:\s*\n\s*return/,
  '「未分配」要直接放行，不参与性别判断')
t('「未分配」不算宿舍，不参与男女混住判断')
/* ---------------- 六·三、标题必须分两行 ---------------- */

/*
 * 门牌标题在文本框里是**两个段落**：
 *
 *     <p>4号公寓-329室  大数据高25-1班（6）</p>
 *     <p>辅导员:古丽尼尕尔·阿迪力江 (138...)</p>
 *
 * 模板靠这个分段实现换行（没有 <w:br>）。如果分组时跨了段落，
 * 两段会被合并进第一段 —— 班级和辅导员挤在一行，还会折行（踩过）。
 *
 * 所以 `_branch_groups` 必须**同时按分支和段落切**。
 */
assert.match(ooxml, /splitByParagraph|currentPara/, '要按段落切分')
assert.match(ooxml, /nearestParagraph|currentPara/, '要找到所属的段落')
assert.match(ooxml, /splitByParagraph\(found/,
  '分支里的节点也要按段落再切一次')
t('门牌标题：班级和辅导员分两行（按段落切分，不合并）')
/* ---------------- 六·四、导出前必须选宿舍 ---------------- */

/*
 * 用户要求：「导出的时候，要选择导出哪些宿舍的，而不是一次性全部导出。」
 *
 * ## 实现搬过家
 *
 * 原来后端 `dormitory.py` 的 `/export` 接口里校验 `rooms` 非空。
 * 现在门牌由插件本地生成（`POST /dormitory/export-docx`），
 * 校验也在插件侧 —— 见 `doorplate.ts` 的 `buildDoorplates`。
 */
assert.match(ooxml.length > 0 ? doorplate : doorplate, /rooms\.length === 0|没有要生成的门牌/,
  '空列表要报错，不能导全部')
// 门牌导出已搬到插件，后端不再按宿舍列表筛选 —— 见 doorplate.ts 的 roomsFromStudents()

/*
 * 辅导员电话列表**跟着选中的宿舍变**（用户确认）。
 * `/counselors` 支持 `?building=&room=` 过滤。
 */
assert.match(api, /@router\.get\('\/counselors'\)/,
  '要能列出需要填电话的班级')

/*
 * Host 那条路由**不能**用 registerAccountAdminGet ——
 * 它会丢掉浏览器发来的 query（`?building=&room=`）。
 */
const hostSrc = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const counselorRoute = hostSrc.slice(
  hostSrc.indexOf("'dormitory-counselors'") - 200,
  hostSrc.indexOf("'dormitory-counselors'") + 900,
)
assert.match(counselorRoute, /new URL\(request\.url/, '要读浏览器的查询参数')
assert.match(counselorRoute, /counselors\$\{search\}/, '要拼到上游 URL 上')

/* 前端：弹窗里有宿舍勾选 + 全选（门牌可以批量印，用户确认保留全选） */
assert.match(view, /data-dcu-dorm-exportrooms=""/, '要有宿舍选择区')
assert.match(view, /data-dcu-dorm-exportroom=/, '每个宿舍能勾选')
assert.match(view, /data-dcu-dorm-exportall=""/, '要有全选')
assert.match(view, /dorm\.pickRoomFirst/, '没勾宿舍要提示')
t('导出：先选宿舍（支持全选），辅导员电话跟着选中的宿舍变')
/* ---------------- 六·五、宿舍选择默认全部展开 ---------------- */

/*
 * 用户反馈：弹窗默认折叠，只看到「4号公寓」「5号公寓」两行，
 * 「你说完后，我才知道能点开」—— 根本不知道里面能勾房间号。
 *
 * 所以：**默认全部展开**，一眼看到所有房间号（用户确认 A）。
 * 另外楼名本身也可以点（只靠小三角太不显眼）。
 */
assert.match(view, /if \(expandedInit \|\| buildings\.length === 0\) return/,
  '首次拿到宿舍树时要初始化展开状态')
assert.match(view, /setExpanded\(new Set\(buildings\.map\(item => item\.building\)\)\)/,
  '默认全部展开')
assert.match(view, /data-dcu-dorm-exporttoggle=/, '楼名也能点开/收起')
t('宿舍选择：默认全部展开，楼名可点')
/* ---------------- 六·六、前端必须真的把 rooms 发出去 ---------------- */

/*
 * 踩过的 bug：界面明明勾了 2 间宿舍，点生成却报
 * 「请至少选择一间宿舍再生成门牌」。
 *
 * 原因：`runExport` 的请求体还是旧写法 `{ building, counselorPhones }`，
 * **根本没带 rooms** —— 后端收到空列表就拒了。
 * 界面和请求体不一致，光看代码不容易发现，所以锁一条断言。
 */
/*
 * 导出改成走本地生成（`/dormitory/export-docx`）后，请求体多了
 * `outputDir` 和 `fileName`，但 **rooms 仍然必须有** ——
 * 这是「先选宿舍再导」的核心约束。
 */
assert.match(view, /rooms,\s*\n\s*counselorPhones,/, '导出要发 rooms（选中的宿舍列表）')
assert.match(view, /dormitory\}\/export-docx/, '走本地生成接口')
assert.doesNotMatch(view, /body: JSON\.stringify\(\{[\s\S]{0,80}building: filterBuilding/,
  '不能还发旧的 building 字段')

/* 楼行的样子：⊞/⊟ 图标 + 楼名 + 复选框 + 已选数（用户指定） */
assert.match(view, /open \? '⊟' : '⊞'/, '展开图标用方框加减（⊞/⊟）')
assert.match(view, /const toggleExpand = /, '要有个统一的 toggleExpand')
t('导出：请求体真的带 rooms；楼行用 ⊞/⊟ + 复选框在楼名后')
/* ---------------- 十四、未登录/需改密的提示不能点名"学生资料" ---------------- */

/*
 * 用户截图反馈：没登录时打开「宿舍管理」，提示却是
 * 「请先修改初始密码才能查看**学生资料**」—— 说的不是这个功能。
 *
 * 原因：这两句文案原来写死了"学生资料"，但被三个页面复用
 *（学生资料 / 在校证明 / 宿舍管理）。改成通用说法。
 */
const locales = readFileSync(
  new URL('../src/client/locales.ts', import.meta.url), 'utf8')
assert.match(locales, /'student\.gateNeedLogin': '需要登录小石工账号才能使用这个功能。'/,
  '未登录提示不能点名具体功能')
assert.match(locales, /'student\.gateChangePassword': '请先修改初始密码才能继续/,
  '需改密提示不能点名具体功能')
assert.doesNotMatch(locales, /'student\.gateNeedLogin': '[^']*学生资料/,
  '未登录提示里不能出现「学生资料」')
assert.doesNotMatch(locales, /'student\.gateChangePassword': '[^']*学生资料/,
  '需改密提示里不能出现「学生资料」')

/* 宿舍管理的门禁逻辑本身要对：未登录 → 登录提示；需改密 → 改密提示 */
assert.match(view, /mustChange \? t\('student\.gateChangePassword'\) : t\('student\.gateNeedLogin'\)/,
  '宿舍管理要区分「未登录」和「需改密」')
t('门禁提示：通用说法，不点名具体功能')
/* ---------------- 六·七、班级那串按班数缩字号（方案 2） ---------------- */

/*
 * 用户要求：
 *   · 班级之间**一个空格**
 *   · 房号保持模板原样（28 磅），**只缩班级那部分**
 *   · 1 个班 28 磅（不缩）/ 2 个 23 / 3 个 18 / 4 个及以上 13
 *   · 辅导员固定 24 磅
 */
assert.match(doorplate, /export function classFontSize/, '要有按班数算字号的函数')
assert.match(doorplate, /count <= 1\) return 28/, '1 个班 28 磅')
assert.match(doorplate, /count === 2\) return 23/, '2 个班 23 磅')
assert.match(doorplate, /count === 3\) return 18/, '3 个班 18 磅')
assert.match(doorplate, /return 13/, '4 个及以上 13 磅')
assert.match(doorplate, /\.join\(' '\)/, '班级之间用一个空格')

/*
 * ⚠️ 拆 run 设字号时的两个坑（都踩过）：
 *
 * ① 新 run 必须挂到**文本框内部**的内层 `<w:r>` 后面。
 *    用外层 run（包着 AlternateContent 的大 run）的 addnext，
 *    会把文字插到文本框外面 —— 渲染出来跑到角落还重叠。
 *
 * ② 收集目标时必须只遍历**外层 run**（`findall`），不能用 `iter(w:r)` ——
 *    那会把内层 run 也算进来，同一段文字处理两次，班级部分印两遍。
 */
assert.match(doorplate, /findInnerRun/, '要找内层 run')
assert.match(doorplate, /insertAfter\(paragraph, innerRun/, '插到内层 run 后面')
assert.match(doorplate, /nodeName\(run\) !== 'w:r'\) continue|只遍历外层 run/,
  '只遍历外层 run（用 findall 不用 iter）')
assert.match(doorplate, /attrs\['@_w:val'\] = String\(halfPoints\)/, '已有 sz 就改值')

/* w:rPr 里的元素有固定顺序，sz 必须排在 lang 前面 */
assert.match(doorplate, /splice\(langIndex, 0, created\)/, '新加的 sz 要插到 lang 前面')
t('门牌字号：房号 28 磅不变，班级按班数缩（28/23/18/13），辅导员 24')

console.log('\n✓ 宿舍管理：数据/权限/换宿舍/门牌字号/导出选择/审计/门禁 全部到位')
