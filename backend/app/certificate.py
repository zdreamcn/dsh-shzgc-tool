"""
在校证明：把学生数据填进学校模板，生成 PDF。

## 核心原则：**不动模板格式，只替换文字**

学校的模板是正式公文，字体、字号、行距、页边距都是定好的。
所以这里**不重建排版**，而是：

    打开原 .docx → 找到占位符 → 换掉 run 里的文字 → 存 PDF

python-docx 改 `run.text` 时**只改文字**，字体、字号、段落属性全是模板原样。

## 占位符分散的问题

占位符不一定是一个完整的 run。实测老生版里：

    {'{'}  '@'  '学生身份证'  '@'  '}'   ← 被拆成 5 个 run

所以不能按 run 匹配，必须**按整段文字定位**，再找到覆盖该位置的 run 区间，
把替换值写进第一个 run、其余 run 清空 —— 这样格式（字体/字号）跟着第一个 run 走。

## PDF 怎么出

`docx → PDF` 用 Chrome/Edge？不行 —— 浏览器打不开 docx。

这里用 **Word COM**（`docx2pdf` 的原理）：本机装了 Office/WPS 就能转。
如果服务器上没有 Word，需要改用 LibreOffice（`soffice --convert-to pdf`）。

两条路都写在 `docx_to_pdf()` 里，自动探测。
"""
from __future__ import annotations

import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

# 学校模板（用户另存的 .docx 版）
TEMPLATE_DIR = Path(__file__).resolve().parent.parent / 'templates' / 'certificate'

TEMPLATE_FILES = {
    'freshman': '附件1-新生在学证明.docx',
    'senior': '附件1· 在学证明 - 老生新版.docx',
}

TEMPLATE_LABELS = {
    'freshman': '新生在学证明',
    'senior': '老生在学证明',
}

# 占位符 → 取哪个字段。键是**去掉花括号和 @** 后的原文。
#
# 注意：新生版写的是 `{学生身份证}`（没包 @），老生版是 `{@学生身份证@}`。
# 两种写法都要能匹配 —— 见 `_placeholder_pattern`。
PLACEHOLDER_FIELDS = {
    '学生姓名': 'name',
    '学生性别': 'gender',
    '学生民族': 'nation',
    '学生身份证': 'id_card',
    '学号': 'student_no',
    '二级学院': 'college',
    '二级学院名称': 'college',
    '专业': 'major',
    '学制': 'school_length',
    '入学年级': 'enroll_year',
    '录取年': 'enroll_year',
    '录取月': 'enroll_month_num',
    '证明日期': 'cert_date',
}


# ---------------------------------------------------------------------------
# 生成前的校验：学籍状态 + 必填字段
# ---------------------------------------------------------------------------

# **只有「在校」能开在校证明**（用户明确要求）。
#
# 其余 10 种都不行，理由各不相同：
#   保留学籍/休学   —— 人不在校
#   保留入学资格/未报到/暂缓注册 —— 还没正式在校
#   退学/开除/肄业  —— 已离校
#   毕业/结业       —— 已结束，该开的是毕业证明或结业证明
ALLOWED_ENROLL_STATUS = frozenset({'在校'})

# 视为「没填」的值。
#
# 为什么不是一个简单的 `== ''`：实际数据里有各种「看起来填了、其实等于没填」的值 ——
#   · Excel 导入时把字符串 "None"/"null" 写进库（程序 bug 的产物）
#   · 老师拿「无」「暂无」「-」当占位
#   · 民族一栏点「未识别」（用户明确要求按空处理）
#   · 数字 0 —— 用户要求算空（姓名/学号是 0 本来就是脏数据）
#
# 统一在**去掉首尾空白、转小写**之后比对。
NULL_LIKE_VALUES = frozenset({
    '', '未识别', '无', '暂无', '无数据', '待定',
    'null', 'none', 'nil', 'undefined',
    '-', '--', '—', '——', '/', '\\',
    '0',
})

