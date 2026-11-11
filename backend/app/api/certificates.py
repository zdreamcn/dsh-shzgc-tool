"""
在校证明接口。

## 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET  | `/templates` | 可选的证明类型（界面上的两个单选项） |
| POST | `/generate`  | 按选定学生批量生成 PDF |

## 权限

- **必须登录**且**已改过初始密码**（`require_password_changed`）
- **班级范围照常生效**：老师只能给自己班的学生开证明
  —— 这里直接按 `Student.id.in_(ids)` 查，外面套上班级条件，
  和导出接口是同一个套路。
"""
from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..certificate import (
    TEMPLATE_LABELS, CertificateStudent, build_pdf, check_student, fill_template,
)
from ..db import get_db
from ..deps import require_password_changed
from ..models_sql import Student
from ..permissions import class_scope_condition

router = APIRouter(tags=['certificate'])

# 界面上显示的模板名（和学校现在的叫法一致）
#   freshman = 新生在学证明 → 学信网未注册学籍（刚报到）
#   senior   = 老生新版     → 在学证明
DISPLAY_LABELS = {
    'freshman': '学信网未注册学籍（刚报到）',
    'senior': '在学证明',
}

MAX_STUDENTS = 200   # 一次最多开这么多份，防止误选整校


@router.get('/templates')
def list_templates(_user=Depends(require_password_changed)) -> dict:
    """
    界面上的两个单选项。

    **顺序即默认值** —— 前端把第一个设为默认选中。
    用户要求「在学证明」排在前面且默认选中（在校证明用得更多）。
    """
    return {
        'ok': True,
        'templates': [
            {'id': key, 'label': DISPLAY_LABELS[key]}
            for key in ('senior', 'freshman')
        ],
    }


class GenerateIn(BaseModel):
    template: str = Field(..., description='freshman 或 senior')
    ids: list[str] = Field(..., min_length=1)


@router.post('/generate')
def generate(
    payload: GenerateIn,
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> Response:
    """
    按选定的学生生成一份 PDF（每名学生一页）。

    ## 为什么返回 PDF 而不是 docx

    老师要的是**打印**。PDF 打印出来排版不会因电脑不同而变，
    而 docx 换台机器可能字体就变了。

    ## 班级权限

    和导出一样：先套班级条件，再按 ids 收窄。
    老师就算手动构造别人的学生 id 也拿不到数据。
    """
    if payload.template not in TEMPLATE_LABELS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'未知的证明类型：{payload.template}',
        )
    if len(payload.ids) > MAX_STUDENTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'一次最多生成 {MAX_STUDENTS} 份，请分批。',
        )

    wanted: list[uuid.UUID] = []
    for raw in payload.ids:
        try:
            wanted.append(uuid.UUID(str(raw)))
        except (ValueError, TypeError):
            continue
    if not wanted:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='没有有效的学生')

    query = select(Student).where(Student.id.in_(wanted))
    scope = class_scope_condition(Student.class_name, user)
    if scope is not None:
        query = query.where(scope)

    students = list(db.scalars(query.order_by(Student.student_no)).all())
    if not students:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail='选中的学生不在你负责的班级里',
        )

    # 按学号排序，打印出来是班里的顺序，方便清点
    rows = [CertificateStudent.from_row(item) for item in students]

    # ① 生成前校验：学籍状态 + 必填字段
    #
    # 一次性把所有不合格的人都列出来 —— 不要让老师改一个、回来、
    # 再发现还有下一个。
    today = date.today()
    problems = [
        p for p in (
            check_student(row, row.enroll_status, payload.template, today)
            for row in rows
        )
        if p is not None
    ]
    if problems:
        # 用 422 + 结构化 detail，前端能逐条列出来
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                'code': 'certificate/students-not-eligible',
                'message': f'有 {len(problems)} 名学生不能开这份证明，请先补全资料。',
                'students': [
                    {
                        'studentNo': p.student_no,
                        'name': p.name,
                        'status': p.status,
                        'missing': p.missing,
                        'reasons': p.messages(),
                    }
                    for p in problems
                ],
            },
        )

    try:
        pdf = build_pdf(rows, payload.template, today)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'生成失败：{exc}',
        ) from exc

    filename = f'{DISPLAY_LABELS[payload.template]}-{date.today():%Y%m%d}.pdf'
    from urllib.parse import quote
    return Response(
        content=pdf,
        media_type='application/pdf',
        headers={
            'content-disposition': f"attachment; filename*=UTF-8''{quote(filename)}",
            'cache-control': 'no-store',
        },
    )


@router.post('/preview')
def preview(
    payload: GenerateIn,
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> dict:
    """
    预检：告诉前端「这些人能不能开」。

    界面在生成前调一次，能提前发现「选了不属于自己班的学生」
    或者「模板文件缺失」，不用等下载失败才知道。
    """
    wanted: list[uuid.UUID] = []
    for raw in payload.ids:
        try:
            wanted.append(uuid.UUID(str(raw)))
        except (ValueError, TypeError):
            continue
    if not wanted:
        return {'ok': False, 'error': '没有选择学生'}

    query = select(Student).where(Student.id.in_(wanted))
    scope = class_scope_condition(Student.class_name, user)
    if scope is not None:
        query = query.where(scope)
    found = list(db.scalars(query.order_by(Student.student_no)).all())

    denied = len(wanted) - len(found)
    today = date.today()
    problems = [
        p for p in (
            check_student(CertificateStudent.from_row(row), row.enroll_status,
                          payload.template, today)
            for row in found
        )
        if p is not None
    ]

    return {
        'ok': denied == 0 and len(problems) == 0,
        'count': len(found),
        'denied': denied,
        'error': '' if denied == 0 else f'有 {denied} 名学生不在你负责的班级里',
        'students': [
            {
                'studentNo': p.student_no,
                'name': p.name,
                'status': p.status,
                'missing': p.missing,
                'reasons': p.messages(),
            }
            for p in problems
        ],
    }
