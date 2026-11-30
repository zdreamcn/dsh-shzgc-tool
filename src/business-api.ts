export const CODEX_UI_API_BASE = '/api/dsh-codex-ui'

export const CODEX_UI_API_ENDPOINTS = Object.freeze({
  connectors: `${CODEX_UI_API_BASE}/connectors`,
  dependencies: `${CODEX_UI_API_BASE}/dependencies`,
  openInExplorer: `${CODEX_UI_API_BASE}/open-in-explorer`,
  /**
   * 首页导航（学院导航站 nav.nobody.icu）：
   *   GET   读缓存 → { catalog }，没缓存时 catalog 为 null，前端用内置快照
   *   POST  现场抓一次，写缓存后回 → { catalog }
   *
   * 抓取是「一次性」的：老师点了刷新才会跑，平时首屏读的是随包发布的内置快照。
   */
  navLinks: `${CODEX_UI_API_BASE}/nav-links`,
  preferences: `${CODEX_UI_API_BASE}/preferences`,
  sessionMove: `${CODEX_UI_API_BASE}/session-move`,
  /** 教务课表：GET ?xnm=&xqm= */
  timetable: `${CODEX_UI_API_BASE}/timetable`,
  /** 教务可选学年学期：GET */
  timetableTerms: `${CODEX_UI_API_BASE}/timetable-terms`,
  /** 教务登录态：GET 检查（未登录会自动用已存凭据登录）/ POST 用提交的凭据登录 */
  jwSession: `${CODEX_UI_API_BASE}/jw-session`,
  /** 本校账号密码：GET 读取（不回传密码）/ PUT 保存 / DELETE 清除 */
  jwCredentials: `${CODEX_UI_API_BASE}/jw-credentials`,
  /** 班级课表：GET ?xnm=&xqm=&grades=&colleges=&majors=&campuses=&bhId= */
  classTimetable: `${CODEX_UI_API_BASE}/class-timetable`,
  /** 班级课表级联选项：GET ?colleges=&majors= */
  classCascade: `${CODEX_UI_API_BASE}/class-cascade`,
  /** 场地课表：GET ?xnm=&xqm=&campuses=&buildings=&zcd=&cdId= */
  roomTimetable: `${CODEX_UI_API_BASE}/room-timetable`,
  /** 教师课表：GET ?xnm=&xqm=&jgh=（不带 jgh 返回名册与本人） */
  teacherTimetable: `${CODEX_UI_API_BASE}/teacher-timetable`,
  /** 教学设计会话登记：POST { sessionId }，用于强制该会话的教案生成走内置技能 */
  lessonDesignSession: `${CODEX_UI_API_BASE}/lesson-design-session`,
  /** 课表导出 PDF：POST { directory, jobs:[{name,html}] } */
  timetablePdf: `${CODEX_UI_API_BASE}/timetable-pdf`,
  /**
   * 请假审批系统（易班）登录：
   *   GET  查登录状态与已存用户名
   *   POST { action:'captcha' | 'refresh' | 'login' | 'logout', ... }
   */
  yibanLogin: `${CODEX_UI_API_BASE}/yiban-login`,
  /**
   * 请假审批业务（**只读**）：
   *   GET  ?mode=list&pageNum=&pageSize=&筛选…  请假列表
   *   GET  ?mode=detail&id=                    请假详情（含审核历史）
   *   GET  ?mode=dept&parent=                  学院/专业/班级级联
   * 不含任何审核、退回、撤销动作。
   */
  yibanLeave: `${CODEX_UI_API_BASE}/yiban-leave`,
  /**
   * 学生成绩（正方教务 N309003）：
   *   GET ?mode=page&…筛选&pageNum=   查一页
   *   GET ?mode=all&…筛选             拉全量（供统计用，有页数上限）
   *
   * 只读。数据范围就是「当前账号自己带的班」，接口本身如此。
   */
  grades: `${CODEX_UI_API_BASE}/grades`,
  /**
   * 学生资料 —— 「易班采集数据」选项卡（只读，数据来自学校易班学工系统）：
   *   GET ?mode=colleges                        学院
   *   GET ?mode=majors&college=                 专业（按学院）
   *   GET ?mode=classes&major=                  班级（按专业）
   *   GET ?mode=students&college=&major=&className=  一个班的学生（一次全给）
   *   GET ?mode=detail&id=                       单个学生完整资料
   *
   * 需要先登录易班（和「请假审批」共用同一份会话）。
   */
  studentYiban: `${CODEX_UI_API_BASE}/student-yiban`,
  /**
   * 学生资料 —— 「小石工云端数据」选项卡（读写，数据在学校云端服务）：
   *   GET    ?mode=list                                  全部学生
   *   GET    ?mode=fields                                字段定义（界面列用）
   *   POST   ?mode=add        body={…字段}                新增
   *   POST   ?mode=update&id= body={…部分字段}            修改
   *   POST   ?mode=remove&id=                            删除
   *   POST   ?mode=import     body={rows|[,csv]}          批量导入
   *
   * 不依赖教务/易班任何上游接口，学校那两个系统怎么变都不影响这块。
   *
   * **路径仍是 `student-local`**：这是前后端已有的约定，
   * 只改常量名不改路径 —— 改路径要连云端服务一起发版。
   */
  studentCloud: `${CODEX_UI_API_BASE}/student-local`,
  /**
   * 小石工账号（我们自己的用户体系，不是学校系统）：
   *   GET    /status   当前登录状态（**不返回 token**）
   *   POST   /login    { username, password } → token 只给 Host
   *   POST   /logout   退出
   *
   * ## 为什么前端拿不到 token
   *
   * 和教务/易班凭据一个模式：**凭据不出 Host**。
   * token 存在 Host 的 profile 文件里，Host 请求云端时自动加
   * `Authorization: Bearer`。浏览器只问「现在登着谁」。
   */
  xiaoshigongAuth: `${CODEX_UI_API_BASE}/xiaoshigong-auth`,
  /**
   * 账号管理（**管理员专用**）：
   *   GET  /template        下载老师导入模板
   *   POST /import          批量导入老师账号（multipart xlsx）
   *   POST /change-password 老师自己改密码
   *   GET  /list            账号列表（不返回密码 —— 库里是哈希）
   */
  accountAdmin: `${CODEX_UI_API_BASE}/account-admin`,
  /**
   * 在校证明：
   *   GET  /templates  证明类型（学信网未注册学籍 / 在学证明）
   *   POST /generate   按选定的学生生成 PDF
   *   POST /preview    生成前预检（选的人是不是都在自己班里）
   */
  certificates: `${CODEX_UI_API_BASE}/certificates`,
  /**
   * 宿舍管理：
   *   GET  /overview  按宿舍楼 → 房间分组的学生名单（只看自己班的）
   *   POST /move      批量换宿舍（只改宿舍楼 + 房间号）
   *   POST /export    导出宿舍门牌（xlsx）
   */
  dormitory: `${CODEX_UI_API_BASE}/dormitory`,
  /**
   * 腾讯 ima 知识库代理。
   *
   *   POST /wiki/{action}   转发到 ima.qq.com 的 openapi/wiki/v1/{action}
   *
   * ## 为什么要经过 Host
   *
   * `ima.qq.com` 的 OpenAPI 没有 CORS 头，浏览器直接调会被拦。
   *
   * ## 凭证怎么走
   *
   * 老师自己的 Client ID / API Key 存在**浏览器本地**，
   * 每次请求用 `X-Ima-Client-Id` / `X-Ima-Api-Key` 头带给 Host，
   * Host 透传给 ima，**不落库、不写日志**。
   */
  ima: `${CODEX_UI_API_BASE}/ima`,
  /**
   * 腾讯 ima **网页端**接口代理（能直接出答案）。
   *
   *   POST /knowledge-bases   列出知识库
   *   POST /ask               提问
   *
   * 和 `ima`（官方 OpenAPI）的区别：官方接口只能搜文件名，没有问答能力。
   * 登录态存在浏览器本地，通过 `X-Ima-Cookie` 头传上来。
   */
  imaWeb: `${CODEX_UI_API_BASE}/ima-web`,
})