# 每个字段对外的中文名（报错时用）
FIELD_LABELS = {
    'name': '姓名',
    'gender': '性别',
    'nation': '民族',
    'id_card': '身份证号',
    'student_no': '学号',
    'college': '二级学院',
    'major': '专业',
    'school_length': '学制',
    'enroll_year': '入学年级',
    'enroll_month_num': '录取年月',
}

# 每种模板**用到**哪些占位符 —— 只查用到的，不查多余的。
#
# 新生版没有「录取年月」，老生版没有「入学年级」。
# 把两者混在一起查会误报「缺少录取年月」。
TEMPLATE_REQUIRED_FIELDS = {
    'freshman': (
        'name', 'gender', 'nation', 'id_card', 'student_no',
        'college', 'major', 'school_length', 'enroll_year',
    ),
    'senior': (
        'name', 'gender', 'nation', 'id_card', 'student_no',
        'college', 'major', 'school_length', 'enroll_month_num',
    ),
}


def is_blank(value: Any) -> bool:
    """
    这个值算不算「没填」。

    覆盖：None、空串、纯空格（含全角）、"未识别"/"无"/"暂无"/"-"/"0" 等占位值。
    规则见 `NULL_LIKE_VALUES` 的注释。
    """
    if value is None:
        return True
    text = str(value).strip()
    if text == '':
        return True
    # 全角空格、制表符、换行之类 strip() 处理不干净的也当作空
    if text.replace('\u3000', '').strip() == '':
        return True
    return text.lower() in NULL_LIKE_VALUES


@dataclass
class StudentProblem:
    """某个学生为什么不能开证明。"""

    student_no: str
    name: str
    # 学籍状态不对时的原文（空 = 状态没问题）
    status: str = ''
    # 缺哪些字段（中文名）
    missing: list[str] = field(default_factory=list)

    def messages(self) -> list[str]:
        """转成给老师看的几句人话。"""
        lines: list[str] = []
        if self.status != '':
            if is_blank(self.status):
                lines.append('学籍状态没有填（只有「在校」才能开在校证明）')
            else:
                lines.append(f'学籍状态是「{self.status}」，只有「在校」才能开在校证明')
        if self.missing:
            lines.append('缺少：' + '、'.join(self.missing))
        return lines


def check_student(
    student: CertificateStudent,
    status: str,
    template: str,
    cert_date: date,
) -> StudentProblem | None:
    """
    单个学生能不能开这份证明。能开返回 None。

    @param status 学籍状态原文（`enroll_status`，如「在校」「休学」）
    """
    problem = StudentProblem(
        student_no=student.student_no,
        name=student.name,
    )
    ok = True

    # ① 学籍状态：只有「在校」
    if is_blank(status) or status.strip() not in ALLOWED_ENROLL_STATUS:
        problem.status = '' if is_blank(status) else status.strip()
        ok = False

    # ② 必填字段：只查这个模板用到的
    for name in TEMPLATE_REQUIRED_FIELDS.get(template, ()):
        if is_blank(student.value_for(name, cert_date)):
            problem.missing.append(FIELD_LABELS.get(name, name))
            ok = False

    return None if ok else problem


