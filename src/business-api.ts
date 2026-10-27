export const CODEX_UI_API_BASE = '/api/dsh-codex-ui'

export const CODEX_UI_API_ENDPOINTS = Object.freeze({
  connectors: `${CODEX_UI_API_BASE}/connectors`,
  dependencies: `${CODEX_UI_API_BASE}/dependencies`,
  openInExplorer: `${CODEX_UI_API_BASE}/open-in-explorer`,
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
})
