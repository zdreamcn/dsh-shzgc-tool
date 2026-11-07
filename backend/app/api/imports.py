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
from fastapi.concurrency import run_in_threadpool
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

    def work():
        try:
            return run_import(data, db, nodes, values)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    # 逐行入库是阻塞操作，丢线程池（否则会占住事件循环，见 preview 的注释）
    result = await run_in_threadpool(work)
    return _serialize_result(result)


@router.post('/error-report')
async def error_report(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> Response:
    """
    在**老师上传的原文件**上标色，返回「失败明细.xlsx」。

    ## 效果

      1. 「学生数据」表：出错的格子**红字**，问题行**黄底**
      2. 插一个「错误说明」sheet，逐条列出「第几行 / 哪个字段 / 什么错」
      3. 其它 sheet 和原有格式**原样不动**

    老师改完「学生数据」**直接把这个文件重新上传**即可 ——
    列顺序、行号、格式都还是原样，不用对着另一份表改。

    ## 校验逻辑必须和 apply 一致

    这里重新跑一遍 `validate_row` + `check_unique`（同一套函数、同样的
    「先看单行校验过了才查重」顺序），所以标出来的行号和 apply 报的完全一样。

    ## 两个性能坑（已避开）

    1. `header_letters` 原来写在 for 循环里 —— 125 行就打开 Excel 125 次
    2. 整个函数在事件循环里同步跑 openpyxl，会导致服务假死
       （实测期间连 /api/health 都 25 秒无响应）
    """
    data = await _read_upload(file)
    nodes, values = _load_dict(db)
    field_map = load_field_map()
    region_tree = load_region_tree()

    def work() -> bytes:
        from ..api.students import UNIQUE_FIELDS
        from ..import_students import (
            RowError, build_payload, check_unique, load_existing_unique,
        )
        from ..models_sql import Student

        try:
            rows = read_rows(data)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        existing = load_existing_unique(db, UNIQUE_FIELDS, Student)
        seen_in_batch: dict[str, dict[str, int]] = {}

        row_errors: list[RowError] = []
        for row_number, row in rows:
            errors = validate_row(row, field_map, region_tree, nodes, values)
            if not errors:
                payload = build_payload(row, nodes)
                errors = check_unique(
                    payload, UNIQUE_FIELDS, existing, seen_in_batch, row_number)
            for label, _letter, message in errors:
                row_errors.append(RowError(
                    row=row_number, field=label, column_letter='', message=message))

        if not row_errors:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail='这份文件没有错误，不需要失败明细。',
            )

        return build_error_report(data, row_errors)

    report = await run_in_threadpool(work)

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
    """
    把 ImportResult 转成 JSON。

    `rows` 里带回**失败行的原始值**（表头 -> 值），
    前端据此生成「失败明细.xlsx」（红字 + 黄底）。
    没有它前端只能显示行号，老师还得回原表找。
    """
    # 按行分组错误，前端好显示
    by_row: dict[int, list[dict]] = {}
    for item in result.errors:
        by_row.setdefault(item.row, []).append({
            'field': item.field,
            'message': item.message,
        })

    original = dict(result.failed_rows)

    return {
        'success': result.success,
        'failed': result.failed,
        'createdIds': result.created_ids,
        'errors': [
            {
                'row': row,
                'errors': items,
                # 每一行错在哪些字段（前端按这个把格子标红）
                'fields': [item['field'] for item in items],
                # 这一行的原始数据
                'values': original.get(row, {}),
            }
            for row, items in sorted(by_row.items())
        ],
    }


# ---------------------------------------------------------------------------
# 批量上传照片
# ---------------------------------------------------------------------------

# 支持的图片格式（需求：jpg/jpeg/png/webp/bmp）
PHOTO_EXT = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/bmp': '.bmp',
}

# 单次最多传这么多张（保护浏览器和网络，一个班 50 人也够）
MAX_PHOTOS = 300