@dataclass
class CertificateStudent:
    """生成证明用到的字段。"""

    name: str = ''
    gender: str = ''
    nation: str = ''
    id_card: str = ''
    student_no: str = ''
    college: str = ''
    major: str = ''
    school_length: str = ''
    enroll_year: str = ''
    enroll_month: str = ''
    # 学籍状态原文（`enroll_status`）。**不印在证明上**，只用来判断能不能开。
    enroll_status: str = ''

    @classmethod
    def from_row(cls, row: Any) -> 'CertificateStudent':
        """从 Student 模型或 dict 取值（两种都支持，后端各处都用得上）。"""
        def get(*keys: str) -> str:
            for key in keys:
                value = row.get(key) if isinstance(row, dict) else getattr(row, key, None)
                if value is not None and str(value).strip() != '':
                    return str(value).strip()
            return ''

        return cls(
            name=get('name'),
            gender=get('gender'),
            nation=get('nation'),
            id_card=get('id_card', 'idCard'),
            student_no=get('student_no', 'studentNo'),
            college=get('college'),
            major=get('major'),
            school_length=get('school_length', 'schoolLength'),
            enroll_year=get('enroll_year', 'enrollYear'),
            enroll_month=get('enroll_month', 'enrollMonth'),
            enroll_status=get('enroll_status', 'enrollStatus'),
        )

    def value_for(self, field: str, cert_date: date) -> str:
        """取占位符对应的值。"""
        if field == 'cert_date':
            return f'{cert_date.year}年{cert_date.month}月{cert_date.day}日'
        if field == 'school_length':
            # 库里的学制存成「2年」「3年」，模板写的是「{@学制@} 年」
            # 不去掉末尾的年字会印成「2年 年」。
            #
            # 「(五)」是五年制的内部简写。真实数据里 schoolLength 已经准
            # （用户确认过），所以**只在学制为空时**用括号里的「五」兜底。
            length = self.school_length.removesuffix('年').strip()
            if length == '' and FIVE_YEAR_PATTERN.search(self.major):
                return '5'
            return length
        if field in ('enroll_year',):
            # 库里的入学年级存成「2022级」（带"级"字），模板写的是「{@入学年级@} 级」
            # 不去掉会印成「2022级 级」（已踩过）。
            return self.enroll_year.removesuffix('级').strip()
            # 库里的入学年级存成「2022级」（带"级"字），模板写的是「{@入学年级@} 级」
            # 不去掉会印成「2022级 级」（已踩过）。
            return self.enroll_year.removesuffix('级').strip()
        if field == 'enroll_month_num':
            # 库里的入学报到月存成 2024-09，模板写的是「{@录取月@} 月」，
            # 月份不要前导零。
            if '-' in self.enroll_month:
                month = self.enroll_month.split('-', 1)[1]
                return month.lstrip('0') or month
            return self.enroll_month
        if field == 'major':
            return clean_major_name(self.major)
        return getattr(self, field, '')


# 括号里只写「五」/「五年」/「5」的，是五年制的内部简写
FIVE_YEAR_PATTERN = re.compile(r'[(（]\s*(?:五|五年|5)\s*[)）]')

# 匹配中英文括号及其内容
_BRACKET_PATTERN = re.compile(r'[(（][^)）]*[)）]')


def clean_major_name(major: str) -> str:
    """
    去掉专业名里**内部备注**的括号内容，得到对外用的标准专业名。

    ## 为什么要去

    学校内部为了区分办学形式，专业名后面会带备注：

        大数据技术(黄冈教育)        ← 校企合作
        汽车制造与试验技术(五)       ← 五年制
        计算机网络技术(五)

    这些是**内部管理用的**，不该印在正式公文上。对外（办贷款、征兵、
    签证）认的是教育部的标准专业名。

    ## 「五」（五年制）的信息会不会丢

    不会 —— 学制是**单独的字段**（`schoolLength`），模板里写的是
    「{@学制@} 制专科」，会印成「5 制专科」。专业名里不用再重复。
    （真实数据里 schoolLength 是准的，用户已确认。）

    ## 只摘括号，不做别的清洗

    不改标准名本身的写法，只把括号那段摘掉；摘完去掉多余空格。
    """
    if not major:
        return ''
    cleaned = _BRACKET_PATTERN.sub('', major)
    # 括号被摘掉后可能留下多余空格（「大数据技术 （合作）」→「大数据技术  」）
    return re.sub(r'\s+', ' ', cleaned).strip()


