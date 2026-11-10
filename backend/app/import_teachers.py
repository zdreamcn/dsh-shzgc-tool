"""
批量导入老师账号（工号 + 姓名 + 班级）。

## 模板只有三列

| 工号 | 姓名 | 班级 |
|---|---|---|
| 2024001 | 张老师 | 学前高25-2班 |
| 2024001 | 张老师 | 康养高26班 |

**一个老师带多个班就写多行**，按工号聚合。
不写密码列 —— 初始密码统一等于工号，由 `must_change_password` 逼他首次登录改掉。

## 为什么密码等于工号还能接受

工号是**公开信息**（课表上有、通知里有、同事之间都知道）。
所以「密码=工号」等于没有密码 —— 任何人拿工号就能登进去看学生身份证。

这个设计能成立，**完全依赖 `must_change_password`**：
  · 导入时 `must_change_password = True`
  · 登录后除「改密码」外的接口全部 403
  · 改密码时**不允许改成工号**（见 `api/account.py`）

也就是说：账号从建好到老师第一次登录这段时间是可登的，
一旦他登录过就必须改密码，之后工号就不再是密码。

## 班级严格匹配

班级名对不上**直接报错**，不猜。但会列出「最像的几个」，
管理员能一眼看出是打错字还是选错了班。
"""
from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from difflib import get_close_matches
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models_sql import Account, AccountClass, DictNode, DictVersion
from .security import hash_password

# Excel 列名（表头）。允许带不带星号 —— 老师可能从别的模板复制过来。
HEADER_STUDENT_NO = ('工号', '工号 *', '账号', '账号 *')
HEADER_NAME = ('姓名', '姓名 *', '教师姓名')
HEADER_CLASS = ('班级', '班级 *', '所带班级')

# 工号/姓名长度上限，防止异常输入撑爆数据库或日志
MAX_FIELD = 64


@dataclass
class ImportRowError:
    """一条失败记录。行号是 Excel 里的真实行号（从 2 开始，1 是表头）。"""

    row: int
    message: str


@dataclass
class ImportResult:
    """导入结果。"""

    created: int = 0
    updated: int = 0
    unchanged: int = 0
    failed: int = 0
    errors: list[ImportRowError] = field(default_factory=list)
    # 每个账号最终带几个班（给界面显示"张老师：2 个班"）
    granted: list[dict[str, Any]] = field(default_factory=list)


def _pick_header(headers: dict[str, int], candidates: tuple[str, ...]) -> str | None:
    """从表头里找第一个匹配的列名。"""
    for name in candidates:
        if name in headers:
            return name
    return None


def _clean(value: Any) -> str:
    """单元格取值：转字符串、去首尾空白。"""
    if value is None:
        return ''
    text = str(value).strip()
    # Excel 里工号常被存成数字，2024001.0 这种要还原
    if re.fullmatch(r'\d+\.0', text):
        text = text[:-2]
    return text


def load_class_index(db: Session) -> tuple[dict[str, uuid.UUID], list[str]]:
    """
    当前字典版本下的「班级名 → 节点 id」。

    只取 `kind='class'` 的节点 —— 学院/专业同名时不会误配。
    """
    version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
    if version is None:
        return {}, []
    rows = db.execute(
        select(DictNode.name, DictNode.id).where(
            DictNode.version_id == version.id,
            DictNode.kind == 'class',
        )
    ).all()
    index = {name: node_id for name, node_id in rows}
    return index, sorted(index)


def _suggest(name: str, candidates: list[str]) -> str:
    """
    给「对不上的班级名」提几个最像的。

    为什么需要：老师填的名字可能是「学前25-2班」，少个「高」字；
    只报「不存在」会让他翻遍整张字典。给出最像的三个，
    一眼就知道差在哪。
    """
    close = get_close_matches(name, candidates, n=3, cutoff=0.4)
    return ' / '.join(close) if close else ''