@router.post('/photos')
async def upload_photos(
    files: list[UploadFile] = File(...),
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> dict:
    """
    批量上传学生照片。

    ## 怎么知道哪张图是谁的

    按**文件名**匹配学生：

      1. 先按**身份证号**（`650102200501011234.jpg`）
      2. 匹配不到再按**学号**（`2025001.jpg`）

    照片本来就按身份证号命名（见 photos.py），所以第一种最常用。

    ## 匹配不到的怎么办

    **跳过、列出来**，不中断整批 —— 能传的先传进去。
    返回里带 `unmatched` 列表，前端显示「这几张没找到对应学生」。

    ## 已有照片

    **覆盖**（老师重新上传就是要更新）。
    """
    from pathlib import Path

    from sqlalchemy import select

    from ..config import get_settings
    from ..models_sql import Photo, Student

    if len(files) > MAX_PHOTOS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'一次最多传 {MAX_PHOTOS} 张，这次选了 {len(files)} 张，请分批上传。',
        )

    root = Path(get_settings().photo_dir)
    root.mkdir(parents=True, exist_ok=True)

    # 预先加载所有学生，按身份证号和学号建索引
    by_id_card: dict[str, Student] = {}
    by_student_no: dict[str, Student] = {}
    for student in db.scalars(select(Student)).all():
        if student.id_card:
            by_id_card[student.id_card.strip().upper()] = student
        if student.student_no:
            by_student_no[student.student_no.strip()] = student

    saved: list[dict] = []
    unmatched: list[dict] = []
    rejected: list[dict] = []

    for upload in files:
        filename = (upload.filename or '').strip()
        if filename == '':
            rejected.append({'file': '(空文件名)', 'reason': '没有文件名'})
            continue

        # 文件名去掉扩展名当匹配键
        stem = Path(filename).stem.strip()
        content_type = (upload.content_type or '').lower()

        # 格式检查：优先看 content-type，浏览器给不准时看扩展名
        ext = PHOTO_EXT.get(content_type)
        if ext is None:
            ext_by_name = Path(filename).suffix.lower()
            if ext_by_name in ('.jpg', '.jpeg'):
                ext = '.jpg'
            elif ext_by_name in ('.png', '.webp', '.bmp'):
                ext = ext_by_name
        if ext is None:
            rejected.append({
                'file': filename,
                'reason': f'不支持的格式（{content_type or Path(filename).suffix}）',
            })
            continue

        # 匹配学生：身份证号优先，学号兜底
        student = by_id_card.get(stem.upper())
        matched_by = 'idCard'
        if student is None:
            student = by_student_no.get(stem)
            matched_by = 'studentNo'
        if student is None:
            unmatched.append({'file': filename, 'reason': '找不到这个身份证号/学号的学生'})
            continue

        data = await upload.read()
        if len(data) == 0:
            rejected.append({'file': filename, 'reason': '文件是空的'})
            continue
        if len(data) > get_settings().photo_max_mb * 1024 * 1024:
            rejected.append({
                'file': filename,
                'reason': f'超过 {get_settings().photo_max_mb} MB',
            })
            continue

        # 文件名统一用**身份证号**（和单张上传一致）
        key = f'{student.id_card or student.id}{ext}'
        target = root / key

        # 覆盖前先把这个人同名的旧扩展名文件删掉（png→jpg 的情况）
        if student.photo and student.photo != key:
            old = root / student.photo
            if old.is_file():
                old.unlink(missing_ok=True)

        target.write_bytes(data)

        # 清掉旧记录再插新的（同名 object_key 会撞唯一索引，必须先 flush）
        olds = db.scalars(select(Photo).where(Photo.student_id == student.id)).all()
        for row in olds:
            db.delete(row)
        if olds:
            db.flush()

        db.add(Photo(
            student_id=student.id,
            object_key=key,
            mime_type=content_type or 'image/jpeg',
            size_bytes=len(data),
        ))
        student.photo = key
        db.commit()

        saved.append({
            'file': filename,
            'studentNo': student.student_no,
            'name': student.name,
            'photo': key,
            'matchedBy': matched_by,
            'size': len(data),
        })

    return {
        'total': len(files),
        'saved': len(saved),
        'unmatched': unmatched,
        'rejected': rejected,
        'items': saved,
    }


# ---------------------------------------------------------------------------
# 批量导出
# ---------------------------------------------------------------------------

@router.post('/export')
async def export_students(
    payload: dict,
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> Response:
    """
    导出学生数据 + 照片，打成一个 zip。

    ## 为什么放后端

    照片在**云端服务器磁盘**上。以前 Host 去读「本机 photos 目录」，
    结果一张都读不到 —— 导出的 zip 里只有 xlsx，没有 photos/ 文件夹。

    放后端就简单了：照片就在身边，直接读、直接打包。

    ## 请求体

    ```json
    { "fields": ["studentNo", "name", ...] , "ids": ["..."] }
    ```

    两个都可选：
      · `fields` 不传 = 导全部 71 个字段
      · `ids` 不传 = 导全部学生

    ## 产物

        学生数据.zip
          ├─ 学生数据.xlsx   ← 列和导入模板**一模一样**（84 列）
          └─ photos/
               ├─ 650102200501011234.jpg
               └─ ...
    """
    import uuid as uuid_module
    from datetime import date as date_module

    from sqlalchemy import select

    from ..export_students import build_export_zip
    from ..models_sql import Student

    raw_fields = payload.get('fields') if isinstance(payload, dict) else None
    fields = [str(item) for item in raw_fields] if isinstance(raw_fields, list) else None

    raw_ids = payload.get('ids') if isinstance(payload, dict) else None
    query = select(Student)
    if isinstance(raw_ids, list) and raw_ids:
        ids = []
        for item in raw_ids:
            try:
                ids.append(uuid_module.UUID(str(item)))
            except ValueError:
                continue
        if ids:
            query = query.where(Student.id.in_(ids))

    students = list(db.scalars(query.order_by(Student.student_no)).all())
    if not students:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='没有可导出的学生。',
        )

    # openpyxl 写文件和读照片都是阻塞操作，丢线程池（否则会占住事件循环）
    def work() -> tuple[bytes, int, int]:
        return build_export_zip(students, fields)

    data, photos, missing = await run_in_threadpool(work)

    filename = f'学生数据-{date_module.today().isoformat()}.zip'
    return Response(
        content=data,
        media_type='application/zip',
        headers={
            'content-disposition': (
                f"attachment; filename=\"students.zip\"; "
                f"filename*=UTF-8''{quote(filename)}"
            ),
            'cache-control': 'no-store',
            'x-photo-count': str(photos),
            'x-photo-missing': str(missing),
        },
    )