def _replace_in_paragraph(paragraph: Any, replacements: dict[str, str]) -> int:
    """
    在**一个段落**里替换所有占位符，只改文字不碰格式。

    ## 为什么要按「整段文字」定位

    占位符可能被拆成多个 run（老生版里 `{@学生身份证@}` 就是 5 个）。
    按单个 run 匹配会漏掉。

    做法：
      1. 把整段所有 run 的文字拼起来，得到 `full`
      2. 在 `full` 里找占位符，算出它在**字符层面**的 [start, end)
      3. 把 [start, end) 映射回 run 区间
      4. 把替换值写进区间第一个 run（格式跟着它），其余 run 的文字删掉对应部分

    @returns 替换了几处
    """
    runs = paragraph.runs
    if not runs:
        return 0

    # 每个 run 在整段文字里的起止位置
    spans: list[tuple[int, int]] = []
    cursor = 0
    for run in runs:
        length = len(run.text)
        spans.append((cursor, cursor + length))
        cursor += length
    full = ''.join(run.text for run in runs)

    # 找所有占位符（从后往前替换，避免前面的替换影响后面的位置）
    hits: list[tuple[int, int, str]] = []
    for placeholder, value in replacements.items():
        start = 0
        while True:
            index = full.find(placeholder, start)
            if index < 0:
                break
            hits.append((index, index + len(placeholder), value))
            start = index + len(placeholder)
    if not hits:
        return 0

    # 从后往前，保证下标有效
    hits.sort(key=lambda item: item[0], reverse=True)
    for start, end, value in hits:
        _apply_range(runs, spans, start, end, value)
        # 替换后文字长度变了，后面的 spans 失效 —— 但我们是倒序处理，
        # 前面（更靠左）的位置不受影响，所以不用重算。

    return len(hits)


def _apply_range(runs: list[Any], spans: list[tuple[int, int]], start: int, end: int, value: str) -> None:
    """
    把段落文字里 [start, end) 这一段换成 value，同时保住 run 的格式。

    规则：**替换值写进覆盖 start 的那个 run**（它的字体/字号最接近原占位符），
    其它被覆盖的 run 只删掉属于自己的那部分文字。

    ## 下划线**保留**

    模板里的占位符是**带下划线的填空线** —— 实测 XML：

        run[1] ' '            下划线 = True
        run[2] '{@学生姓名@}'  下划线 = True
        run[3] ' '            下划线 = True

    也就是说 `{@学生姓名@}` 前后那两个空格本身也是下划线的一部分。
    填进去的值**也要带着下划线**（学校的证明就是这种格式：
    填的内容带横线，像手填的公文）。

    所以这里**一个字的格式都不改** —— 只换文字，下划线、字体、字号全部跟着
    原来的 run 走。替换值写进的那个 run 保留下划线，文字就自动继承。

    ## 唯一的例外：被拆开的占位符留下的空 run

    老生版里 `{@学生身份证@}` 被拆成 5 个 run（`{` `@` `学生身份证` `@` `}`）。
    替换后那 4 个 `{`/`@`/`}` 会变成空字符串，但**下划线还在**，
    于是纸面上会多出一小截横线。

    处理：把这些**已经变空**的 run 的下划线关掉 ——
    它们本来就不该有可见宽度，留着下划线只是残渣。
    """
    written = False
    for run, (run_start, run_end) in zip(runs, spans):
        if run_end <= start or run_start >= end:
            continue   # 和替换区间不相交
        text = run.text
        local_start = max(0, start - run_start)
        local_end = min(len(text), end - run_start)
        if written:
            # 后续被覆盖的 run：只删掉这部分
            run.text = text[:local_start] + text[local_end:]
        else:
            # 第一个被覆盖的 run：放入新值（**保持它的下划线**）
            run.text = text[:local_start] + value + text[local_end:]
            written = True

    # 只清理「被拆开的占位符留下的空 run」的下划线，
    # 别的一律不动 —— 占位符本身和前后空格的下划线都是填空线，要留着。
    first_index = next(
        (index for index, (rs, re_) in enumerate(spans) if re_ > start and rs < end),
        None,
    )
    if first_index is None:
        return
    last_index = next(
        (index for index in range(len(spans) - 1, -1, -1)
         if spans[index][1] > start and spans[index][0] < end),
        first_index,
    )
    for index in range(first_index, last_index + 1):
        if 0 <= index < len(runs):
            residue = runs[index]
            # 只清「已经被替换算法弄成空字符串」的 run
            if residue.text == '' and residue.font.underline:
                residue.font.underline = False