def parse_teacher_rows(
    data: bytes,
    db: Session,
    allowed_classes: frozenset[str] | None = None,
) -> tuple[dict[str, dict[str, Any]], list[ImportRowError]]:
    """
    解析 Excel：按工号聚合。

    @param allowed_classes 非管理员导入时要限制（管理员传 None）
    @returns (工号 → {name, row, classes}, 错误列表)

    ## 聚合规则

    同一工号多行是**正常**的（一个老师带多个班），合并成一个账号。
    但如果同名多行里**姓名不一致**，说明表填错了 —— 报错不猜。
    """
    from openpyxl import load_workbook
    from io import BytesIO

    workbook = load_workbook(BytesIO(data), data_only=True)
    sheet = workbook.active
    if sheet is None:
        return {}, [ImportRowError(row=1, message='文件里没有工作表')]

    # 表头
    headers: dict[str, int] = {}
    for column in range(1, (sheet.max_column or 0) + 1):
        value = _clean(sheet.cell(row=1, column=column).value)
        if value != '':
            headers[value] = column

    key_student_no = _pick_header(headers, HEADER_STUDENT_NO)
    key_name = _pick_header(headers, HEADER_NAME)
    key_class = _pick_header(headers, HEADER_CLASS)
    if key_student_no is None or key_name is None or key_class is None:
        return {}, [ImportRowError(
            row=1,
            message='表头不全：需要「工号」「姓名」「班级」三列。'
                    '请先下载导入模板。',
        )]

    class_index, class_names = load_class_index(db)
    teachers: dict[str, dict[str, Any]] = {}
    errors: list[ImportRowError] = []

    for row_number in range(2, (sheet.max_row or 1) + 1):
        student_no = _clean(sheet.cell(row=row_number, column=headers[key_student_no]).value)
        name = _clean(sheet.cell(row=row_number, column=headers[key_name]).value)
        class_name = _clean(sheet.cell(row=row_number, column=headers[key_class]).value)

        # 整行空白：跳过（表格末尾常有空行）
        if student_no == '' and name == '' and class_name == '':
            continue

        if student_no == '':
            errors.append(ImportRowError(row=row_number, message='工号不能为空'))
            continue
        if len(student_no) > MAX_FIELD:
            errors.append(ImportRowError(row=row_number, message=f'工号过长（超过 {MAX_FIELD} 字）'))
            continue
        if name == '':
            errors.append(ImportRowError(row=row_number, message='姓名不能为空'))
            continue
        if len(name) > MAX_FIELD:
            errors.append(ImportRowError(row=row_number, message=f'姓名过长（超过 {MAX_FIELD} 字）'))
            continue
        if class_name == '':
            errors.append(ImportRowError(row=row_number, message='班级不能为空'))
            continue

        if class_name not in class_index:
            hint = _suggest(class_name, class_names)
            errors.append(ImportRowError(
                row=row_number,
                message=f'班级「{class_name}」不存在'
                        + (f'；你是不是想写：{hint}' if hint != '' else ''),
            ))
            continue

        # 权限：分配给别人班的人不能把班授给老师
        if allowed_classes is not None and class_name not in allowed_classes:
            errors.append(ImportRowError(
                row=row_number,
                message=f'无权分配「{class_name}」这个班（它不在你的授权范围内）',
            ))
            continue

        entry = teachers.get(student_no)
        if entry is None:
            teachers[student_no] = {
                'name': name,
                'row': row_number,
                'classes': [class_name],
            }
        else:
            if entry['name'] != name:
                errors.append(ImportRowError(
                    row=row_number,
                    message=f'工号 {student_no} 在第 {entry["row"]} 行写的是「{entry["name"]}」，'
                            f'这里写的是「{name}」—— 同一个人姓名要一致',
                ))
                continue
            if class_name not in entry['classes']:
                entry['classes'].append(class_name)

    return teachers, errors


def apply_teachers(
    teachers: dict[str, dict[str, Any]],
    db: Session,
    allowed_classes: frozenset[str] | None = None,
    dry_run: bool = False,
) -> ImportResult:
    """
    把解析结果写库。

    ## 已存在的工号怎么处理

    **更新班级，不重置密码。**
    以表为准补齐班级（表里有的加上，没列出的**保留** —— 和"表里没有的不删"一致）。

    为什么不重置密码：管理员重导一遍名单很常见（补几个人、改几个班），
    如果每次都把密码改回工号，已改过密码的老师会被踢回"工号=密码"状态，
    而且他本人不知道自己的密码变了。

    忘记密码要用**单独的重置功能**，不能和批量导入混在一起 ——
    那是刻意操作，不该是重导名单的副作用。
    """
    class_index, _names = load_class_index(db)
    result = ImportResult()

    for student_no, entry in teachers.items():
        account = db.scalar(select(Account).where(Account.username == student_no))

        try:
            if account is None:
                # ---- 新建 ----
                account = Account(
                    username=student_no,
                    # 初始密码 = 工号。登录后 `must_change_password` 会逼他改掉，
                    # 改的时候不允许再改回工号（见 api/account.py）。
                    password_hash=hash_password(student_no),
                    display_name=entry['name'],
                    role='teacher',
                    # 首次登录必须改密码 —— 这是"密码=工号"能成立的前提
                    must_change_password=True,
                    source='import',
                )
                db.add(account)
                db.flush()   # 拿到 id
                result.created += 1
            else:
                # ---- 已存在：只补名字和班级 ----
                changed = False
                if entry['name'] != '' and account.display_name != entry['name']:
                    account.display_name = entry['name']
                    changed = True
                if changed:
                    result.updated += 1
                else:
                    result.unchanged += 1

            # ---- 班级授权（补齐，不删除）----
            existing_ids = set(db.scalars(
                select(AccountClass.class_node_id).where(AccountClass.account_id == account.id)
            ).all())
            for class_name in entry['classes']:
                node_id = class_index.get(class_name)
                if node_id is None or node_id in existing_ids:
                    continue
                if allowed_classes is not None and class_name not in allowed_classes:
                    continue
                db.add(AccountClass(account_id=account.id, class_node_id=node_id))
                existing_ids.add(node_id)

            result.granted.append({
                'studentNo': student_no,
                'name': entry['name'],
                'classes': entry['classes'],
                'action': 'created' if result.created > 0 and account.source == 'import'
                          and account.must_change_password else 'updated',
            })
        except Exception as exc:  # noqa: BLE001 —— 单条失败不能拖垮整批
            db.rollback()
            result.failed += 1
            result.errors.append(ImportRowError(
                row=entry['row'],
                message=f'保存失败：{exc}',
            ))

    if not dry_run:
        db.commit()
    else:
        db.rollback()

    return result
