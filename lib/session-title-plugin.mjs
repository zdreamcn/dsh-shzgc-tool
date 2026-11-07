//#region src/client/locales.ts
const zh = {
	"workspace.addFailed": "无法添加工作区",
	"workspace.add": "添加工作区",
	"workspace.retry": "重试",
	"workspace.chooseAgain": "重新选择",
	"navigation.back": "后退",
	"navigation.forward": "前进",
	"home.resizeInput": "拖动调整输入区宽度",
	"home.projectSearch": "搜索项目",
	"home.projectEmpty": "没有匹配的项目",
	"home.suggestions": "开始一项任务",
	"home.workspace": "请先选择工作区，再选择任务。",
	"home.draft": "已保留当前草稿和附件；清空输入后可填入任务建议。",
	"home.busy": "当前输入正在处理中，请稍后再试。",
	"home.explore": "探索并理解代码",
	"home.build": "构建新功能、应用或工具",
	"home.review": "审查代码并提出修改建议",
	"home.fix": "修复问题和失败",
	"home.explore.task1": "了解项目结构",
	"home.explore.prompt1": "请探索当前工作区的代码，解释项目结构、主要入口和模块之间的关系。",
	"home.explore.task2": "理解一项功能",
	"home.explore.prompt2": "我想了解一项功能的实现。先问我具体是哪项功能，再沿调用关系解释。",
	"home.build.task1": "实现一项新功能",
	"home.build.prompt1": "我想在当前项目中实现一项新功能。先和我确认需求与验收标准，再实施。",
	"home.build.task2": "构建一个小工具",
	"home.build.prompt2": "我想构建一个小工具。先问我目标、输入和输出，再结合当前项目提出方案。",
	"home.review.task1": "评审当前改动",
	"home.review.prompt1": "请评审当前工作区的未提交改动，优先指出真实缺陷、回归风险和缺少的测试；先不要修改。",
	"home.review.task2": "检查代码质量",
	"home.review.prompt2": "请检查当前项目的代码质量，给出有源码依据的改进建议，先评估不改动。",
	"home.fix.task1": "排查一个问题",
	"home.fix.prompt1": "我遇到了一个问题。先问我复现步骤、预期和实际表现，再定位根因并修复。",
	"home.fix.task2": "修复失败的测试",
	"home.fix.prompt2": "请运行当前项目适用的测试，定位失败根因并做最小修复，保留有效的回归覆盖。",
	"settings.title": "设置",
	"settings.back": "返回应用",
	"settings.openDocument": "打开配置文件",
	"settings.advanced": "高级",
	"settings.documentTitle": "配置文件",
	"settings.documentDescription": "在外部编辑器中查看和编辑配置",
	"settings.documentOpen": "打开",
	"settings.documentOpening": "打开中…",
	"settings.developerTools.title": "显示代码工作视图",
	"settings.developerTools.description": "开启后，显示轨迹、本轮代码差异，可选择完整的 Agent 预设切换",
	"settings.developerTools.error": "保存失败，请重试",
	"settings.openDocumentError": "无法打开配置文件",
	"settings.search": "搜索设置…",
	"settings.personal": "个人",
	"settings.integrations": "集成",
	"settings.pluginConfig": "插件管理",
	"settings.records": "技术支持",
	"settings.general": "常规",
	"settings.permissions": "权限",
	"settings.editor": "编辑器",
	"settings.noResults": "没有匹配的设置分类",
	"settings.filterHint": "仅筛选导航，选择分类后切换当前页面。",
	"settings.disconnected": "连接异常",
	"settings.reconnect": "立即重连",
	"settings.connecting": "连接中",
	"settings.recovered": "连接成功",
	"input.historyHint": "↑↓ 翻历史",
	"sidebar.label": "DSH 导航",
	"sidebar.expand": "展开侧边栏",
	"sidebar.collapse": "收缩侧边栏",
	"sidebar.newTask": "新建任务",
	"sidebar.search": "搜索会话",
	"sidebar.mainMenu": "主菜单",
	"sidebar.teacherWork": "教师工作",
	"sidebar.timetable": "学校课表",
	"sidebar.lessonDesign": "教学设计",
	"lessonDesign.title": "教学设计基础信息",
	"lessonDesign.subtitle": "按十五项填写本课程信息，填写内容自动保存在本机。点「生成教学设计」后，内容会带入新会话，由教案技能按学校模板生成教学设计文档。",
	"lessonDesign.group.basic": "基本信息",
	"lessonDesign.group.plan": "课时安排",
	"lessonDesign.group.students": "学情",
	"lessonDesign.group.content": "课程内容",
	"lessonDesign.f.courseName": "课程名称",
	"lessonDesign.f.teacherName": "教师姓名",
	"lessonDesign.f.classes": "授课班级",
	"lessonDesign.f.majors": "授课班级专业",
	"lessonDesign.f.writeDate": "撰写时间",
	"lessonDesign.f.totalWeeks": "教学周数",
	"lessonDesign.f.sessionsPerWeek": "一周上课次数",
	"lessonDesign.f.hoursPerSession": "一次课学时",
	"lessonDesign.f.location": "授课地点",
	"lessonDesign.f.prerequisite": "前驱专业课程",
	"lessonDesign.f.studentLevel": "学生培养层次",
	"lessonDesign.f.studentProfile": "学生情况描述",
	"lessonDesign.f.chapters": "章节与知识点",
	"lessonDesign.f.academicYear": "学年信息",
	"lessonDesign.f.semester": "学期",
	"lessonDesign.h.courseName": "填写课程全称，与教务系统中的名称一致。",
	"lessonDesign.h.teacherName": "填写教师名字全称，与教务系统一致。",
	"lessonDesign.h.classes": "多个班级之间用顿号「、」分隔。",
	"lessonDesign.h.majors": "填写专业全称，多个专业之间用顿号「、」分隔。",
	"lessonDesign.h.writeDate": "可选当天日期，也可指定年月日，例如 2026年09月01日。",
	"lessonDesign.h.totalWeeks": "选常用周数，或选「自行输入」填写实际周数。",
	"lessonDesign.h.sessionsPerWeek": "选常用次数，或选「自行输入」填写实际次数。",
	"lessonDesign.h.hoursPerSession": "选常用学时，或选「自行输入」填写实际学时。",
	"lessonDesign.h.location": "不确定上课地点时可以留空。",
	"lessonDesign.h.prerequisite": "该专业学生已学过的前驱专业课程，可多条列出。",
	"lessonDesign.h.studentLevel": "按该专业学生的实际培养层次选择。",
	"lessonDesign.h.studentProfile": "提示：入学成绩分布在哪个分数区间；民族分布；生源籍贯分布；家庭经济综合情况；入校录取方式是高考、单招还是三校生。",
	"lessonDesign.h.chapters": "列出本学期要讲的各章节或知识点名称，一行一条。",
	"lessonDesign.h.academicYear": "格式为 2026-2027，前后两年必须连续。",
	"lessonDesign.h.semester": "选本学年第一学期或第二学期。",
	"lessonDesign.p.academicYear": "例如 2026-2027",
	"lessonDesign.p.location": "不确定可留空",
	"lessonDesign.choice.today": "当天日期",
	"lessonDesign.choice.custom": "指定年月日",
	"lessonDesign.choice.weeks18": "18 周",
	"lessonDesign.choice.weeks16": "16 周",
	"lessonDesign.choice.weeks12": "12 周",
	"lessonDesign.choice.weeksCustom": "自行输入",
	"lessonDesign.choice.times2": "2 次",
	"lessonDesign.choice.times1": "1 次",
	"lessonDesign.choice.timesCustom": "自行输入",
	"lessonDesign.choice.hours4": "4 学时",
	"lessonDesign.choice.hours2": "2 学时",
	"lessonDesign.choice.hours6": "6 学时",
	"lessonDesign.choice.hoursCustom": "自行输入",
	"lessonDesign.choice.college": "专科",
	"lessonDesign.choice.joint": "3+2 联合培养",
	"lessonDesign.choice.vocational": "职业本科",
	"lessonDesign.choice.term1": "第一学期",
	"lessonDesign.choice.term2": "第二学期",
	"lessonDesign.unit.weeks": "周",
	"lessonDesign.unit.times": "次",
	"lessonDesign.unit.hours": "学时",
	"lessonDesign.totalHours": "合计约 {count} 学时",
	"lessonDesign.submit": "生成教学设计",
	"lessonDesign.submitting": "正在带入新会话…",
	"lessonDesign.reset": "清空重填",
	"lessonDesign.resetDone": "已清空，可重新填写。",
	"lessonDesign.autosave": "填写内容已自动保存到本机",
	"lessonDesign.submitted": "已带入新会话，请在对话中继续。",
	"lessonDesign.errorRequired": "此项必填。",
	"lessonDesign.errorDate": "请填写有效的日期，例如 2026年09月01日。",
	"lessonDesign.errorNumber": "请输入 1 以上的整数。",
	"lessonDesign.errorYear": "请按 2026-2027 的格式填写，且前后两年连续。",
	"lessonDesign.errorFix": "还有必填项没有填好，已定位到第一个问题。",
	"lessonDesign.errorUnavailable": "DSH 对话服务尚未就绪，暂时无法带入新会话。",
	"lessonDesign.prompt.intro": "请使用技能 {skill}（石河子工程职业技术学院教案生成）生成这份课程的教学设计。先加载该技能，再按它的工作流产出 .docx；下面是课程基础信息：",
	"lessonDesign.prompt.line": "- {label}：{value}",
	"lessonDesign.prompt.weeks": "{count} 周",
	"lessonDesign.prompt.times": "每周 {count} 次",
	"lessonDesign.prompt.hours": "每次 {count} 学时",
	"lessonDesign.prompt.outro": "请先确认上述信息是否完整，然后必须加载技能 {skill} 并按其工作流生成完整的教学设计文档（.docx）：用技能自带的 fill_lesson_plan.py 与内置模板填充，不得自行排版或改动模板格式。",
	"workspace.modeConversation": "会话",
	"workspace.modeWorkspace": "工作台",
	"workspace.modeLabel": "内容区域切换",
	"workspace.closeTab": "关闭选项卡",
	"workspace.noTabs": "请从左侧菜单选择一个功能",
	"workspace.tabsLabel": "工作台选项卡",
	"workspace.dragOutHint": "按住拖动可将此页面拖出为浮窗",
	"workspace.dragHandle": "拖动移动窗口，方向键可微调",
	"workspace.closeFloating": "关闭浮窗",
	"workspace.minimizeFloating": "缩回工作台",
	"workspace.resizeHint": "拖动四角或四边可调整窗口大小",
	"workspace.embedUnavailable": "该页面暂不支持内嵌到工作台，请在原位置打开。",
	"timetable.windowTitle": "学校课表",
	"timetable.titleOf": "{name}的课表",
	"timetable.subtitle": "{term} · 共 {count} 门课",
	"timetable.close": "关闭课表",
	"timetable.dragHandle": "拖动窗口，方向键可移动",
	"timetable.gridLabel": "本周课表",
	"timetable.slotHeader": "节次",
	"timetable.slotLabel": "第{slot}节",
	"timetable.yearLabel": "学年",
	"timetable.termLabel": "学期",
	"timetable.reload": "刷新",
	"timetable.export.pdf": "导出 PDF",
	"timetable.export.batch": "批量 PDF",
	"timetable.export.batchTitle": "批量导出{kind}",
	"timetable.export.all": "全部",
	"timetable.export.search": "搜索",
	"timetable.export.searchHint": "输入名称筛选",
	"timetable.export.selectAll": "全选",
	"timetable.export.selected": "已选 {count} 个",
	"timetable.export.noneSelected": "请先勾选要导出的课表。",
	"timetable.export.start": "开始导出",
	"timetable.export.cancel": "取消",
	"timetable.export.close": "关闭",
	"timetable.export.back": "返回",
	"timetable.export.confirm": "继续导出",
	"timetable.export.warn": "将导出 {count} 个课表，可能需要约 {minutes} 分钟。期间请勿关闭页面。",
	"timetable.export.running": "正在导出… {done} / {total}",
	"timetable.export.done": "已导出 {count} 个 PDF。",
	"timetable.export.allFailed": "没有成功导出任何课表。",
	"timetable.export.noData": "没有取到课表数据",
	"timetable.export.empty": "没有符合条件的对象。",
	"timetable.export.printFallback": "未找到 Chrome 或 Edge，已改为打开浏览器打印窗口，请在打印对话框里选择「另存为 PDF」。",
	"timetable.export.self": "本人",
	"timetable.export.resultTitle": "导出完成",
	"timetable.export.resultOne": "课表已导出为 PDF。",
	"timetable.export.resultBatch": "已成功导出 {count} 份 PDF。",
	"timetable.export.resultMore": "共 {count} 个文件，未全部列出。",
	"timetable.export.resultFailed": "{count} 项未能导出：",
	"timetable.export.savedTo": "保存位置",
	"timetable.export.openFolder": "打开所在文件夹",
	"timetable.export.mode": "导出方式",
	"timetable.export.modeMerge": "全部合并成一个 PDF",
	"timetable.export.modeSeparate": "每个单独一个 PDF",
	"timetable.export.oneDone": "已导出到 {path}",
	"timetable.export.failed": "导出失败",
	"timetable.export.groupCollege": "学院",
	"timetable.export.groupCampus": "校区",
	"timetable.export.groupBuilding": "楼宇",
	"timetable.loading": "正在从教务系统读取课表…",
	"timetable.failed": "课表读取失败",
	"timetable.errorTitle": "无法读取课表",
	"timetable.errorFallback": "教务系统暂时无法访问，请稍后重试。",
	"timetable.emptyTitle": "本学期暂无排课",
	"timetable.emptyHint": "{term} 教务系统里没有你的课程安排，可在上方切换学年或学期查看其它学期。",
	"timetable.footer": "共 {count} 门课，数据来自教务系统。",
	"timetable.overflowTitle": "有课程超出课表范围",
	"timetable.overflowHint": "课表固定显示 {max} 节 × 周一至周日；{slots}{days}的课程未在此视图展示，请以教务系统为准。",
	"timetable.overflowSlots": "第 {list} 节",
	"timetable.overflowDays": "与第 {list} 天",
	"school.timetable.tabs": "课表分类",
	"school.timetable.teacher": "教师课表",
	"school.timetable.class": "班级课表",
	"school.timetable.room": "场地课表",
	"school.timetable.grade": "年级",
	"school.timetable.college": "学院",
	"school.timetable.major": "专业",
	"school.timetable.campus": "校区",
	"school.timetable.all": "全部",
	"school.timetable.students": "{count} 人",
	"school.timetable.back": "返回列表",
	"school.timetable.classLoading": "正在读取班级列表…",
	"school.timetable.classCount": "共 {count} 个班级，点击查看课表。",
	"school.timetable.classNone": "没有符合条件的班级",
	"school.timetable.classNoneHint": "换一下学年、学期或年级再试。",
	"school.timetable.classEmpty": "{term} 该班没有排课。",
	"school.timetable.classError": "无法读取班级课表",
	"school.timetable.needLoginHint": "请到「设置 → 本校账号」填写帐号密码后再查看班级课表。",
	"school.timetable.apply": "筛选",
	"school.timetable.dirty": "筛选条件已修改，点「筛选」后生效。",
	"school.timetable.view": "查看",
	"school.timetable.teacherDirty": "条件已修改，点「查看」后生效。",
	"school.timetable.searchPlaceholder": "请输入班级名字",
	"school.timetable.searchClear": "清除搜索",
	"school.timetable.searchNone": "没有匹配的班级",
	"school.timetable.searchNoneHint": "没有班级名包含「{query}」，换个关键词或清空搜索。",
	"school.timetable.classMatched": "匹配 {shown} / 共 {count} 个班级，点击查看课表。",
	"school.timetable.building": "教学楼",
	"school.timetable.seats": "{count} 座",
	"school.timetable.roomLoading": "正在读取场地列表…",
	"school.timetable.roomCount": "共 {count} 个场地，点击查看课表。",
	"school.timetable.roomNone": "没有符合条件的场地",
	"school.timetable.roomNoneHint": "换一下校区、教学楼或学年学期再试。",
	"school.timetable.roomEmpty": "{term} 该场地没有排课。",
	"school.timetable.roomError": "无法读取场地课表",
	"school.timetable.searchRoomPlaceholder": "请输入“场地名称”或“楼宇名称”",
	"school.timetable.week": "周次",
	"school.timetable.weekPlaceholder": "如 3 或 1-3",
	"school.timetable.weekError.format": "周次格式不对，只能填 3 或 1-3 这样的数字。",
	"school.timetable.weekError.range": "周次超出范围，请填 1-30 之间的周次。",
	"school.timetable.weekError.order": "周次区间前后颠倒，请写成 起始-结束（如 1-3）。",
	"school.timetable.teacherLabel": "教师",
	"school.timetable.teacherSelfShort": "我",
	"school.timetable.teacherSearchPlaceholder": "请输入“教师姓名”、“工号”或“学院名称”",
	"school.timetable.teacherScope": "只显示 {term} 有课的老师名单",
	"school.timetable.teacherNoResult": "没有匹配的教师，换个名字或工号试试。",
	"school.timetable.teacherMore": "还有 {count} 位，继续输入缩小范围…",
	"school.timetable.teacherClear": "清空选择",
	"school.timetable.teacherNone": "暂无可选教师",
	"school.timetable.teacherNoneTitle": "没有取到教师名册",
	"school.timetable.teacherNoneHint": "可能是教务账号不是教师工号，或本学期没有排课数据。可到「教务账号」换成教师账号再试。",
	"school.timetable.backToSelf": "看我的课表",
	"school.timetable.needLogin": "请先在「教务账号」里登录本校账号。",
	"jw.dialog.title": "登录教务平台",
	"jw.dialog.desc": "教师工作的功能需要本校教务账号。登录后会记住，之后不必重复输入。",
	"jw.dialog.username": "账号",
	"jw.dialog.password": "密码",
	"jw.dialog.submit": "登录",
	"jw.dialog.submitting": "登录中…",
	"jw.dialog.cancel": "取消",
	"jw.dialog.usernameRequired": "请填写教务账号。",
	"jw.dialog.passwordRequired": "请填写教务密码。",
	"jw.account.nav": "本校账号",
	"jw.account.title": "本校账号密码",
	"jw.account.desc": "教务平台（正方）的账号密码统一在此管理。「教师工作」下的课表等功能共用这份凭据。",
	"jw.account.loading": "正在读取账号配置…",
	"jw.account.configured": "已配置：{user}",
	"jw.account.notConfigured": "尚未配置教务账号，首次使用功能时会提示填写。",
	"jw.account.updatedAt": "更新于 {time}",
	"jw.account.passwordKeep": "留空表示不修改密码",
	"jw.account.save": "保存并验证登录",
	"jw.account.saving": "验证中…",
	"jw.account.clear": "清除凭据",
	"jw.account.saved": "已保存，登录验证通过。",
	"jw.account.cleared": "已清除本地凭据。",
	"jw.account.saveFailed": "保存失败，请稍后重试。",
	"jw.account.backendMissing": "账号服务未启用：插件后端未加载，请重启 DSH 后重试。",
	"jw.account.storageNote": "密码只保存在本机 Profile 目录，不会回传到界面，也不会随会话同步。",
	"sidebar.studentWork": "学生工作",
	"sidebar.studentProfile": "学生资料",
	"sidebar.studentGrade": "学生成绩",
	"sidebar.leaveApproval": "请假审批",
	"sidebar.schoolCertificate": "在校证明",
	"sidebar.dormitory": "宿舍管理",
	"sidebar.classTimetable": "带班课表",
	"sidebar.keyStudent": "重点学生",
	"sidebar.internship": "实习就业",
	"studentWork.building": "该功能正在建设中，后续版本开放。",
	"yiban.title": "登录请假审批系统",
	"yiban.systemName": "请假审批系统（易班）",
	"yiban.username": "用户名",
	"yiban.password": "密码",
	"yiban.captcha": "验证码",
	"yiban.captchaPlaceholder": "请输入图中 4 位字符",
	"yiban.captchaHint": "看不清可点「换一张」",
	"yiban.captchaLoading": "正在获取验证码…",
	"yiban.captchaFailed": "获取验证码失败，请重试。",
	"yiban.refreshCaptcha": "换一张",
	"yiban.remember": "记住密码（存在本机）",
	"yiban.storageHint": "账号密码只保存在本机 DSH Profile 目录，不会上传或同步。",
	"yiban.login": "登录",
	"yiban.loggingIn": "登录中…",
	"yiban.loginOk": "登录成功",
	"yiban.loginFailed": "登录失败，请重试。",
	"yiban.needUsername": "请输入用户名。",
	"yiban.passwordSaved": "已保存密码，留空即可直接用",
	"lightbox.save": "保存到本地",
	"lightbox.saving": "保存中…",
	"lightbox.saveFailed": "保存失败，请稍后再试。",
	"yiban.needPassword": "请输入密码。",
	"yiban.needCaptcha": "请输入验证码。",
	"yiban.statusFailed": "查询登录状态失败。",
	"yiban.openLogin": "登录",
	"yiban.logout": "退出登录",
	"yiban.stateIn": "已登录",
	"yiban.stateOut": "未登录",
	"yiban.stateUnknown": "查询中…",
	"yiban.loggedInAs": "当前登录：{name}",
	"yiban.accountNav": "易班账号",
	"yiban.accountTitle": "易班账号（请假审批）",
	"yiban.accountDesc": "用于登录学校请假审批系统。与教务账号是两套独立凭据，互不影响。",
	"yiban.accountNote": "账号密码只保存在本机 DSH Profile 目录，不会上传或同步；验证码需每次登录时人工输入。",
	"yiban.loginMoved": "账号管理在「设置 → 本校账号 → 易班账号」。",
	"yiban.reviewNote": "可单条审核",
	"yiban.filterStudentNo": "学号",
	"yiban.filterName": "姓名",
	"yiban.filterCollege": "学院",
	"yiban.filterMajor": "专业",
	"yiban.filterClass": "班级",
	"yiban.filterType": "出行类型",
	"yiban.filterStatus": "审核状态",
	"yiban.filterDays": "天数",
	"yiban.filterFifteenDays": "时间范围",
	"yiban.filterAll": "全部",
	"yiban.fifteenNo": "不限时间",
	"yiban.fifteenYes": "仅看15天内",
	"yiban.filterExactHint": "需填完整（精确匹配）",
	"yiban.filterDirty": "条件已改，点「查询」生效",
	"yiban.search": "查询",
	"yiban.reset": "重置",
	"yiban.listLoading": "正在读取请假记录…",
	"yiban.listFailed": "读取请假记录失败",
	"yiban.listEmptyTitle": "没有符合条件的请假记录",
	"yiban.listEmptyHint": "可以放宽筛选条件，或点「重置」看全部。",
	"yiban.colName": "姓名",
	"yiban.colClass": "班级",
	"yiban.colLeaveType": "请假类型",
	"yiban.colStatus": "审核状态",
	"yiban.colTravel": "出行类型",
	"yiban.colCreated": "提交时间",
	"yiban.colAction": "操作",
	"yiban.colReason": "请假原因",
	"yiban.colDestination": "请假去向",
	"yiban.colTimeRange": "请假时间范围",
	"yiban.colAttachment": "附件内容",
	"yiban.viewDetail": "查看",
	"yiban.totalRows": "共 {count} 条",
	"yiban.prevPage": "上一页",
	"yiban.nextPage": "下一页",
	"yiban.firstPage": "第一页",
	"yiban.lastPage": "最后一页",
	"yiban.jumpTo": "跳至",
	"yiban.pageUnit": "页",
	"yiban.jumpGo": "跳转",
	"yiban.pageSize": "每页",
	"yiban.detailTitle": "请假详情",
	"yiban.detailLoading": "正在读取详情…",
	"yiban.detailFailed": "读取请假详情失败。",
	"yiban.attachmentsTitle": "附件",
	"yiban.attachmentsEmpty": "这条请假没有上传附件。",
	"yiban.openOriginal": "在新标签打开原图",
	"yiban.prevImage": "上一张",
	"yiban.nextImage": "下一张",
	"yiban.zoomIn": "放大",
	"yiban.zoomOut": "缩小",
	"yiban.rotateLeft": "向左旋转 90°",
	"yiban.rotateRight": "向右旋转 90°",
	"yiban.resetView": "复位",
	"yiban.attachmentBadge": "📷 图片 ×{count}",
	"yiban.attachmentFilesBadge": "📎 附件 ×{count}",
	"yiban.attachmentBadgeHint": "点击展开查看附件",
	"yiban.attachmentOtherFiles": "另有 {count} 个其它文件",
	"yiban.historyTitle": "审核历史",
	"yiban.historyEmpty": "暂无审核记录。",
	"yiban.historyStep": "环节名称",
	"yiban.historyHandler": "办理人",
	"yiban.historyMemo": "审核内容",
	"yiban.historyStatus": "状态",
	"yiban.historyTime": "操作时间",
	"yiban.actionRevoke": "教师撤销",
	"yiban.reviewTitle": "审核备注",
	"yiban.reviewPass": "同意请假",
	"yiban.reviewReject": "退回",
	"yiban.reviewMemo": "审核备注",
	"yiban.reviewMemoHint": "选填。同意请假时可以不写。",
	"yiban.reviewMemoRequiredHint": "必填。请说明退回原因，学生能看到这条备注。",
	"yiban.reviewMemoRequired": "退回必须填写审核备注。",
	"yiban.reviewFailed": "审核提交失败。",
	"yiban.reviewConfirm": "确认提交",
	"yiban.reviewSubmitting": "提交中…",
	"yiban.reviewCancel": "取消",
	"grades.title": "学生成绩",
	"student.tabYiban": "易班采集数据",
	"student.tabLocal": "小石工云端数据",
	"student.college": "学院",
	"student.major": "专业",
	"student.class": "班级",
	"student.studentNo": "学号",
	"student.name": "姓名",
	"student.idCard": "身份证号",
	"student.exactHint": "精确匹配",
	"student.doSearch": "查询",
	"student.clearSearch": "清除",
	"student.exactResult": "精确查询结果",
	"student.pickUpperFirst": "请先选上一级",
	"student.graduatedClass": "毕业班",
	"student.needConditionTitle": "请补充查询条件",
	"student.needConditionHint": "请至少填写班级、学号、姓名、身份证号中的一个，才能查询。",
	"student.gotIt": "知道了",
	"student.loginYiban": "登录易班",
	"student.pickClassFirst": "选择班级后即可列出该班学生。",
	"student.loadingStudents": "正在加载学生名单…",
	"student.loadingDetail": "正在加载学生详情…",
	"student.countOf": "共 {total} 人，显示 {shown} 人",
	"student.noMatch": "没有匹配的学生。",
	"student.colIndex": "序号",
	"student.colName": "姓名",
	"student.colPhoto": "照片",
	"student.clickPhoto": "点击查看大图",
	"student.colStudentNo": "学号",
	"student.colGender": "性别",
	"student.colNation": "民族",
	"student.colPolitical": "政治面貌",
	"student.colClass": "班级",
	"student.colMajor": "专业",
	"student.colIdCard": "身份证号",
	"student.colPhone": "本人联系电话",
	"student.enriching": "正在补齐照片与详细信息（{done}/{total}），请稍候…",
	"student.prevPage": "上一页",
	"student.nextPage": "下一页",
	"student.pageOf": "第 {page} / {count} 页",
	"student.colAction": "操作",
	"student.viewDetail": "详情",
	"student.detailTitle": "学生详情",
	"student.tabLocalData": "本地资料",
	"student.tabYibanInfo": "易班信息",
	"student.yibanLoading": "正在从易班查找该学生…",
	"student.yibanNotFound": "易班系统中未找到该学生",
	"student.yibanNoCert": "本地无身份证号，无法匹配易班",
	"student.close": "关闭",
	"student.noDetail": "这位学生暂无采集数据。",
	"student.noPhoto": "暂无照片",
	"student.familyMembers": "家庭成员",
	"student.add": "新增",
	"student.import": "导入 CSV",
	"student.reload": "刷新",
	"student.localHint": "数据保存在云端。CSV 表头支持中文（如「姓名,学号,班级」），认不出的列会自动忽略。",
	"student.loadingLocal": "正在加载本地数据…",
	"student.localEmpty": "还没有本地数据，点「新增」或「导入 CSV」开始录入。",
	"student.delete": "删除",
	"student.detail": "详情",
	"student.toggleEdit": "切换编辑状态",
	"student.cancelEdit": "取消编辑",
	"student.toast.editOn": "已切换编辑状态",
	"student.toast.editOff": "已取消编辑",
	"student.toast.saved": "已保存成功",
	"student.toast.saveFailed": "保存失败",
	"student.toast.dirty": "有未保存的改动，再点一次关闭",
	"student.saving": "保存中…",
	"student.doSave": "保存",
	"student.saved": "已保存。",
	"student.removed": "已删除「{name}」。",
	"student.imported": "导入完成：新增 {added} 条，跳过 {skipped} 条。",
	"grades.scopeNote": "仅含我带的班",
	"grades.scopeAllSchool": "全校班级（{count} 个）",
	"grades.scopeOwnClasses": "{role}可见的班（{count} 个）",
	"grades.classUnit": "个班",
	"grades.roleDialogTitle": "选择查询角色",
	"grades.roleDialogHint": "当前账号没有「教师」角色，无法查看全校班级。请选一个角色用于查询，选择会被记住。",
	"grades.filterStudentNo": "学号",
	"grades.filterName": "姓名",
	"grades.filterCourse": "课程名称",
	"grades.filterTeacher": "任课老师",
	"grades.filterTermFrom": "起始学年学期",
	"grades.filterTermTo": "终止学年学期",
	"grades.filterCollege": "学院",
	"grades.filterGrade": "年级",
	"grades.filterMajor": "专业",
	"grades.filterClass": "班级",
	"grades.filterStatusKind": "学籍状态",
	"grades.filterAtSchool": "是否在校",
	"grades.filterStudentKind": "学生类别",
	"grades.requireCollege": "请先选择「学院」。不选的话上游要扫全部数据，很容易超时。",
	"grades.requireGrade": "请先选择「年级」。不选的话上游要扫全部数据，很容易超时。",
	"grades.requireTerm": "请先选择「起始学年学期」和「终止学年学期」。",
	"grades.requireTermFrom": "请先选择「起始学年学期」。",
	"grades.requireTermTo": "请先选择「终止学年学期」。",
	"grades.requireMajor": "请先选择「专业」。",
	"grades.requireClass": "请先选择「班级」。",
	"grades.byPersonHint": "已按学号/姓名查询：校区、学院、年级、专业、班级可以不选。",
	"grades.filterClassBusy": "班级（加载中…）",
	"grades.filterFailing": "只看挂科",
	"grades.filterExactHint": "精确匹配",
	"grades.filterCourseHint": "支持关键字",
	"grades.filterTeacherHint": "支持关键字",
	"grades.search": "查询",
	"grades.reset": "重置",
	"grades.pageSize": "每页",
	"grades.loading": "正在查询成绩…",
	"grades.loadFailed": "成绩查询失败。",
	"grades.preparingRoles": "正在确认账号角色…",
	"grades.needLoginHint": "尚未配置本校教务账号密码，登录后即可查询学生成绩。",
	"grades.preparingFilters": "正在加载筛选条件（校区、学院、年级、专业、班级）…",
	"grades.idleHint": "两种查法：① 选齐校区/学院/年级/专业/班级；② 只填学号或姓名（适合不知道学生在哪个班时）。「只看挂科」默认开启。",
	"grades.narrowHint": "共 {total} 条，当前只显示前 {shown} 条。请加学号、姓名或课程条件缩小范围。",
	"grades.emptyTitle": "没有符合条件的成绩",
	"grades.emptyHint": "换个条件再试，或清空条件查看全部。",
	"grades.colStudentNo": "学号",
	"grades.colName": "姓名",
	"grades.colIdCard": "身份证号",
	"grades.colClass": "班级",
	"grades.colCollege": "学院",
	"grades.colGrade": "年级",
	"grades.colCourse": "课程名称",
	"grades.colFinalScore": "最终成绩",
	"grades.colMakeupScore": "补考成绩",
	"grades.colRetakeScore": "重修成绩",
	"grades.colExamType": "考试性质",
	"grades.colTeacher": "任课教师",
	"grades.colVoided": "是否作废",
	"grades.colYear": "学年",
	"grades.colTerm": "学期",
	"grades.pageInfo": "第 {page} / {total} 页，共 {count} 条",
	"grades.statsTitle": "成绩统计",
	"grades.scope": "统计范围",
	"grades.scopeAll": "全部",
	"grades.scopeYear": "按学年",
	"grades.scopeTerm": "按学期",
	"grades.statsLoad": "加载统计",
	"grades.statsLoading": "统计中…",
	"grades.statsIdle": "点「加载统计」拉取全部数据后计算。",
	"grades.statsNote": "按学生：不及格门数、总分；按班级：及格率、不及格人数。及格线 60 分，等级制成绩不计入。",
	"grades.statsTruncated": "数据量超过上限，统计只基于已拉取的部分。建议加筛选条件。",
	"grades.statsFailed": "统计加载失败。",
	"grades.statsByStudent": "按学生",
	"grades.statsByClass": "按班级",
	"grades.statCourseCount": "课程门数",
	"grades.statFailedCount": "不及格门数",
	"grades.statTotalScore": "总分",
	"grades.statStudentCount": "学生数",
	"grades.statRecordCount": "成绩条数",
	"grades.statPassRate": "及格率",
	"grades.statFailedStudents": "不及格人数",
	"yiban.reviewClose": "关闭",
	"myClasses.title": "选择我带的班级",
	"myClasses.hint": "勾选你实际带的在校班级，之后班级课表只显示这些班。可随时在页头重选。",
	"myClasses.searchHint": "输入班级名或专业筛选",
	"myClasses.selected": "已选 {count} 个班级",
	"myClasses.start": "开始使用",
	"myClasses.save": "保存",
	"myClasses.choose": "选择我带的班级",
	"myClasses.manage": "管理我的班级",
	"myClasses.firstTitle": "先选择你带的班级",
	"myClasses.firstHint": "第一次使用需要先勾选自己带的在校班级，之后这里只显示这些班级。",
	"myClasses.emptyTitle": "没有匹配的班级",
	"myClasses.emptyHint": "你勾选的班级不在当前学期列表里，可以重新选择。",
	"myClasses.emptyMissing": "你勾选的 {count} 个班级不在当前学期，可以重新选择。",
	"myClasses.today": "今天",
	"myClasses.backToday": "回到今天",
	"myClasses.prevDay": "前一天",
	"myClasses.nextDay": "后一天",
	"myClasses.loading": "正在读取你带的班级课表…",
	"myClasses.gridLabel": "带班课表",
	"myClasses.slotHeader": "节次",
	"myClasses.partialFailed": "{count} 个班级的课表没取到：",
	"sidebar.general": "通用功能",
	"sidebar.groupEmpty": "暂未安排入口",
	"sidebar.experts": "专家",
	"sidebar.skills": "技能",
	"sidebar.connectors": "连接器",
	"sidebar.schedule": "定时任务",
	"sidebar.assistant": "IM助理",
	"sidebar.imSettings": "IM助理",
	"balance.label": "当前DeepSeek账号余额为：",
	"balance.amount": "{amount}元",
	"balance.loading": "读取中…",
	"balance.unavailable": "暂不可用",
	"account.actionsLabel": "账号操作",
	"account.action.signin": "登录",
	"account.action.settings": "设置",
	"account.action.contact": "意见反馈",
	"sidebar.tasksTab": "任务",
	"sidebar.channelsTab": "频道",
	"sidebar.scheduleTab": "定时",
	"sidebar.runsTab": "记录",
	"sidebar.overviewTab": "任务",
	"channels.empty": "还没有频道会话。先在设置 → IM助理 里连接渠道。",
	"channels.loadError": "无法读取频道会话。",
	"channel.dingtalk": "钉钉",
	"channel.feishu": "飞书",
	"channel.lark": "Lark",
	"channel.weixin": "微信",
	"channel.wecom": "企业微信",
	"channel.qq": "QQ",
	"channel.telegram": "Telegram",
	"channel.unknown": "频道",
	"schedule.empty": "还没有定时任务运行记录。",
	"schedule.groupActions": "{name} 的任务操作",
	"schedule.taskSettings": "任务设置",
	"schedule.archiveGroup": "归档整组会话",
	"schedule.archiveGroupConfirm": "确认归档",
	"schedule.archiveGroupDescription": "将归档“{name}”下的 {count} 个会话。归档后可以在“设置 → 已归档”中恢复。",
	"schedule.archiveGroupPending": "正在归档整组会话…",
	"schedule.archiveGroupPartial": "已归档 {archived} 个会话，另有 {failed} 个失败。可以重试剩余会话。",
	"search.placeholder": "搜索会话、设置和操作",
	"search.empty": "没有匹配的结果。",
	"search.sessions": "会话",
	"search.settings": "设置",
	"search.actions": "快捷操作",
	"workspace.label": "工作区会话",
	"workspace.pinned": "置顶",
	"workspace.pinnedEmpty": "拖动项目到此处置顶",
	"workspace.projects": "项目",
	"workspace.ungrouped": "未分组",
	"workspace.createGroup": "新建分组",
	"workspace.createGroupDescription": "输入分组名称，项目不会自动移动。",
	"workspace.groupName": "分组名称",
	"workspace.moveToGroup": "移动到分组",
	"workspace.removeFromGroup": "移至未分组",
	"workspace.deleteGroup": "删除分组“{name}”",
	"workspace.deleteGroupAction": "删除分组",
	"workspace.deleteGroupDescription": "删除分组只会将其中项目移至未分组，不会删除项目或会话。",
	"workspace.groupActions": "分组“{name}”的操作",
	"workspace.renameGroup": "重命名分组",
	"workspace.recent": "最近",
	"workspace.recentEmpty": "无聊天",
	"workspace.noChat": "暂无聊天",
	"workspace.showMore": "展开显示",
	"workspace.empty": "暂无项目",
	"workspace.newSession": "新建会话",
	"workspace.rename": "重命名项目",
	"workspace.pin": "置顶项目",
	"workspace.unpin": "取消置顶",
	"workspace.archive": "归档所有会话",
	"workspace.archiveTitle": "归档 {count} 个会话？",
	"workspace.archiveDescription": "这会归档“{name}”中的全部会话，项目和文件夹仍会保留。",
	"workspace.archiveConfirm": "全部归档",
	"workspace.archivePending": "正在归档会话…",
	"workspace.openPath": "在资源管理器中打开",
	"workspace.delete": "移除项目",
	"workspace.deleteDescription": "将把“{name}”从项目列表中移除。文件夹和会话记录会保留。",
	"workspace.deletePending": "正在移除项目…",
	"workspace.actions": "{name} 的项目操作",
	"workspace.taskCount": "{count} 个任务",
	"workspace.taskSummary": "{count} 个任务 · {unreadCount} 条未读",
	"workspace.edit": "重命名项目",
	"sessions.close": "关闭",
	"sessions.cancel": "取消",
	"sessions.save": "保存",
	"sessions.failed": "操作失败：{message}",
	"sessions.unknown": "找不到该会话。",
	"sessions.actions": "{name} 的会话操作",
	"sessions.markUnread": "标记为未读",
	"sessions.markRead": "标记为已读",
	"sessions.unread": "未读",
	"sessions.waitingAnswer": "等待回答",
	"sessions.waitingApproval": "等待审批",
	"sessions.planReview": "计划待审",
	"sessions.rename": "重命名会话",
	"sessions.renameDescription": "保持简短且易于识别",
	"sessions.renameInvalid": "会话名称无效，请修改后重试。",
	"sessions.renameFailed": "暂时无法重命名该会话，请稍后重试。",
	"sessions.archive": "归档会话",
	"sessions.archiveFailed": "暂时无法归档该会话，请稍后重试。",
	"sessions.delete": "删除会话",
	"sessions.deleteDescription": "将永久删除会话“{name}”及其全部记录，此操作不可恢复。",
	"sessions.deletePending": "正在删除会话…",
	"sessions.deleteUnavailable": "未安装或无法连接归档管理插件。",
	"sessions.deleteFailed": "暂时无法删除该会话，请稍后重试。",
	"sessions.fork": "在新会话中继续",
	"sessions.forkUnavailable": "当前会话暂时无法在新会话中继续，请等待本轮结束后重试。",
	"sessions.forkFailed": "暂时无法创建新会话，请稍后重试。",
	"sessions.openPath": "在资源管理器中打开",
	"sessions.moveWorkspace": "项目",
	"sessions.moveUnavailable": "会话移动服务暂不可用，请重启 DSH 后重试。",
	"sessions.moveUnauthorized": "登录状态已失效，请刷新页面并重新登录。",
	"sessions.moveForbidden": "当前访问地址不受信任，或请求来源已被拒绝。",
	"sessions.moveNotFound": "会话或目标项目已不存在，请刷新后重试。",
	"sessions.moveSubagent": "子代理会话不能移动到其他项目。",
	"sessions.moveBusy": "该会话正在移动，请稍后重试。",
	"sessions.moveRollbackFailed": "会话移动失败，自动恢复未完整完成，请查看 DSH 服务端日志。",
	"sessions.moveFailed": "暂时无法移动该会话，原会话已保留。",
	"sessions.moveConfirmTitle": "将会话移至“{project}”？",
	"sessions.moveConfirmDescription": "“{name}”将移动到此项目，工作目录也会随之更改。",
	"sessions.moveConfirmAction": "移动",
	"sessions.movePending": "正在移动会话…",
	"sessions.copyPath": "复制工作目录",
	"sessions.copyTitle": "复制会话标题",
	"sessions.copyId": "复制会话 ID",
	"connectors.title": "连接器",
	"connectors.description": "显示当前会话可用的 MCP 连接器及其工具，不显示地址、命令或凭证。",
	"connectors.openSession": "请先打开一个会话以读取连接器。",
	"connectors.loading": "正在读取连接器…",
	"connectors.failed": "连接器目录暂不可用，请稍后重试。",
	"connectors.toolCount": "{count} 个工具",
	"connectors.empty": "当前会话没有可用的 MCP 连接器。",
	"connectors.promptReady": "已带入新会话",
	"connectors.promptRequired": "Prompt 不能为空。",
	"connectors.workspacesLoading": "DSH 工作区数据尚未就绪，请稍后重试。",
	"connectors.workspaceRequired": "请先选择一个工作区，再使用示例 Prompt。",
	"connectors.workspaceUnavailable": "DSH 工作区服务尚未就绪，请稍后重试。",
	"connectors.conversationUnavailable": "DSH 对话服务尚未就绪，请稍后重试。",
	"connectors.sessionPending": "新会话尚未就绪，请稍后重试。",
	"about.nav": "小石工",
	"about.title": "小石工",
	"about.viewProject": "GitHub",
	"about.feedback": "问题反馈",
	"about.checkUpdate": "检查更新",
	"about.checking": "正在检查更新…",
	"about.description": "为 DSH 提供 Codex 风格的侧栏、工作区会话管理、搜索与会话轮次导航；石河子工程职业技术学院定制版把侧边栏与会话首页品牌替换为学院标识。",
	"about.features": "基本功能",
	"about.feature.sidebar": "Codex 风格侧栏、全局会话搜索与设置入口",
	"about.feature.search": "通过顶部搜索快速定位会话、设置页面和新建任务等快捷操作",
	"about.feature.workspace": "项目文件夹可展开、折叠、拖拽排序和置顶，并保留原生工作区能力",
	"about.feature.sessions": "会话支持重命名、置顶、未读标记、归档、删除及右键快捷操作",
	"about.feature.conversation": "保留原生消息、工具调用、输入、权限和模型选择，仅调整容器视觉",
	"about.feature.navigator": "当前会话提供轮次缩略导航，可快速跳转至每一次用户提问",
	"about.dependencies": "配套管理插件",
	"about.dependenciesDescription": "每个配套插件都可单独安装和更新，也可一键安装缺失项并更新旧版本。可分别检查小石工、专家、技能、IM、WorkBuddy、宠物和应用市场。",
	"about.loading": "正在读取依赖安装状态…",
	"about.statusFailed": "暂时无法读取依赖安装状态。",
	"about.refreshFailed": "依赖状态刷新失败，当前显示上次成功读取的结果。",
	"about.installed": "已安装",
	"about.missing": "未安装",
	"about.updateAvailable": "可更新",
	"about.install": "安装",
	"about.update": "更新",
	"about.installing": "安装中",
	"about.updateAll": "全部安装/更新",
	"about.updatingAll": "安装/更新中",
	"about.upToDate": "所有配套插件均已安装并为最新版本。",
	"about.installFailed": "依赖安装失败，请稍后重试。",
	"about.installUnchanged": "安装命令已结束，但插件没有进入当前 Profile。请重试。",
	"about.installExitDesktop": "请先完全退出 DSH Desktop，再重新打开后更新。",
	"about.installStoreMismatch": "插件目录与 pnpm 仓库不一致。请完全退出 DSH Desktop 后再更新。",
	"about.installExitWeb": "无法覆盖正在运行的插件文件。请停止当前 DSH Web 后，在终端更新插件，再重新启动 DSH Web。",
	"about.installStoreMismatchWeb": "插件目录与 pnpm 仓库不一致。请停止当前 DSH Web 后重试；仍失败时重新安装该 Profile 的依赖。",
	"about.installWebFailed": "插件更新失败。请查看 DSH Web 终端输出后重试。",
	"about.installBuildPolicy": "插件依赖的 pnpm 构建脚本策略尚未确认，请更新 Profile 配置后重试。",
	"about.installPnpmMissing": "当前环境找不到 pnpm，请安装 pnpm 并重启 DSH 后重试。",
	"about.installTimeout": "插件安装超时，请检查网络后重试。",
	"about.installServiceUnavailable": "DSH Desktop 依赖管理服务尚未就绪，请重启后重试。",
	"about.restartRequired": "正在热更新插件，窗口会自动刷新。",
	"about.restartManually": "安装完成。当前 Web 无法自动重启，请重启 DSH Web 后刷新页面。",
	"about.progressHint": "正在安装插件…",
	"about.packagesDone": "已完成 {0} 个包",
	"about.progress.resolving": "解析依赖",
	"about.progress.downloading": "下载中",
	"about.progress.linking": "写入文件",
	"about.progress.building": "构建中",
	"about.dependency.dsh": "DeepSeek Harness",
	"about.dependency.suite": "Codex 套件",
	"about.dependency.ui": "小石工",
	"about.dependency.experts": "专家管理",
	"about.dependency.skills": "技能管理",
	"about.dependency.im": "IM助理",
	"about.dependency.workbuddy": "WorkBuddy 接入",
	"about.dependency.pet": "Codex 宠物",
	"about.dependency.market": "应用市场",
	"about.totalDownloads": "npm 累计下载",
	"about.downloadsUnavailable": "暂不可用",
	"about.downloadsSource": "npm 官方统计：自包创建日至昨日的累计下载次数，点击查看 npm 包",
	"turns.label": "当前会话轮次导航",
	"turns.untitled": "未命名提问",
	"turns.jump": "跳转到第 {index} 轮：{summary}",
	"time.justNow": "刚刚",
	"time.justNowShort": "刚刚",
	"time.minutes": "{count}分",
	"time.hours": "{count}小时",
	"time.days": "{count}天",
	"time.weeks": "{count}周",
	"time.months": "{count}个月",
	"time.years": "{count}年",
	"errors.unauthorized": "请先登录 DSH，再重试。",
	"errors.forbidden": "请求被安全检查拒绝，请从可信的 DSH 地址重试。",
	"errors.serviceUnavailable": "服务暂不可用，请稍后重试。",
	"workspace.preferencesLocalOnly": "项目偏好尚未同步，当前使用本地缓存。",
	"errors.generic": "操作未完成，请重试。",
	"errors.groupInvalid": "分组信息无效。",
	"errors.workspaceInvalid": "项目标识无效。",
	"errors.groupMissing": "目标分组不存在。",
	"errors.orderAnchorMissing": "排序位置已失效，请重试。",
	"sessionTitle.system": "为编程助手会话生成标题。\n只输出一行，恰好两段：类型｜主题\n类型必须是其中一个：{types}\n主题必须是具体事项，不能重复类型，不要写类型名或空主题。不要写日期或表情，不要引号、前缀、解释或 Markdown。\n主题使用用户消息的语言。",
	"sessionTitle.userFrame": "根据这条用户消息生成会话标题。只返回“类型｜主题”一行，不要第三段，不要重复主题。",
	"sessionTitle.type.feature": "功能",
	"sessionTitle.type.design": "设计",
	"sessionTitle.type.fix": "修复",
	"sessionTitle.type.optimize": "优化",
	"sessionTitle.type.release": "发布",
	"sessionTitle.type.explore": "探索",
	"sessionTitle.type.docs": "文档",
	"sessionTitle.type.research": "研究",
	"meta.locale": "zh-CN"
};
const en = {
	"workspace.addFailed": "Could not add workspace",
	"workspace.add": "Add workspace",
	"workspace.retry": "Retry",
	"workspace.chooseAgain": "Choose again",
	"navigation.back": "Back",
	"navigation.forward": "Forward",
	"home.resizeInput": "Drag to resize the input area",
	"home.projectSearch": "Search projects",
	"home.projectEmpty": "No matching projects",
	"home.suggestions": "Start a task",
	"home.workspace": "Choose a workspace first, then select a task.",
	"home.draft": "Your draft and attachments are preserved. Clear the input to use a suggestion.",
	"home.busy": "The input is busy. Please try again shortly.",
	"home.explore": "Explore and understand code",
	"home.build": "Build features, apps, or tools",
	"home.review": "Review code and suggest changes",
	"home.fix": "Fix bugs and failures",
	"home.explore.task1": "Explain the project structure",
	"home.explore.prompt1": "Explore this workspace and explain its structure, main entry points, and module relationships.",
	"home.explore.task2": "Understand a feature",
	"home.explore.prompt2": "Help me understand a feature. First ask which feature, then explain its implementation and call flow.",
	"home.build.task1": "Implement a feature",
	"home.build.prompt1": "Help me implement a feature in this project. First clarify requirements and acceptance criteria.",
	"home.build.task2": "Build a small tool",
	"home.build.prompt2": "Help me build a small tool. First ask about its goal, inputs, and outputs, then propose an approach.",
	"home.review.task1": "Review current changes",
	"home.review.prompt1": "Review uncommitted changes for bugs, regressions, and missing tests. Do not modify files yet.",
	"home.review.task2": "Inspect code quality",
	"home.review.prompt2": "Inspect code quality in this project and suggest improvements grounded in the source. Assess only; do not edit.",
	"home.fix.task1": "Investigate a bug",
	"home.fix.prompt1": "Help me fix a bug. First ask for reproduction steps, expected behavior, and actual behavior.",
	"home.fix.task2": "Fix failing tests",
	"home.fix.prompt2": "Run the applicable project tests, identify failure causes, and make minimal fixes with meaningful regression coverage.",
	"settings.title": "Settings",
	"settings.back": "Back to app",
	"settings.openDocument": "Open configuration file",
	"settings.advanced": "Advanced",
	"settings.documentTitle": "Configuration file",
	"settings.documentDescription": "View and edit configuration in an external editor",
	"settings.documentOpen": "Open",
	"settings.documentOpening": "Opening…",
	"settings.developerTools.title": "Show coding view",
	"settings.developerTools.description": "Shows trajectory, code diffs, and all Agent presets",
	"settings.developerTools.error": "Could not save. Please try again.",
	"settings.openDocumentError": "Could not open configuration file",
	"settings.search": "Search settings…",
	"settings.personal": "Personal",
	"settings.integrations": "Integrations",
	"settings.pluginConfig": "Plugin manager",
	"settings.records": "Technical support",
	"settings.general": "General",
	"settings.permissions": "Permissions",
	"settings.editor": "Editor",
	"settings.noResults": "No matching settings categories",
	"settings.filterHint": "Navigation is filtered. Select a category to switch pages.",
	"settings.disconnected": "Disconnected",
	"settings.reconnect": "Reconnect now",
	"settings.connecting": "Connecting",
	"settings.recovered": "Connected",
	"input.historyHint": "↑↓ History",
	"sidebar.label": "DSH navigation",
	"sidebar.expand": "Expand sidebar",
	"sidebar.collapse": "Collapse sidebar",
	"sidebar.newTask": "New task",
	"sidebar.search": "Search conversations",
	"sidebar.mainMenu": "Main menu",
	"sidebar.teacherWork": "Teacher work",
	"sidebar.timetable": "School timetable",
	"sidebar.lessonDesign": "Lesson design",
	"lessonDesign.title": "Lesson design basics",
	"lessonDesign.subtitle": "Fill in the fifteen items for this course. Everything is saved on this device. Generate lesson design sends it to a new conversation, where the teaching-plan skill writes the document in the school template.",
	"lessonDesign.group.basic": "Basics",
	"lessonDesign.group.plan": "Schedule",
	"lessonDesign.group.students": "Students",
	"lessonDesign.group.content": "Course content",
	"lessonDesign.f.courseName": "Course name",
	"lessonDesign.f.teacherName": "Teacher",
	"lessonDesign.f.classes": "Classes",
	"lessonDesign.f.majors": "Majors",
	"lessonDesign.f.writeDate": "Date written",
	"lessonDesign.f.totalWeeks": "Teaching weeks",
	"lessonDesign.f.sessionsPerWeek": "Sessions per week",
	"lessonDesign.f.hoursPerSession": "Hours per session",
	"lessonDesign.f.location": "Location",
	"lessonDesign.f.prerequisite": "Prerequisite courses",
	"lessonDesign.f.studentLevel": "Student level",
	"lessonDesign.f.studentProfile": "Student profile",
	"lessonDesign.f.chapters": "Chapters and topics",
	"lessonDesign.f.academicYear": "Academic year",
	"lessonDesign.f.semester": "Semester",
	"lessonDesign.h.courseName": "Use the full course name exactly as it appears in the academic system.",
	"lessonDesign.h.teacherName": "Use the full teacher name exactly as it appears in the academic system.",
	"lessonDesign.h.classes": "Separate multiple classes with an ideographic comma.",
	"lessonDesign.h.majors": "Use full major names, separated by an ideographic comma.",
	"lessonDesign.h.writeDate": "Use today, or pick a specific date such as 2026-09-01.",
	"lessonDesign.h.totalWeeks": "Pick a common length, or choose Custom and enter the real number.",
	"lessonDesign.h.sessionsPerWeek": "Pick a common count, or choose Custom and enter the real number.",
	"lessonDesign.h.hoursPerSession": "Pick a common length, or choose Custom and enter the real number.",
	"lessonDesign.h.location": "Leave empty when the room is not decided yet.",
	"lessonDesign.h.prerequisite": "Courses these students already took before this one.",
	"lessonDesign.h.studentLevel": "Choose the level these students are actually enrolled in.",
	"lessonDesign.h.studentProfile": "Hints: entry score band; ethnic composition; home regions; family financial situation; admission route (gaokao, independent recruitment, or vocational school graduates).",
	"lessonDesign.h.chapters": "List the chapters or topics for this term, one per line.",
	"lessonDesign.h.academicYear": "Format 2026-2027; the two years must be consecutive.",
	"lessonDesign.h.semester": "Choose the first or second semester of this academic year.",
	"lessonDesign.p.academicYear": "e.g. 2026-2027",
	"lessonDesign.p.location": "Optional",
	"lessonDesign.choice.today": "Today",
	"lessonDesign.choice.custom": "Pick a date",
	"lessonDesign.choice.weeks18": "18 weeks",
	"lessonDesign.choice.weeks16": "16 weeks",
	"lessonDesign.choice.weeks12": "12 weeks",
	"lessonDesign.choice.weeksCustom": "Custom",
	"lessonDesign.choice.times2": "2 sessions",
	"lessonDesign.choice.times1": "1 session",
	"lessonDesign.choice.timesCustom": "Custom",
	"lessonDesign.choice.hours4": "4 hours",
	"lessonDesign.choice.hours2": "2 hours",
	"lessonDesign.choice.hours6": "6 hours",
	"lessonDesign.choice.hoursCustom": "Custom",
	"lessonDesign.choice.college": "College (3-year)",
	"lessonDesign.choice.joint": "3+2 joint programme",
	"lessonDesign.choice.vocational": "Vocational bachelor",
	"lessonDesign.choice.term1": "First semester",
	"lessonDesign.choice.term2": "Second semester",
	"lessonDesign.unit.weeks": "weeks",
	"lessonDesign.unit.times": "times",
	"lessonDesign.unit.hours": "hours",
	"lessonDesign.totalHours": "About {count} hours in total",
	"lessonDesign.submit": "Generate lesson design",
	"lessonDesign.submitting": "Sending to a new conversation…",
	"lessonDesign.reset": "Clear",
	"lessonDesign.resetDone": "Cleared. You can start over.",
	"lessonDesign.autosave": "Draft saved on this device",
	"lessonDesign.submitted": "Sent to a new conversation. Continue there.",
	"lessonDesign.errorRequired": "This item is required.",
	"lessonDesign.errorDate": "Enter a valid date, for example 2026-09-01.",
	"lessonDesign.errorNumber": "Enter a whole number of at least 1.",
	"lessonDesign.errorYear": "Use the format 2026-2027 with two consecutive years.",
	"lessonDesign.errorFix": "Some required items are missing; the first one is highlighted.",
	"lessonDesign.errorUnavailable": "The DSH conversation service is not ready, so nothing could be sent.",
	"lessonDesign.prompt.intro": "Generate the lesson design for this course with skill {skill} (Shihezi Engineering Vocational Technical College teaching plan). Load that skill first, then follow its workflow to produce the .docx. Course basics:",
	"lessonDesign.prompt.line": "- {label}: {value}",
	"lessonDesign.prompt.weeks": "{count} weeks",
	"lessonDesign.prompt.times": "{count} sessions per week",
	"lessonDesign.prompt.hours": "{count} hours per session",
	"lessonDesign.prompt.outro": "Confirm the information above is complete, then you must load skill {skill} and follow its workflow to produce the full lesson design .docx: fill the bundled template with the skill's own fill_lesson_plan.py, and do not lay out the document yourself or change the template formatting.",
	"workspace.modeConversation": "Conversation",
	"workspace.modeWorkspace": "Workbench",
	"workspace.modeLabel": "Switch content area",
	"workspace.closeTab": "Close tab",
	"workspace.noTabs": "Pick a feature from the sidebar",
	"workspace.tabsLabel": "Workbench tabs",
	"workspace.dragOutHint": "Drag to pop this page out into a floating window",
	"workspace.dragHandle": "Drag to move; arrow keys fine-tune",
	"workspace.closeFloating": "Close floating window",
	"workspace.minimizeFloating": "Minimize to workbench",
	"workspace.resizeHint": "Drag an edge or corner to resize",
	"workspace.embedUnavailable": "This page cannot be embedded in the workbench yet.",
	"timetable.windowTitle": "School timetable",
	"timetable.titleOf": "{name}'s timetable",
	"timetable.subtitle": "{term} · {count} courses",
	"timetable.close": "Close timetable",
	"timetable.dragHandle": "Drag to move; arrow keys also move it",
	"timetable.gridLabel": "Weekly timetable",
	"timetable.slotHeader": "Period",
	"timetable.slotLabel": "P{slot}",
	"timetable.yearLabel": "Year",
	"timetable.termLabel": "Term",
	"timetable.reload": "Refresh",
	"timetable.export.pdf": "Export PDF",
	"timetable.export.batch": "Batch PDF",
	"timetable.export.batchTitle": "Batch export {kind}",
	"timetable.export.all": "All",
	"timetable.export.search": "Search",
	"timetable.export.searchHint": "Filter by name",
	"timetable.export.selectAll": "Select all",
	"timetable.export.selected": "{count} selected",
	"timetable.export.noneSelected": "Select at least one timetable first.",
	"timetable.export.start": "Start export",
	"timetable.export.cancel": "Cancel",
	"timetable.export.close": "Close",
	"timetable.export.back": "Back",
	"timetable.export.confirm": "Continue",
	"timetable.export.warn": "About to export {count} timetables, which may take around {minutes} minute(s). Keep this page open.",
	"timetable.export.running": "Exporting… {done} / {total}",
	"timetable.export.done": "Exported {count} PDF file(s).",
	"timetable.export.allFailed": "No timetable was exported successfully.",
	"timetable.export.noData": "no timetable data",
	"timetable.export.empty": "Nothing matches the filters.",
	"timetable.export.printFallback": "Chrome or Edge was not found, so the browser print dialog was opened instead. Choose \"Save as PDF\" there.",
	"timetable.export.self": "Me",
	"timetable.export.resultTitle": "Export complete",
	"timetable.export.resultOne": "The timetable was exported to PDF.",
	"timetable.export.resultBatch": "Exported {count} PDF files.",
	"timetable.export.resultMore": "{count} files in total; not all are listed.",
	"timetable.export.resultFailed": "{count} item(s) failed:",
	"timetable.export.savedTo": "Saved to",
	"timetable.export.openFolder": "Open folder",
	"timetable.export.mode": "Output",
	"timetable.export.modeMerge": "Merge all into one PDF",
	"timetable.export.modeSeparate": "One PDF each",
	"timetable.export.oneDone": "Exported to {path}",
	"timetable.export.failed": "Export failed",
	"timetable.export.groupCollege": "College",
	"timetable.export.groupCampus": "Campus",
	"timetable.export.groupBuilding": "Building",
	"timetable.loading": "Loading timetable from the academic system…",
	"timetable.failed": "Failed to load timetable",
	"timetable.errorTitle": "Cannot load timetable",
	"timetable.errorFallback": "The academic system is unreachable. Please try again later.",
	"timetable.emptyTitle": "No classes this term",
	"timetable.emptyHint": "No courses are scheduled for {term}. Use the pickers above to view another term.",
	"timetable.footer": "{count} courses, sourced from the academic system.",
	"timetable.overflowTitle": "Some courses fall outside the grid",
	"timetable.overflowHint": "The grid shows {max} periods from Mon to Sun; courses in {slots}{days} are not shown here. Refer to the academic system.",
	"timetable.overflowSlots": "period {list}",
	"timetable.overflowDays": "day {list}",
	"school.timetable.tabs": "Timetable views",
	"school.timetable.teacher": "Teacher timetable",
	"school.timetable.class": "Class timetable",
	"school.timetable.room": "Room timetable",
	"school.timetable.grade": "Grade",
	"school.timetable.college": "College",
	"school.timetable.major": "Major",
	"school.timetable.campus": "Campus",
	"school.timetable.all": "All",
	"school.timetable.students": "{count} students",
	"school.timetable.back": "Back to list",
	"school.timetable.classLoading": "Loading classes…",
	"school.timetable.classCount": "{count} classes. Click one to view its timetable.",
	"school.timetable.classNone": "No matching classes",
	"school.timetable.classNoneHint": "Try another year, term, or grade.",
	"school.timetable.classEmpty": "No classes scheduled for {term}.",
	"school.timetable.classError": "Cannot load class timetables",
	"school.timetable.needLoginHint": "Set your campus account under Settings → Campus account first.",
	"school.timetable.apply": "Filter",
	"school.timetable.dirty": "Filters changed. Click Filter to apply.",
	"school.timetable.view": "View",
	"school.timetable.teacherDirty": "Conditions changed. Click View to apply.",
	"school.timetable.searchPlaceholder": "Search class name",
	"school.timetable.searchClear": "Clear search",
	"school.timetable.searchNone": "No matching classes",
	"school.timetable.searchNoneHint": "No class name contains \"{query}\". Try another keyword.",
	"school.timetable.classMatched": "{shown} of {count} classes matched. Click one to view its timetable.",
	"school.timetable.building": "Building",
	"school.timetable.seats": "{count} seats",
	"school.timetable.roomLoading": "Loading rooms…",
	"school.timetable.roomCount": "{count} rooms. Click one to view its timetable.",
	"school.timetable.roomNone": "No matching rooms",
	"school.timetable.roomNoneHint": "Try another campus, building, or term.",
	"school.timetable.roomEmpty": "No classes scheduled for {term}.",
	"school.timetable.roomError": "Cannot load room timetables",
	"school.timetable.searchRoomPlaceholder": "Search by room name or building name",
	"school.timetable.week": "Week",
	"school.timetable.weekPlaceholder": "e.g. 3 or 1-3",
	"school.timetable.weekError.format": "Invalid week. Use a number like 3, or a range like 1-3.",
	"school.timetable.weekError.range": "Week out of range. Use a week between 1 and 30.",
	"school.timetable.weekError.order": "Range is reversed. Write it as start-end, e.g. 1-3.",
	"school.timetable.teacherLabel": "Teacher",
	"school.timetable.teacherSelfShort": "me",
	"school.timetable.teacherSearchPlaceholder": "Search by teacher name, job number, or college name",
	"school.timetable.teacherScope": "Only teachers with classes in {term}",
	"school.timetable.teacherNoResult": "No matching teachers. Try another name or ID.",
	"school.timetable.teacherMore": "{count} more. Keep typing to narrow down…",
	"school.timetable.teacherClear": "Clear selection",
	"school.timetable.teacherNone": "No teachers available",
	"school.timetable.teacherNoneTitle": "Could not load the teacher roster",
	"school.timetable.teacherNoneHint": "The academic account may not be a teacher job number, or this term has no schedule data. Try a teacher account under Academic account.",
	"school.timetable.backToSelf": "My timetable",
	"school.timetable.needLogin": "Sign in to your campus account under Academic account first.",
	"jw.dialog.title": "Sign in to the academic platform",
	"jw.dialog.desc": "Teacher work features need your campus academic account. It is remembered after sign-in.",
	"jw.dialog.username": "Account",
	"jw.dialog.password": "Password",
	"jw.dialog.submit": "Sign in",
	"jw.dialog.submitting": "Signing in…",
	"jw.dialog.cancel": "Cancel",
	"jw.dialog.usernameRequired": "Enter your academic account.",
	"jw.dialog.passwordRequired": "Enter your academic password.",
	"jw.account.nav": "Campus account",
	"jw.account.title": "Campus account",
	"jw.account.desc": "Credentials for the academic platform. Timetable and other teacher work features share them.",
	"jw.account.loading": "Loading account settings…",
	"jw.account.configured": "Configured: {user}",
	"jw.account.notConfigured": "No academic account configured yet; you will be asked on first use.",
	"jw.account.updatedAt": "Updated {time}",
	"jw.account.passwordKeep": "Leave blank to keep the current password",
	"jw.account.save": "Save and verify",
	"jw.account.saving": "Verifying…",
	"jw.account.clear": "Clear credentials",
	"jw.account.saved": "Saved and verified.",
	"jw.account.cleared": "Local credentials cleared.",
	"jw.account.saveFailed": "Save failed. Please try again.",
	"jw.account.backendMissing": "Account service unavailable: the plugin backend is not loaded. Restart DSH.",
	"jw.account.storageNote": "The password is stored only in the local profile directory; it is never sent back to the UI.",
	"sidebar.studentWork": "Student work",
	"sidebar.studentProfile": "Student profile",
	"sidebar.studentGrade": "Student grades",
	"sidebar.leaveApproval": "Leave approval",
	"sidebar.schoolCertificate": "Enrollment certificate",
	"sidebar.dormitory": "Dormitory",
	"sidebar.classTimetable": "My class timetables",
	"sidebar.keyStudent": "Key students",
	"sidebar.internship": "Internship & employment",
	"studentWork.building": "This feature is under construction and will be available in a later version.",
	"yiban.title": "Sign in to the leave approval system",
	"yiban.systemName": "Leave approval (Yiban)",
	"yiban.username": "Username",
	"yiban.password": "Password",
	"yiban.captcha": "Captcha",
	"yiban.captchaPlaceholder": "Enter the 4 characters shown",
	"yiban.captchaHint": "Click \"New image\" if it is hard to read",
	"yiban.captchaLoading": "Loading captcha…",
	"yiban.captchaFailed": "Could not load the captcha. Please retry.",
	"yiban.refreshCaptcha": "New image",
	"yiban.remember": "Remember password (stored locally)",
	"yiban.storageHint": "The username and password are stored only in the local DSH profile directory; they are never uploaded or synced.",
	"yiban.login": "Sign in",
	"yiban.loggingIn": "Signing in…",
	"yiban.loginOk": "Signed in",
	"yiban.loginFailed": "Sign-in failed. Please retry.",
	"yiban.needUsername": "Enter your username.",
	"yiban.passwordSaved": "Password saved — leave blank to use it",
	"lightbox.save": "Save to device",
	"lightbox.saving": "Saving…",
	"lightbox.saveFailed": "Save failed, please try again.",
	"yiban.needPassword": "Enter your password.",
	"yiban.needCaptcha": "Enter the captcha.",
	"yiban.statusFailed": "Could not read the sign-in status.",
	"yiban.openLogin": "Sign in",
	"yiban.logout": "Sign out",
	"yiban.stateIn": "Signed in",
	"yiban.stateOut": "Not signed in",
	"yiban.stateUnknown": "Checking…",
	"yiban.loggedInAs": "Signed in as {name}",
	"yiban.accountNav": "Yiban account",
	"yiban.accountTitle": "Yiban account (leave approval)",
	"yiban.accountDesc": "Used to sign in to the school leave approval system. Separate credentials from the academic-system account.",
	"yiban.accountNote": "The username and password are stored only in the local DSH profile directory and are never uploaded or synced; the captcha is entered by hand each time.",
	"yiban.loginMoved": "Account management lives in Settings → Campus account → Yiban account.",
	"yiban.reviewNote": "Single reviews allowed",
	"yiban.filterStudentNo": "Student no.",
	"yiban.filterName": "Name",
	"yiban.filterCollege": "College",
	"yiban.filterMajor": "Major",
	"yiban.filterClass": "Class",
	"yiban.filterType": "Travel type",
	"yiban.filterStatus": "Status",
	"yiban.filterDays": "Days",
	"yiban.filterFifteenDays": "Time range",
	"yiban.filterAll": "All",
	"yiban.fifteenNo": "All time",
	"yiban.fifteenYes": "Last 15 days",
	"yiban.filterExactHint": "Full value (exact match)",
	"yiban.filterDirty": "Filters changed — press Search",
	"yiban.search": "Search",
	"yiban.reset": "Reset",
	"yiban.listLoading": "Loading leave requests…",
	"yiban.listFailed": "Could not load leave requests",
	"yiban.listEmptyTitle": "No matching leave requests",
	"yiban.listEmptyHint": "Loosen the filters, or press Reset to see everything.",
	"yiban.colName": "Name",
	"yiban.colClass": "Class",
	"yiban.colLeaveType": "Leave type",
	"yiban.colStatus": "Status",
	"yiban.colTravel": "Travel",
	"yiban.colCreated": "Submitted",
	"yiban.colAction": "Action",
	"yiban.colReason": "Reason",
	"yiban.colDestination": "Destination",
	"yiban.colTimeRange": "Leave period",
	"yiban.colAttachment": "Attachments",
	"yiban.viewDetail": "View",
	"yiban.totalRows": "{count} record(s)",
	"yiban.prevPage": "Previous",
	"yiban.nextPage": "Next",
	"yiban.firstPage": "First page",
	"yiban.lastPage": "Last page",
	"yiban.jumpTo": "Go to",
	"yiban.pageUnit": "page",
	"yiban.jumpGo": "Go",
	"yiban.pageSize": "Per page",
	"yiban.detailTitle": "Leave request detail",
	"yiban.detailLoading": "Loading detail…",
	"yiban.detailFailed": "Could not load the leave request detail.",
	"yiban.attachmentsTitle": "Attachments",
	"yiban.attachmentsEmpty": "No attachments were uploaded for this request.",
	"yiban.openOriginal": "Open original in a new tab",
	"yiban.prevImage": "Previous image",
	"yiban.nextImage": "Next image",
	"yiban.zoomIn": "Zoom in",
	"yiban.zoomOut": "Zoom out",
	"yiban.rotateLeft": "Rotate 90° left",
	"yiban.rotateRight": "Rotate 90° right",
	"yiban.resetView": "Reset",
	"yiban.attachmentBadge": "📷 {count} image(s)",
	"yiban.attachmentFilesBadge": "📎 {count} attachment(s)",
	"yiban.attachmentBadgeHint": "Click to expand and view attachments",
	"yiban.attachmentOtherFiles": "{count} other file(s)",
	"yiban.historyTitle": "Approval history",
	"yiban.historyEmpty": "No approval records yet.",
	"yiban.historyStep": "Step",
	"yiban.historyHandler": "Handler",
	"yiban.historyMemo": "Comment",
	"yiban.historyStatus": "Status",
	"yiban.historyTime": "Time",
	"yiban.actionRevoke": "Teacher revoke",
	"yiban.reviewTitle": "Review comment",
	"yiban.reviewPass": "Approve",
	"yiban.reviewReject": "Send back",
	"yiban.reviewMemo": "Review comment",
	"yiban.reviewMemoHint": "Optional. May be left empty when approving.",
	"yiban.reviewMemoRequiredHint": "Required. Explain why it is sent back; the student can see this comment.",
	"yiban.reviewMemoRequired": "A comment is required when sending back.",
	"yiban.reviewFailed": "Could not submit the review.",
	"yiban.reviewConfirm": "Submit",
	"yiban.reviewSubmitting": "Submitting…",
	"yiban.reviewCancel": "Cancel",
	"grades.title": "Student grades",
	"student.tabYiban": "From Yiban",
	"student.tabLocal": "Xiaoshigong cloud",
	"student.college": "College",
	"student.major": "Major",
	"student.class": "Class",
	"student.studentNo": "Student no.",
	"student.name": "Name",
	"student.idCard": "ID card",
	"student.exactHint": "Exact match",
	"student.doSearch": "Search",
	"student.clearSearch": "Clear",
	"student.exactResult": "Exact matches",
	"student.pickUpperFirst": "Choose the level above first",
	"student.graduatedClass": "Graduated",
	"student.needConditionTitle": "Add a search condition",
	"student.needConditionHint": "Fill in at least one of class, student no., name or ID card before searching.",
	"student.gotIt": "Got it",
	"student.loginYiban": "Sign in to Yiban",
	"student.pickClassFirst": "Pick a class to list its students.",
	"student.loadingStudents": "Loading students…",
	"student.loadingDetail": "Loading student details…",
	"student.countOf": "{total} students, showing {shown}",
	"student.noMatch": "No matching students.",
	"student.colIndex": "#",
	"student.colName": "Name",
	"student.colPhoto": "Photo",
	"student.clickPhoto": "Click to enlarge",
	"student.colStudentNo": "Student no.",
	"student.colGender": "Gender",
	"student.colNation": "Ethnicity",
	"student.colPolitical": "Political status",
	"student.colClass": "Class",
	"student.colMajor": "Major",
	"student.colIdCard": "ID card",
	"student.colPhone": "Phone",
	"student.enriching": "Loading photos and details ({done}/{total})…",
	"student.prevPage": "Previous",
	"student.nextPage": "Next",
	"student.pageOf": "Page {page} of {count}",
	"student.colAction": "Actions",
	"student.viewDetail": "Details",
	"student.detailTitle": "Student details",
	"student.close": "Close",
	"student.noDetail": "No collected data for this student yet.",
	"student.noPhoto": "No photo",
	"student.familyMembers": "Family members",
	"student.add": "Add",
	"student.tabLocalData": "Local data",
	"student.tabYibanInfo": "Yiban",
	"student.yibanLoading": "Looking up this student in Yiban…",
	"student.yibanNotFound": "Not found in the Yiban system",
	"student.yibanNoCert": "No ID card number on file — cannot match in Yiban",
	"student.import": "Import CSV",
	"student.reload": "Refresh",
	"student.localHint": "Data is stored in the cloud. CSV headers may be Chinese (name, student no., class); unrecognised columns are ignored.",
	"student.loadingLocal": "Loading local data…",
	"student.localEmpty": "No local data yet — use \"Add\" or \"Import CSV\" to start.",
	"student.delete": "Delete",
	"student.detail": "Details",
	"student.toggleEdit": "Edit mode",
	"student.cancelEdit": "Cancel edit",
	"student.toast.editOn": "Edit mode on",
	"student.toast.editOff": "Edit mode off",
	"student.toast.saved": "Saved",
	"student.toast.saveFailed": "Save failed",
	"student.toast.dirty": "Unsaved changes — click Close again",
	"student.saving": "Saving…",
	"student.doSave": "Save",
	"student.saved": "Saved.",
	"student.removed": "Removed \"{name}\".",
	"student.imported": "Import finished: {added} added, {skipped} skipped.",
	"grades.scopeNote": "Only classes you teach",
	"grades.scopeAllSchool": "All school classes ({count})",
	"grades.scopeOwnClasses": "Classes visible to {role} ({count})",
	"grades.classUnit": "classes",
	"grades.roleDialogTitle": "Choose a role",
	"grades.roleDialogHint": "This account has no \"Teacher\" role, so the full class list is unavailable. Pick a role to query with; the choice is remembered.",
	"grades.filterStudentNo": "Student no.",
	"grades.filterName": "Name",
	"grades.filterCourse": "Course",
	"grades.filterTeacher": "Teacher",
	"grades.filterTermFrom": "From term",
	"grades.filterTermTo": "To term",
	"grades.filterCollege": "College",
	"grades.filterGrade": "Grade",
	"grades.filterMajor": "Major",
	"grades.filterClass": "Class",
	"grades.requireCollege": "Select a college first; without it the upstream scans everything and will likely time out.",
	"grades.requireGrade": "Select a grade first; without it the upstream scans everything and will likely time out.",
	"grades.requireTerm": "Select both the start and end academic term.",
	"grades.requireTermFrom": "Select a start academic term.",
	"grades.requireTermTo": "Select an end academic term.",
	"grades.requireMajor": "Select a major first.",
	"grades.requireClass": "Select a class first.",
	"grades.byPersonHint": "Querying by student no./name: campus, college, grade, major and class may all be left empty.",
	"grades.filterClassBusy": "Class (loading…)",
	"grades.filterStatusKind": "Enrolment status",
	"grades.filterAtSchool": "At school",
	"grades.filterStudentKind": "Student type",
	"grades.filterFailing": "Failing only",
	"grades.filterExactHint": "Exact match",
	"grades.filterCourseHint": "Keyword",
	"grades.filterTeacherHint": "Keyword",
	"grades.search": "Search",
	"grades.reset": "Reset",
	"grades.pageSize": "Per page",
	"grades.loading": "Loading grades…",
	"grades.loadFailed": "Could not load grades.",
	"grades.preparingRoles": "Confirming account role…",
	"grades.needLoginHint": "No academic account configured yet. Sign in to query student grades.",
	"grades.preparingFilters": "Loading filter options (campus, college, grade, major, class)…",
	"grades.idleHint": "Two ways to search: 1) fill campus/college/grade/major/class; 2) enter just a student no. or name (useful when you do not know the class). \"Failing only\" is on by default.",
	"grades.narrowHint": "{total} rows in total; showing the first {shown}. Add a student number, name or course to narrow it down.",
	"grades.emptyTitle": "No grades match",
	"grades.emptyHint": "Try different conditions, or clear them to see everything.",
	"grades.colStudentNo": "Student no.",
	"grades.colName": "Name",
	"grades.colIdCard": "ID number",
	"grades.colClass": "Class",
	"grades.colCollege": "College",
	"grades.colGrade": "Grade",
	"grades.colCourse": "Course",
	"grades.colFinalScore": "Final score",
	"grades.colMakeupScore": "Make-up score",
	"grades.colRetakeScore": "Retake score",
	"grades.colExamType": "Exam type",
	"grades.colTeacher": "Teacher",
	"grades.colVoided": "Voided",
	"grades.colYear": "Year",
	"grades.colTerm": "Term",
	"grades.pageInfo": "Page {page} / {total}, {count} rows",
	"grades.statsTitle": "Statistics",
	"grades.scope": "Scope",
	"grades.scopeAll": "All",
	"grades.scopeYear": "By year",
	"grades.scopeTerm": "By term",
	"grades.statsLoad": "Load statistics",
	"grades.statsLoading": "Calculating…",
	"grades.statsIdle": "Click \"Load statistics\" to fetch all rows first.",
	"grades.statsNote": "Per student: failed courses, total score. Per class: pass rate, failing students. Pass mark is 60; graded (non-numeric) results are excluded.",
	"grades.statsTruncated": "The dataset exceeds the limit; statistics cover only the rows fetched. Narrow the conditions.",
	"grades.statsFailed": "Could not load statistics.",
	"grades.statsByStudent": "By student",
	"grades.statsByClass": "By class",
	"grades.statCourseCount": "Courses",
	"grades.statFailedCount": "Failed courses",
	"grades.statTotalScore": "Total score",
	"grades.statStudentCount": "Students",
	"grades.statRecordCount": "Records",
	"grades.statPassRate": "Pass rate",
	"grades.statFailedStudents": "Failing students",
	"yiban.reviewClose": "Close",
	"myClasses.title": "Choose your classes",
	"myClasses.hint": "Select the classes you actually teach; the class timetable will show only these. You can change this from the page header at any time.",
	"myClasses.searchHint": "Filter by class name or major",
	"myClasses.selected": "{count} class(es) selected",
	"myClasses.start": "Start",
	"myClasses.save": "Save",
	"myClasses.choose": "Choose my classes",
	"myClasses.manage": "Manage my classes",
	"myClasses.firstTitle": "Select the classes you teach",
	"myClasses.firstHint": "Pick the classes you teach before using this page; only those will be shown afterwards.",
	"myClasses.emptyTitle": "No matching classes",
	"myClasses.emptyHint": "The classes you selected are not in the current term list. You can choose again.",
	"myClasses.emptyMissing": "{count} selected class(es) are not in the current term. You can choose again.",
	"myClasses.today": "today",
	"myClasses.backToday": "Back to today",
	"myClasses.prevDay": "Previous day",
	"myClasses.nextDay": "Next day",
	"myClasses.loading": "Loading timetables for your classes…",
	"myClasses.gridLabel": "My class timetables",
	"myClasses.slotHeader": "Period",
	"myClasses.partialFailed": "Could not load {count} class timetable(s): ",
	"sidebar.general": "General",
	"sidebar.groupEmpty": "No entries yet",
	"sidebar.experts": "Experts",
	"sidebar.skills": "Skills",
	"sidebar.connectors": "Connectors",
	"sidebar.schedule": "Scheduled tasks",
	"sidebar.assistant": "IM Assistant",
	"sidebar.imSettings": "IM Assistant",
	"balance.label": "DeepSeek official account balance: ",
	"balance.amount": "¥{amount}",
	"balance.loading": "Loading…",
	"balance.unavailable": "Unavailable",
	"account.actionsLabel": "Account actions",
	"account.action.signin": "Sign in",
	"account.action.settings": "Settings",
	"account.action.contact": "Feedback",
	"sidebar.tasksTab": "Tasks",
	"sidebar.channelsTab": "Channels",
	"sidebar.scheduleTab": "Schedule",
	"sidebar.runsTab": "Records",
	"sidebar.overviewTab": "Tasks",
	"channels.empty": "No channel conversations yet. Connect a channel in Settings → IM Assistant.",
	"channels.loadError": "Could not load channel conversations.",
	"channel.dingtalk": "DingTalk",
	"channel.feishu": "Feishu",
	"channel.lark": "Lark",
	"channel.weixin": "WeChat",
	"channel.wecom": "WeCom",
	"channel.qq": "QQ",
	"channel.telegram": "Telegram",
	"channel.unknown": "Channel",
	"schedule.empty": "No scheduled-task runs yet.",
	"schedule.groupActions": "Task actions for {name}",
	"schedule.taskSettings": "Task settings",
	"schedule.archiveGroup": "Archive all conversations",
	"schedule.archiveGroupConfirm": "Archive all",
	"schedule.archiveGroupDescription": "Archive all {count} conversations for “{name}”. You can restore them later in Settings → Archived.",
	"schedule.archiveGroupPending": "Archiving conversations…",
	"schedule.archiveGroupPartial": "Archived {archived} conversations; {failed} failed. You can retry the remaining conversations.",
	"search.placeholder": "Search conversations, settings, and actions",
	"search.empty": "No matching results.",
	"search.sessions": "Conversations",
	"search.settings": "Settings",
	"search.actions": "Quick actions",
	"workspace.label": "Workspace conversations",
	"workspace.projects": "Projects",
	"workspace.ungrouped": "Ungrouped",
	"workspace.createGroup": "Create group",
	"workspace.createGroupDescription": "Enter a group name. Projects will not move automatically.",
	"workspace.groupName": "Group name",
	"workspace.moveToGroup": "Move to group",
	"workspace.removeFromGroup": "Move to ungrouped",
	"workspace.deleteGroup": "Delete group {name}",
	"workspace.deleteGroupAction": "Delete group",
	"workspace.deleteGroupDescription": "Deleting this group moves its projects to Ungrouped. It does not delete projects or conversations.",
	"workspace.groupActions": "Actions for group {name}",
	"workspace.renameGroup": "Rename group",
	"workspace.recent": "Recents",
	"workspace.recentEmpty": "No chats",
	"workspace.noChat": "No chats",
	"workspace.showMore": "Show more",
	"workspace.empty": "No projects",
	"workspace.newSession": "New conversation",
	"workspace.rename": "Rename project",
	"workspace.pin": "Pin project",
	"workspace.unpin": "Unpin",
	"workspace.archive": "Archive all conversations",
	"workspace.archiveTitle": "Archive {count} conversations?",
	"workspace.archiveDescription": "This archives every conversation in “{name}”. The project and folder remain available.",
	"workspace.archiveConfirm": "Archive all",
	"workspace.archivePending": "Archiving conversations…",
	"workspace.pinned": "Pinned",
	"workspace.pinnedEmpty": "Drag a project here to pin it",
	"workspace.openPath": "Open in file explorer",
	"workspace.delete": "Remove project",
	"workspace.deleteDescription": "This removes “{name}” from the project list. The folder and conversation records remain.",
	"workspace.deletePending": "Removing project…",
	"workspace.actions": "Project actions for {name}",
	"workspace.taskCount": "{count} tasks",
	"workspace.taskSummary": "{count} tasks · {unreadCount} unread",
	"workspace.edit": "Rename project",
	"sessions.close": "Close",
	"sessions.cancel": "Cancel",
	"sessions.save": "Save",
	"sessions.failed": "Action failed: {message}",
	"sessions.unknown": "Conversation not found.",
	"sessions.actions": "Conversation actions for {name}",
	"sessions.markUnread": "Mark as unread",
	"sessions.markRead": "Mark as read",
	"sessions.unread": "Unread",
	"sessions.waitingAnswer": "Waiting for answer",
	"sessions.waitingApproval": "Waiting for approval",
	"sessions.planReview": "Plan awaiting review",
	"sessions.rename": "Rename conversation",
	"sessions.renameDescription": "Keep it short and easy to recognize.",
	"sessions.renameInvalid": "The conversation name is invalid. Change it and try again.",
	"sessions.renameFailed": "The conversation could not be renamed. Try again later.",
	"sessions.archive": "Archive conversation",
	"sessions.archiveFailed": "The conversation could not be archived. Try again later.",
	"sessions.delete": "Delete conversation",
	"sessions.deleteDescription": "This permanently deletes “{name}” and all of its records. This cannot be undone.",
	"sessions.deletePending": "Deleting conversation…",
	"sessions.deleteUnavailable": "The archive manager plugin is not installed or unavailable.",
	"sessions.deleteFailed": "The conversation could not be deleted. Try again later.",
	"sessions.fork": "Continue in new conversation",
	"sessions.forkUnavailable": "This conversation cannot be continued in a new conversation right now. Try again after the current turn finishes.",
	"sessions.forkFailed": "A new conversation could not be created. Try again later.",
	"sessions.openPath": "Open in file explorer",
	"sessions.moveWorkspace": "Project",
	"sessions.moveUnavailable": "Conversation moving is unavailable. Restart DSH and try again.",
	"sessions.moveUnauthorized": "Your login session has expired. Refresh the page and sign in again.",
	"sessions.moveForbidden": "The current address is not trusted, or the request origin was rejected.",
	"sessions.moveNotFound": "The conversation or target project no longer exists. Refresh and try again.",
	"sessions.moveSubagent": "Subagent conversations cannot be moved to another project.",
	"sessions.moveBusy": "This conversation is already being moved. Try again shortly.",
	"sessions.moveRollbackFailed": "The conversation could not be moved, and automatic recovery did not complete. Check the DSH server logs.",
	"sessions.moveFailed": "The conversation could not be moved. The original conversation was preserved.",
	"sessions.moveConfirmTitle": "Move conversation to “{project}”?",
	"sessions.moveConfirmDescription": "“{name}” will move to this project, and its working directory will change with it.",
	"sessions.moveConfirmAction": "Move",
	"sessions.movePending": "Moving conversation…",
	"sessions.copyPath": "Copy working directory",
	"sessions.copyTitle": "Copy conversation title",
	"sessions.copyId": "Copy conversation ID",
	"connectors.title": "Connectors",
	"connectors.description": "Shows MCP connectors and tools available to this session without exposing addresses, commands, or credentials.",
	"connectors.openSession": "Open a conversation to load connectors.",
	"connectors.loading": "Loading connectors…",
	"connectors.failed": "Connectors are unavailable. Try again shortly.",
	"connectors.toolCount": "{count} tools",
	"connectors.empty": "This conversation has no available MCP connectors.",
	"connectors.promptReady": "Added to a new conversation",
	"connectors.promptRequired": "The prompt cannot be empty.",
	"connectors.workspacesLoading": "DSH workspace data is still loading. Try again shortly.",
	"connectors.workspaceRequired": "Select a workspace before using an example prompt.",
	"connectors.workspaceUnavailable": "The DSH workspace service is not ready. Try again shortly.",
	"connectors.conversationUnavailable": "The DSH conversation service is not ready. Try again shortly.",
	"connectors.sessionPending": "The new conversation is not ready yet. Try again shortly.",
	"about.nav": "shzgczyjsxy-tool",
	"about.title": "shzgczyjsxy-tool",
	"about.viewProject": "GitHub",
	"about.feedback": "Issues",
	"about.checkUpdate": "Check for updates",
	"about.checking": "Checking…",
	"about.description": "Adds a Codex-style sidebar, workspace conversation management, search, and turn navigation to DSH. This Shihezi Engineering Vocational and Technical College edition replaces the sidebar and new-conversation branding with the college emblem.",
	"about.features": "Core features",
	"about.feature.sidebar": "Codex-style sidebar, global conversation search, and settings entry points",
	"about.feature.search": "Find conversations, settings pages, and quick actions from the top search panel",
	"about.feature.workspace": "Expand, collapse, reorder, and pin workspace folders while retaining native workspace behavior",
	"about.feature.sessions": "Rename, pin, mark unread, archive, delete, or use context actions for conversations",
	"about.feature.conversation": "Keeps native messages, tool calls, composer, permissions, and model selection while refining the container visuals",
	"about.feature.navigator": "Navigate directly to each user prompt with the current conversation turn navigator",
	"about.dependencies": "Companion management plugins",
	"about.dependenciesDescription": "Install or update each companion separately, or install missing plugins and update old versions in one action. Check shzgczyjsxy-tool, expert, skill, IM, WorkBuddy, pet, and marketplace plugins on their own.",
	"about.loading": "Loading dependency status…",
	"about.statusFailed": "Dependency status is temporarily unavailable.",
	"about.refreshFailed": "Dependency status refresh failed. Showing the last successful result.",
	"about.installed": "Installed",
	"about.missing": "Not installed",
	"about.updateAvailable": "Update available",
	"about.install": "Install",
	"about.update": "Update",
	"about.installing": "Installing",
	"about.updateAll": "Install/update all",
	"about.updatingAll": "Installing/updating",
	"about.upToDate": "All companion plugins are installed and up to date.",
	"about.installFailed": "Dependency installation failed. Try again later.",
	"about.installUnchanged": "The install command finished, but the plugin did not enter this profile. Try again.",
	"about.installExitDesktop": "Quit DSH Desktop completely, reopen it, and try the update again.",
	"about.installStoreMismatch": "The plugin directory and pnpm store do not match. Quit DSH Desktop completely and try again.",
	"about.installExitWeb": "Running plugin files cannot be replaced. Stop the current DSH Web host, update the plugin from a terminal, then restart DSH Web.",
	"about.installStoreMismatchWeb": "The plugin directory and pnpm store do not match. Stop the current DSH Web host and try again; if it persists, reinstall this Profile's dependencies.",
	"about.installWebFailed": "Plugin update failed. Check the DSH Web terminal output and try again.",
	"about.installBuildPolicy": "The pnpm build-script policy for this plugin is not configured. Update the Profile configuration and try again.",
	"about.installPnpmMissing": "pnpm is not available. Install pnpm, restart DSH, and try again.",
	"about.installTimeout": "Plugin installation timed out. Check the network and try again.",
	"about.installServiceUnavailable": "The DSH Desktop dependency service is not ready. Restart DSH Desktop and try again.",
	"about.restartRequired": "Updating plugins now. The window will refresh automatically.",
	"about.restartManually": "Installation complete. This Web host cannot restart itself; restart DSH Web, then refresh the page.",
	"about.progressHint": "Installing plugin…",
	"about.packagesDone": "{0} packages done",
	"about.progress.resolving": "Resolving",
	"about.progress.downloading": "Downloading",
	"about.progress.linking": "Writing files",
	"about.progress.building": "Building",
	"about.dependency.dsh": "DeepSeek Harness",
	"about.dependency.suite": "Codex suite",
	"about.dependency.ui": "shzgczyjsxy-tool",
	"about.dependency.experts": "Expert management",
	"about.dependency.skills": "Skill management",
	"about.dependency.im": "IM Assistant",
	"about.dependency.workbuddy": "WorkBuddy bridge",
	"about.dependency.pet": "Codex Pet",
	"about.dependency.market": "App Market",
	"about.totalDownloads": "npm total downloads",
	"about.downloadsUnavailable": "Unavailable",
	"about.downloadsSource": "Cumulative npm downloads from package creation through yesterday. View package on npm.",
	"turns.label": "Conversation turn navigation",
	"turns.untitled": "Untitled prompt",
	"turns.jump": "Jump to turn {index}: {summary}",
	"time.justNow": "Just now",
	"time.justNowShort": "now",
	"time.minutes": "{count}m",
	"time.hours": "{count}h",
	"time.days": "{count}d",
	"time.weeks": "{count}w",
	"time.months": "{count}mo",
	"time.years": "{count}y",
	"errors.unauthorized": "Sign in to DSH, then try again.",
	"errors.forbidden": "The security check rejected this request. Try again from a trusted DSH address.",
	"errors.serviceUnavailable": "The service is unavailable. Try again later.",
	"workspace.preferencesLocalOnly": "Workspace preferences are not synced. Using the local cache.",
	"errors.generic": "The action could not be completed. Try again.",
	"errors.groupInvalid": "The group information is invalid.",
	"errors.workspaceInvalid": "The project identifier is invalid.",
	"errors.groupMissing": "The target group no longer exists.",
	"errors.orderAnchorMissing": "The target position is no longer available. Try again.",
	"sessionTitle.system": "Generate a title for a coding-assistant conversation.\nOutput exactly one line with two parts: Type｜Theme\nType must be one of: {types}\nThe theme must be a concrete subject and must not repeat the type. Do not write dates, emoji, quotes, prefixes, explanations, or Markdown.\nWrite the theme in the language of the user message.",
	"sessionTitle.userFrame": "Generate a conversation title from this user message. Return only one Type｜Theme line. Do not add a third part or repeat the theme.",
	"sessionTitle.type.feature": "Feature",
	"sessionTitle.type.design": "Design",
	"sessionTitle.type.fix": "Fix",
	"sessionTitle.type.optimize": "Optimize",
	"sessionTitle.type.release": "Release",
	"sessionTitle.type.explore": "Explore",
	"sessionTitle.type.docs": "Docs",
	"sessionTitle.type.research": "Research",
	"meta.locale": "en-US"
};
//#endregion
//#region src/session-title.ts
const SESSION_TITLE_KINDS = [
	"feature",
	"design",
	"fix",
	"optimize",
	"release",
	"explore",
	"docs",
	"research"
];
const SESSION_TITLE_EMOJI = {
	feature: "✨",
	design: "🎨",
	fix: "🐛",
	optimize: "⚡",
	release: "🚀",
	explore: "🔍",
	docs: "📝",
	research: "🔬"
};
const TYPE_KEYS = {
	feature: "sessionTitle.type.feature",
	design: "sessionTitle.type.design",
	fix: "sessionTitle.type.fix",
	optimize: "sessionTitle.type.optimize",
	release: "sessionTitle.type.release",
	explore: "sessionTitle.type.explore",
	docs: "sessionTitle.type.docs",
	research: "sessionTitle.type.research"
};
const GENERIC_THEME_SUFFIXES = [
	"类型",
	"分类",
	"相关",
	"需求",
	"问题",
	"会话",
	"标题",
	"主题",
	"内容",
	"type",
	"category",
	"related",
	"request",
	"issue",
	"session",
	"title",
	"topic",
	"content"
];
const LEADING_EMOJI = /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)+\s*/u;
const TITLE_SEPARATORS = /[|｜│]/g;
function typeLabel(kind, locale) {
	const key = TYPE_KEYS[kind];
	return locale === "en" ? en[key] : zh[key];
}
function typeAliasMap() {
	const aliases = /* @__PURE__ */ new Map();
	for (const kind of SESSION_TITLE_KINDS) {
		aliases.set(kind, kind);
		aliases.set(zh[TYPE_KEYS[kind]], kind);
		aliases.set(en[TYPE_KEYS[kind]].toLowerCase(), kind);
	}
	return aliases;
}
const TYPE_ALIASES = typeAliasMap();
function resolveKind(raw) {
	return TYPE_ALIASES.get(raw) ?? TYPE_ALIASES.get(raw.toLowerCase());
}
function sessionTitleTypeLabels(locale) {
	return SESSION_TITLE_KINDS.map((kind) => typeLabel(kind, locale)).join(locale === "en" ? ", " : "、");
}
function sessionTitlePrompt(locale) {
	const dict = locale === "en" ? en : zh;
	const types = sessionTitleTypeLabels(locale);
	return {
		system: dict["sessionTitle.system"].replaceAll("{types}", types),
		userFrame: dict["sessionTitle.userFrame"]
	};
}
function localeFromTag(tag) {
	const lower = tag.trim().toLowerCase();
	if (lower === "" || lower === "c" || lower === "posix") return void 0;
	if (lower === "en" || lower.startsWith("en-")) return "en";
	if (lower === "zh" || lower.startsWith("zh-")) return "zh";
}
function parseLocaleValue(value) {
	if (typeof value === "string") return localeFromTag(value);
	if (value === null || typeof value !== "object") return void 0;
	const row = value;
	if (typeof row.getSnapshot === "function") return parseLocaleValue(row.getSnapshot());
	for (const key of [
		"locale",
		"lang",
		"language",
		"current",
		"preference"
	]) {
		const parsed = parseLocaleValue(row[key]);
		if (parsed !== void 0) return parsed;
	}
}
function inferLocaleFromMessage(text) {
	if (text === void 0 || text.trim() === "") return void 0;
	if (/[㐀-鿿]/.test(text)) return "zh";
	if (/[A-Za-z]/.test(text)) return "en";
}
function compactMessageTheme(message) {
	const line = message.replace(/\s+/g, " ").trim();
	if (Buffer.byteLength(line, "utf8") <= 40) return line;
	let used = 0;
	let output = "";
	for (const character of line) {
		const bytes = Buffer.byteLength(character, "utf8");
		if (used + bytes > 40) break;
		output += character;
		used += bytes;
	}
	return output.trimEnd();
}
/** 主题必须跟用户消息同一语言；模型串语言时改用消息原文。 */
function alignThemeToMessage(theme, message) {
	const messageLocale = inferLocaleFromMessage(message);
	const themeLocale = inferLocaleFromMessage(theme);
	if (messageLocale === void 0 || themeLocale === void 0 || messageLocale === themeLocale) return theme;
	const fallback = compactMessageTheme(message);
	return fallback === "" ? theme : fallback;
}
function resolveSessionTitleLocale(source, message) {
	return parseLocaleValue(source) ?? inferLocaleFromMessage(message) ?? "zh";
}
function inferLocaleFromTypeToken(token) {
	const lower = token.toLowerCase();
	for (const kind of SESSION_TITLE_KINDS) {
		if (en[TYPE_KEYS[kind]].toLowerCase() === lower) return "en";
		if (zh[TYPE_KEYS[kind]] === token) return "zh";
	}
	return "zh";
}
function stripLeadingNoise(part) {
	const trimmed = part.trim();
	if (/^\d{4}$/.test(trimmed)) return "";
	return trimmed.replace(/^\d{4}\s*/, "").replace(LEADING_EMOJI, "").trim();
}
function parseTypeAndTheme(raw) {
	const parts = raw.trim().replace(/^["'`]+|["'`]+$/g, "").trim().replace(TITLE_SEPARATORS, "｜").split("｜").map(stripLeadingNoise).filter((part) => part !== "");
	const type = parts[0];
	const theme = parts[1];
	if (type === void 0 || theme === void 0) return void 0;
	const kind = resolveKind(type);
	if (kind === void 0) return void 0;
	return {
		type: kind,
		theme
	};
}
function compactToken(value) {
	return value.replace(/[\s·.\-_/]/g, "");
}
function isRedundantAgainst(type, theme) {
	const normalized = compactToken(theme);
	const typeNorm = compactToken(type);
	if (normalized === "" || typeNorm === "") return false;
	if (normalized.toLowerCase() === typeNorm.toLowerCase()) return true;
	if (normalized.toLowerCase() === `新${typeNorm}`.toLowerCase()) return true;
	if (normalized.toLowerCase() === `new${typeNorm}`.toLowerCase()) return true;
	if (typeNorm !== "" && normalized.length >= typeNorm.length * 2 && normalized.length % typeNorm.length === 0 && normalized.toLowerCase() === typeNorm.repeat(normalized.length / typeNorm.length).toLowerCase()) return true;
	return GENERIC_THEME_SUFFIXES.some((suffix) => {
		const compactSuffix = compactToken(suffix);
		return normalized.toLowerCase() === compactSuffix.toLowerCase() || normalized.toLowerCase() === `${typeNorm}${compactSuffix}`.toLowerCase();
	});
}
function isRedundantTheme(type, theme) {
	const kind = resolveKind(type);
	return (kind === void 0 ? [type] : [
		typeLabel(kind, "zh"),
		typeLabel(kind, "en"),
		kind
	]).some((label) => isRedundantAgainst(label, theme));
}
function assembleSessionTitle(type, theme, locale) {
	const parsed = parseTypeAndTheme(`${type}｜${theme}`);
	if (parsed === void 0) return void 0;
	const displayLocale = locale ?? inferLocaleFromTypeToken(type);
	const label = typeLabel(parsed.type, displayLocale);
	const title = isRedundantTheme(parsed.type, parsed.theme) ? `${SESSION_TITLE_EMOJI[parsed.type]} ${label}` : `${SESSION_TITLE_EMOJI[parsed.type]} ${label}｜${parsed.theme}`;
	if (Buffer.byteLength(title, "utf8") > 80) return void 0;
	return title;
}
function shouldSkipAutoTitle(session) {
	const origin = session.origin ?? session.header?.origin;
	return session.id.startsWith("dsh-automation-session-") || session.id.startsWith("im:") || origin === "subagent" || session.header?.parentSession !== void 0 && session.header.parentSession !== "";
}
//#endregion
//#region src/session-title-provider.ts
const SESSION_TITLE_PROVIDER_ID = "michengai-codex-ui-session-title";
const MAX_INPUT_BYTES = 4096;
const MAX_OUTPUT_TOKENS = 64;
const TIMEOUT_MS = 6e4;
function isServiceValue(value) {
	return value !== null && (typeof value === "object" || typeof value === "function");
}
function asTitleService(value) {
	if (!isServiceValue(value)) return void 0;
	return typeof value.register === "function" ? value : void 0;
}
function asLlm(value) {
	if (!isServiceValue(value)) return void 0;
	return typeof value.stream === "function" ? value : void 0;
}
function abortableSignal(signal) {
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	return signal === void 0 ? timeout : AbortSignal.any([signal, timeout]);
}
/**
* Assemble the streamed text the way the host's `BlockAssembler` does: deltas
* accumulate per block index and a closing `block-end` replaces them, so the
* adapters that send both channels cannot duplicate the title text.
*/
function collectText(chunks) {
	return (async () => {
		const parts = /* @__PURE__ */ new Map();
		let finish = "stop";
		const part = (index) => {
			let existing = parts.get(index);
			if (existing === void 0) {
				existing = {
					text: "",
					closed: false
				};
				parts.set(index, existing);
			}
			return existing;
		};
		for await (const chunk of chunks) {
			if (chunk === null || typeof chunk !== "object") continue;
			const row = chunk;
			if (row.type === "tool-call-delta" || row.block?.type === "tool-call") throw new Error("codex-ui session title output must be text");
			if (row.type === "finish") {
				finish = typeof row.reason?.kind === "string" ? row.reason.kind : "unknown";
				continue;
			}
			if (row.type !== "text-delta" && row.type !== "block-end") continue;
			if (typeof row.index !== "number" || !Number.isSafeInteger(row.index)) continue;
			if (row.type === "text-delta") {
				if (typeof row.text !== "string") continue;
				const target = part(row.index);
				if (!target.closed) target.text += row.text;
				continue;
			}
			if (row.block?.type !== "text" || typeof row.block.text !== "string") continue;
			const target = part(row.index);
			if (target.closed) continue;
			target.text = row.block.text;
			target.closed = true;
		}
		if (finish !== "stop") throw new Error(`codex-ui session title output finished with "${finish}"`);
		return [...parts.values()].map((segment) => segment.text).join("").trim().split(/\r?\n/, 1)[0] ?? "";
	})();
}
function hostLocale(host, message) {
	const settings = host.get("settings");
	return resolveSessionTitleLocale((typeof settings?.get === "function" ? settings.get("locale") : void 0) ?? host.get("locale"), message);
}
async function generateCodexSessionTitle(llm, request, locale = "zh") {
	request.signal?.throwIfAborted();
	const session = request.session;
	if (session === void 0 || shouldSkipAutoTitle(session)) throw new Error("codex-ui session title skipped");
	const first = request.messages?.[0];
	const text = first?.text?.trim() ?? "";
	if (first === void 0 || text === "") throw new Error("codex-ui session title missing message");
	const route = request.route;
	if (route === void 0 || route.provider === "" || route.model === "") throw new Error("codex-ui session title missing route");
	const prompt = sessionTitlePrompt(locale);
	const framed = `${prompt.userFrame}\n${JSON.stringify([{
		seq: first.seq,
		text
	}])}`;
	if (Buffer.byteLength(framed, "utf8") > MAX_INPUT_BYTES) throw new Error("codex-ui session title input too large");
	const signal = abortableSignal(request.signal);
	const messages = [{
		id: crypto.randomUUID(),
		role: "user",
		content: [{
			type: "text",
			text: framed
		}],
		source: {
			kind: "plugin",
			plugin: "michengai-codex-ui"
		}
	}];
	let chunks;
	if (typeof llm.prepareCall === "function") {
		const call = await llm.prepareCall({
			provider: route.provider,
			model: route.model,
			maxTokens: MAX_OUTPUT_TOKENS
		}, signal, (controls, model) => ({
			...controls,
			...model.reasoning?.efforts?.[0]?.id !== void 0 ? { reasoningEffort: model.reasoning.efforts[0].id } : {}
		}));
		chunks = call.stream({
			...call.config,
			messages,
			system: prompt.system,
			sessionId: session.id,
			purpose: "session-title",
			signal
		});
	} else chunks = llm.stream({
		provider: route.provider,
		model: route.model,
		messages,
		system: prompt.system,
		maxTokens: MAX_OUTPUT_TOKENS,
		sessionId: session.id,
		purpose: "session-title",
		signal
	});
	const raw = await collectText(chunks);
	signal.throwIfAborted();
	const parsed = parseTypeAndTheme(raw);
	if (parsed === void 0) throw new Error("codex-ui session title invalid model output");
	const title = assembleSessionTitle(parsed.type, alignThemeToMessage(parsed.theme, text), locale);
	if (title === void 0) throw new Error("codex-ui session title rejected");
	return {
		title,
		messageSeqs: typeof first.seq === "number" ? [first.seq] : [],
		model: route
	};
}
function registerSessionTitleProvider(ctx) {
	const sessionTitle = asTitleService(ctx.get("sessionTitle"));
	const llm = asLlm(ctx.get("llm"));
	if (sessionTitle === void 0 || llm === void 0) {
		ctx.logger?.warn("Codex UI 未能注册会话标题提供方：sessionTitle 或 llm 尚未就绪");
		return;
	}
	try {
		const dispose = sessionTitle.register({
			id: SESSION_TITLE_PROVIDER_ID,
			automatic: "first-prompt",
			generate: (request) => generateCodexSessionTitle(llm, request, hostLocale(ctx, request.messages?.[0]?.text))
		});
		return typeof dispose === "function" ? dispose : void 0;
	} catch (error) {
		const reason = error instanceof Error ? error.message : typeof error;
		ctx.logger?.warn(`Codex UI 未能注册会话标题提供方：${reason}`);
		return;
	}
}
//#endregion
//#region src/session-title-lifecycle.ts
const OFFICIAL_TARGETS = [{
	id: "session-title-llm",
	name: "@deepseek-ai/dsh-session-title-first-prompt-llm"
}, {
	id: "optional-session-title-all-prompts",
	name: "@deepseek-ai/dsh-session-title-all-prompts-llm"
}];
function isOfficialTarget(options) {
	if (!options) return false;
	return OFFICIAL_TARGETS.some((t) => t.id === options.id && t.name === options.name);
}
const guardRegistry = /* @__PURE__ */ new WeakMap();
function silenceOfficialProvider(host, shouldSilence) {
	const sessionTitle = host.get?.("sessionTitle");
	if (!sessionTitle || typeof sessionTitle.register !== "function") return void 0;
	const target = Object.getPrototypeOf(sessionTitle);
	if (typeof target?.register !== "function") return void 0;
	let state = guardRegistry.get(target);
	if (!state) {
		state = {
			original: target.register,
			activeGuards: /* @__PURE__ */ new Set()
		};
		target.register = function(provider) {
			const candidate = provider;
			if (candidate && candidate.id !== "michengai-codex-ui-session-title") {
				if ([...state.activeGuards].some((g) => g.shouldSilence())) return () => {};
			}
			return state.original.apply(this, arguments);
		};
		guardRegistry.set(target, state);
	}
	const guardHandle = { shouldSilence };
	state.activeGuards.add(guardHandle);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		state.activeGuards.delete(guardHandle);
		if (state.activeGuards.size === 0) {
			target.register = state.original;
			guardRegistry.delete(target);
		}
	};
}
const transitions = /* @__PURE__ */ new WeakMap();
function serialize(key, work) {
	const previous = transitions.get(key);
	const next = previous ? previous.catch(() => {}).then(work) : work();
	transitions.set(key, next);
	return next;
}
/** 不主动调用 loader.update 写盘；共享 options 仍可能被其他配置写入持久化。 */
function startSessionTitleLifecycle(host) {
	let cancelled = false;
	let provider;
	let restore;
	let silencing = false;
	const restoreGuard = silenceOfficialProvider(host, () => silencing);
	const loader = host.loader;
	const candidates = typeof loader?.entries === "function" ? [...loader.entries()].filter((entry) => isOfficialTarget(entry.options)) : [];
	const key = candidates.length === 1 ? candidates[0] : host;
	const ready = serialize(key, async () => {
		if (typeof loader?.entries !== "function") return;
		{
			const matches = [...loader.entries()].filter((entry) => isOfficialTarget(entry.options));
			const enabledMatches = matches.filter((entry) => !entry.disabled);
			if (enabledMatches.length === 1) {
				const entry = enabledMatches[0];
				if (typeof entry.update !== "function" || typeof entry.fiber?.dispose !== "function") return;
				const options = entry.options;
				const original = options.disabled;
				const fiber = entry.fiber;
				const ownsDisabledState = () => [...loader.entries()].includes(entry) && entry.options === options && options.disabled === true;
				const ownsEntry = () => ownsDisabledState() && isOfficialTarget(options);
				restore = async () => {
					if (!ownsDisabledState()) return;
					silencing = false;
					await entry.update({ disabled: original ?? null });
				};
				try {
					await entry.update({ disabled: true });
				} catch (error) {
					if (ownsDisabledState()) {
						await fiber.dispose();
						await restore();
					}
					restore = void 0;
					throw error;
				}
				await fiber.dispose();
				if (!ownsEntry()) {
					await restore();
					restore = void 0;
					return;
				}
			} else if (matches.length > 0 && enabledMatches.length === 0) {
				console.warn("[michengai-codex-ui] all official session title targets are already disabled; skipping takeover.");
				return;
			} else if (matches.length > 1) {
				console.warn("[michengai-codex-ui] multiple official session title targets found; skipping takeover.");
				return;
			}
		}
		if (!cancelled) {
			provider = registerSessionTitleProvider(host);
			if (provider) silencing = true;
		}
		if (!provider) {
			await restore?.();
			restore = void 0;
		}
	});
	let disposal;
	return {
		ready,
		dispose: () => {
			cancelled = true;
			silencing = false;
			const sessionTitle = host.get?.("sessionTitle");
			if (sessionTitle?.registration?.provider?.id === "michengai-codex-ui-session-title") sessionTitle.registration.closing = true;
			return disposal ??= serialize(key, async () => {
				try {
					await ready.catch(() => {});
					await provider?.();
					provider = void 0;
					if (sessionTitle?.registration?.provider?.id === "michengai-codex-ui-session-title" && sessionTitle.registration?.closing) delete sessionTitle.registration;
				} finally {
					restoreGuard?.();
					try {
						await restore?.();
					} finally {
						restore = void 0;
					}
				}
			});
		}
	};
}
//#endregion
//#region src/session-title-plugin.ts
const name = "michengai-codex-ui-session-title";
const inject = [
	"sessionTitle",
	"llm",
	"loader"
];
/** Register teardown before asynchronous official-provider draining. */
function apply(ctx) {
	const lifecycle = startSessionTitleLifecycle(ctx);
	ctx.effect(() => lifecycle.dispose, "michengai-codex-ui: session title");
	return lifecycle.ready;
}
//#endregion
export { apply, inject, name };