def fill_template(
    template: str,
    student: CertificateStudent,
    cert_date: date,
) -> Any:
    """
    打开模板 → 替换占位符 → 返回 Document 对象（还没存盘）。

    @param template 'freshman' 或 'senior'
    """
    from docx import Document

    path = TEMPLATE_DIR / TEMPLATE_FILES[template]
    if not path.exists():
        raise FileNotFoundError(f'模板不存在：{path}')

    document = Document(str(path))

    # 占位符有两种写法：{@xxx@} 和 {xxx}
    placeholders: dict[str, str] = {}
    for name, field in PLACEHOLDER_FIELDS.items():
        value = student.value_for(field, cert_date)
        placeholders[f'{{@{name}@}}'] = value
        placeholders[f'{{{name}}}'] = value

    # 正文在普通段落里
    for paragraph in document.paragraphs:
        _replace_in_paragraph(paragraph, placeholders)

    # ⚠️ **落款那行实际是表格，不是段落**：
    #
    #     表0 行0 列0: '（{@二级学院名称@}）'
    #     表0 行0 列1: '（学籍专用章）'
    #
    # Word 里常用「无边框表格」做对齐，看着像一行文字，其实是表格。
    # 只遍历 document.paragraphs 会漏掉它 —— 实测残留了没被替换的
    # `{@二级学院名称@}`，直接印在纸上。
    for table in document.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    _replace_in_paragraph(paragraph, placeholders)
                # 单元格里还可能有嵌套表格（本模板没有，防御性处理）
                for nested in cell.tables:
                    for nested_row in nested.rows:
                        for nested_cell in nested_row.cells:
                            for paragraph in nested_cell.paragraphs:
                                _replace_in_paragraph(paragraph, placeholders)

    return document


def _find_soffice() -> str | None:
    """找 LibreOffice（Linux 容器里的首选方案）。"""
    for name in ('soffice', 'libreoffice'):
        found = shutil.which(name)
        if found:
            return found
    for path in (
        r'C:\Program Files\LibreOffice\program\soffice.exe',
        r'C:\Program Files (x86)\LibreOffice\program\soffice.exe',
    ):
        if Path(path).exists():
            return path
    return None


