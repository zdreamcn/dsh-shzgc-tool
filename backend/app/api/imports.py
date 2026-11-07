"""
批量导入 / 下载模板 接口。

## 两个端点

  GET  /api/import/template    下载空的导入模板（带联动下拉、校验、说明）
  POST /api/import/preview     上传 Excel，只校验不写库（返回预览）
  POST /api/import/apply       上传 Excel，校验并写库（跳过错误行）

## 为什么要 preview

老师上传后先看到「哪些行有问题」，确认无误再真正导入。
和以前「采集预览 → 确认」的设计一致，避免误操作。

## 错误明细

`preview` 和 `apply` 都会返回错误列表；前端可以再调
`GET /api/import/error-report?...` 下载带标红的 Excel。
不过更省事的做法是：**apply 时如果全失败，直接把错误报告返回**。
"""
from __future__ import annotations

import uuid
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import get_current_user
from ..import_students import (
    ImportResult, build_error_report, read_rows, run_import, validate_row,
    header_letters, load_field_map, load_region_tree,
)
from ..import_template import build_template
from ..models_sql import DictNode, DictValue, DictVersion

router = APIRouter(prefix='/import', tags=['import'])

# 上传大小上限（一个班几百人，2 MB 足够）
MAX_UPLOAD = 8 * 1024 * 1024


def _load_dict(db: Session) -> tuple[dict, dict]:
    """从库里读当前版本的字典（节点按 kind 分组 + 扁平值）。"""
    version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
    nodes: dict[str, list[dict]] = {}
    if version is not None:
        for row in db.scalars(
            select(DictNode).where(DictNode.version_id == version.id)
        ).all():
            nodes.setdefault(row.kind, []).append({
                'id': str(row.id),
                'name': row.name,
                'parentId': str(row.parent_id) if row.parent_id else '',
                'sortOrder': row.sort_order,
            })
        for items in nodes.values():
            items.sort(key=lambda n: (n.get('sortOrder', 0), n['name']))

    values: dict[str, list[str]] = {}
    for row in db.scalars(
        select(DictValue).order_by(DictValue.category, DictValue.sort_order)
    ).all():
        values.setdefault(row.category, []).append(row.value)

    return nodes, values


@router.get('/template')
def download_template(
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> Response:
    """
    下载导入模板。

    每次请求都**实时从库里读字典** —— 教务处新加了班级，老师下次下载就能选到。
    """
    nodes, values = _load_dict(db)
    if not nodes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='字典还没导入，无法生成模板。请先导入字典。',
        )

    data = build_template(nodes, values)
    filename = '学生导入模板.xlsx'
    return Response(
        content=data,
        media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        headers={
            'content-disposition': (
                f"attachment; filename=\"template.xlsx\"; "
                f"filename*=UTF-8''{quote(filename)}"
            ),
            'cache-control': 'no-store',
        },
    )


@router.post('/preview')
async def preview_import(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> dict:
    """
    上传 Excel，**只校验不写库**。

    返回每行的校验结果，前端显示成一份清单让老师确认。
    """
    data = await _read_upload(file)
    nodes, values = _load_dict(db)
    field_map = load_field_map()
    region_tree = load_region_tree()

    try:
        rows = read_rows(data)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    items = []
    good = 0
    for row_number, row in rows:
        errors = validate_row(row, field_map, region_tree, nodes, values)
        if errors:
            items.append({
                'row': row_number,
                'ok': False,
                'errors': [{'field': label, 'message': message}
                           for label, _letter, message in errors],
            })
        else:
            good += 1
            items.append({
                'row': row_number,
                'ok': True,
                'name': row.get('姓名', ''),
                'studentNo': row.get('学号', ''),
                'errors': [],
            })

    return {
        'total': len(rows),
        'ok': good,
        'failed': len(rows) - good,
        'items': items,
    }


@router.post('/apply')
async def apply_import(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> dict:
    """
    上传 Excel，**真正导入**。

    正确的行入库，错误的行跳过并把原因一并返回。
    返回结构里带 `errors`，前端可以据此生成「错误明细.xlsx」。
    """
    data = await _read_upload(file)
    nodes, values = _load_dict(db)

    try:
        result = run_import(data, db, nodes, values)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    return _serialize_result(result)


@router.post('/error-report')
async def error_report(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> Response:
    """
    生成「错误明细.xlsx」：原表 + 标红出错单元格 + 标黄整行。

    老师下载后直接在**这个文件**上改，改完重新上传。
    """
    data = await _read_upload(file)
    nodes, values = _load_dict(db)
    field_map = load_field_map()
    region_tree = load_region_tree()

    try:
        rows = read_rows(data)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    collected = []
    for row_number, row in rows:
        errors = validate_row(row, field_map, region_tree, nodes, values)
        letters = header_letters(data)
        for label, _letter, message in errors:
            collected.append((row_number, label, message, letters.get(label, '')))

    if not collected:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='这份文件没有错误，不需要错误报告。',
        )

    # 转成 build_error_report 要的结构
    from ..import_students import RowError
    row_errors = [
        RowError(row=row_number, field=label, column_letter=letter, message=message)
        for row_number, label, message, letter in collected
    ]
    report = build_error_report(data, row_errors, header_letters(data))

    filename = '错误明细.xlsx'
    return Response(
        content=report,
        media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        headers={
            'content-disposition': (
                f"attachment; filename=\"errors.xlsx\"; "
                f"filename*=UTF-8''{quote(filename)}"
            ),
            'cache-control': 'no-store',
        },
    )


async def _read_upload(file: UploadFile) -> bytes:
    """读上传的文件，限制大小、检查扩展名。"""
    name = (file.filename or '').lower()
    if not name.endswith(('.xlsx', '.xlsm')):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='只支持 .xlsx 文件（用下载的模板填写）。',
        )

    data = await file.read()
    if len(data) > MAX_UPLOAD:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'文件太大（{len(data) // 1024 // 1024} MB），上限 {MAX_UPLOAD // 1024 // 1024} MB',
        )
    if len(data) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail='文件是空的。',
        )
    return data


def _serialize_result(result: ImportResult) -> dict:
    """把 ImportResult 转成 JSON。"""
    # 按行分组错误，前端好显示
    by_row: dict[int, list[dict]] = {}
    for item in result.errors:
        by_row.setdefault(item.row, []).append({
            'field': item.field,
            'message': item.message,
        })

    return {
        'success': result.success,
        'failed': result.failed,
        'createdIds': result.created_ids,
        'errors': [
            {'row': row, 'errors': items}
            for row, items in sorted(by_row.items())
        ],
    }