def docx_to_pdf(docx_bytes: bytes) -> bytes:
    """
    docx → PDF。

    ## 优先用 LibreOffice

    它跨平台、能被容器化、命令行调用稳定，不依赖 Office 授权。
    服务器上装一次就够。

    ## 没有 LibreOffice 时退回 Word COM

    只在开发机（装了 Office/WPS）上可用。
    **正式服务器要装 LibreOffice**，否则这条会失败。

    ## 为什么不用浏览器

    浏览器打不开 .docx —— 那是 ZIP 包，不是网页。
    """
    with tempfile.TemporaryDirectory(prefix='cert-') as workdir:
        work = Path(workdir)
        source = work / 'cert.docx'
        source.write_bytes(docx_bytes)

        soffice = _find_soffice()
        if soffice is not None:
            result = subprocess.run(
                [soffice, '--headless', '--norestore',
                 '--convert-to', 'pdf', '--outdir', str(work), str(source)],
                capture_output=True, timeout=180, check=False,
            )
            produced = work / 'cert.pdf'
            if not produced.exists():
                detail = (result.stderr or b'').decode('utf-8', 'ignore')[:300]
                raise RuntimeError(f'LibreOffice 转换失败：{detail or "没有产出 PDF"}')
            return produced.read_bytes()

        # ---- 退回 Word COM ----
        try:
            import pythoncom       # pywin32：COM 线程初始化
            import win32com.client
        except ImportError as exc:
            raise RuntimeError(
                '没找到 LibreOffice，也没有 pywin32，无法把 docx 转成 PDF。'
                '请安装 LibreOffice（推荐），或 pip install pywin32 并在装了 Word 的机器上运行。'
            ) from exc

        # ⚠️ **必须先 CoInitialize**。
        #
        # Word COM 是 COM 对象，要求**每个线程**先初始化。
        # FastAPI 的同步接口跑在线程池里，每次请求可能落到**不同的线程** ——
        # 第一次能成功，第二次就报「尚未调用 CoInitialize」（实测踩到：
        # 同一进程里先调一个模板成功、再调另一个就 500）。
        pythoncom.CoInitialize()
        word = None
        try:
            word = win32com.client.Dispatch('Word.Application')
            word.Visible = False
            word.DisplayAlerts = 0
            doc = word.Documents.Open(str(source), False, True)
            try:
                # 17 = wdExportFormatPDF
                doc.ExportAsFixedFormat(str(work / 'cert.pdf'), 17)
            finally:
                doc.Close(0)
        finally:
            if word is not None:
                try:
                    word.Quit()
                except Exception:  # noqa: BLE001 —— 已经坏了就别再抛
                    pass
            pythoncom.CoUninitialize()

        produced = work / 'cert.pdf'
        if not produced.exists():
            raise RuntimeError('Word 没有产出 PDF 文件')
        return produced.read_bytes()


def build_pdf(
    students: list[CertificateStudent],
    template: str,
    cert_date: date,
    *,
    skip_check: bool = False,
) -> bytes:
    """
    生成一份 PDF：**每名学生一页**。

    ## 为什么合并成一个文档

    一个班几十人，老师要打印的话，一个 PDF 比几十个文件方便得多。
    合并是用 python-docx 把多个 Document 的正文拼起来 ——
    但那样做会丢失页面设置，所以改用「复制段落元素」的方式：

      1. 以第一个学生填好的文档为底
      2. 其余学生：填好模板后，往底稿末尾插入**分页符**，再把正文元素搬过来

    ## 生成前会再校验一次

    接口层（`api/certificates.py`）已经查过一遍，这里再守一道 ——
    因为**校验和生成是两个入口**，以后谁直接调 `build_pdf` 也不会漏掉。
    `skip_check=True` 只给测试用。

    @raises ValueError 有学生不合格（消息里列出具体人和原因）
    """
    from copy import deepcopy
    from docx.enum.text import WD_BREAK

    if not students:
        raise ValueError('没有可生成的学生')

    if not skip_check:
        problems: list[str] = []
        for student in students:
            problem = check_student(student, student.enroll_status, template, cert_date)
            if problem is not None:
                who = f'{problem.name}（{problem.student_no}）'
                problems.append(who + '：' + '；'.join(problem.messages()))
        if problems:
            raise ValueError('；'.join(problems))

    base = fill_template(template, students[0], cert_date)

    for student in students[1:]:
        extra = fill_template(template, student, cert_date)
        # 分页：在底稿末尾加一个分页符段落
        base.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
        # 把额外文档的正文段落/表格元素整段搬过来（保留原有的 run 格式）
        body = base.element.body
        for child in list(extra.element.body):
            # 跳过 sectPr（那是页面设置，底稿已经有了）
            if child.tag.endswith('}sectPr'):
                continue
            body.insert(len(body) - 1, deepcopy(child))

    import io
    buffer = io.BytesIO()
    base.save(buffer)
    return docx_to_pdf(buffer.getvalue())
