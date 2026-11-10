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

import json
import uuid
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import get_current_user, require_password_changed
from ..permissions import class_scope_condition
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
    _user=Depends(require_password_changed),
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
    mode: str = Form('auto'),
    dry_run: str = Form(''),
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> dict:
    """
    上传 Excel，**真正导入**。

    正确的行入库，错误的行跳过并把原因一并返回。
    返回结构里带 `errors`，前端可以据此生成「错误明细.xlsx」。

    ## 参数

    | 参数 | 取值 | 说明 |
    |---|---|---|
    | `mode`     | `auto`（默认） / `create` | auto = 按**身份证号**自动判断新增/更新/跳过；create = 只新增，撞车报错 |
    | `dry_run`  | `1` 表示只统计不写库 | 给界面「预演」用 |

    ## 为什么默认 auto

    老师的工作流是「导出 → 改 → 整张传回」，传回来的是这批学生的完整状态。
    不需要他先想"这次是新增还是更新"，系统看身份证号就知道。
    界面上的模式选择按钮因此去掉了。

    ## dry_run 怎么做到不写库

    跑完全部行后**整体 rollback**。注意 `run_import` 内部每 BATCH_SIZE 行会
    commit 一次 —— 所以 dry_run 时把批量提交掐掉（见下面的 `db.commit` 收尾），
    改为最后统一回滚。
    """
    # 兼容旧调用方：传 upsert 也按 auto 处理（两者行为一致）
    upload_mode = 'create' if mode == 'create' else 'auto'
    preview_only = dry_run not in ('', '0', 'false', 'False')

    data = await _read_upload(file)
    nodes, values = _load_dict(db)

    def work():
        try:
            return run_import(
                data, db, nodes, values,
                mode=upload_mode, dry_run=preview_only,
                # 管理员 scoped_class_names 返回 None（不限）
                allowed_classes=None if user.is_admin else frozenset(user.classes),
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    # 逐行入库是阻塞操作，丢线程池（否则会占住事件循环，见 preview 的注释）
    result = await run_in_threadpool(work)
    if preview_only:
        # 预演：run_import 内部已跳过 commit，这里再整体回滚，确保一条都没落库
        db.rollback()
        payload = _serialize_result(result)
        payload['dryRun'] = True
        return payload
    return _serialize_result(result)


def _parse_failed_rows(raw: str) -> list[dict] | None:
    """
    解析前端带上来的 `failed_rows`。

    形状（前端 `result.errors` 原样传上来）：
        [{"row": 56, "errors": [{"field": "户口本地址市", "message": "…"}]}, …]

    - 空串 / 解析失败 → 返回 None，表示"没给"，走回退路径（重新校验）
    - 有内容 → 返回规整后的列表，行号非法的条目丢弃

    为什么要容忍坏数据而不是直接 400：这份东西只影响"明细文件长什么样"，
    不该因为前端多传了个怪字段就整个下载失败。
    """
    text = (raw or '').strip()
    if text == '':
        return None
    try:
        parsed = json.loads(text)
    except ValueError:
        return None
    if not isinstance(parsed, list):
        return None

    out: list[dict] = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        try:
            row_number = int(item.get('row', 0))
        except (TypeError, ValueError):
            continue
        if row_number < 2:
            continue
        errs: list[tuple[str, str]] = []
        for err in item.get('errors') or []:
            if not isinstance(err, dict):
                continue
            field = str(err.get('field') or '').strip()
            message = str(err.get('message') or '').strip()
            if field == '' and message == '':
                continue
            errs.append((field, message))
        if errs:
            out.append({'row': row_number, 'errors': errs})
    # 有内容但全被过滤掉，等同于没给
    return out or None


@router.post('/error-report')
async def error_report(
    file: UploadFile = File(...),
    failed_rows: str = Form(''),
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> Response:
    """
    在**老师上传的原文件**上标色，返回「失败明细.xlsx」。

    ## 效果

      1. 「学生数据」表：**删掉已成功的行**，只留失败行；出错的格子**红字**、整行**黄底**
      2. 插一个「错误说明」sheet，逐条列出「第几行 / 哪个字段 / 什么错」
      3. 其它 sheet 和原有格式**原样不动**

    老师改完「学生数据」**直接把这个文件重新上传**即可 ——
    列顺序、行号、格式都还是原样，不用对着另一份表改。

    ## 为什么**不再重新校验**

    以前这里会把文件重跑一遍 `validate_row` + `check_unique` 来生成明细。
    结果和界面对不上（用户反馈：界面显示失败 132 条，下载的明细却有 200 行）：

      导入时 200 行里有 68 行成功**并已入库**；
      点下载时重新查重，这 68 行因为「学号/身份证已存在」又变成失败，
      于是明细里 200 行全是错的，还多出一堆假的「重复」提示。

    现在改为：前端把**这一次导入的失败行号**（`failedRows`）一起传上来，
    后端只按这份名单删行、标色，不再查库。两边必然一致。

    没有 `failedRows` 时才回退到旧的重算行为（兼容还没刷新的老前端）。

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

        provided = _parse_failed_rows(failed_rows)
        if provided is not None:
            # ---- 前端给了失败行号：以它为准，**不查库、不重算** ----
            known_rows = {row_number for row_number, _row in rows}
            row_errors: list[RowError] = []
            for item in provided:
                row_number = item['row']
                if row_number not in known_rows:
                    continue
                for label, message in item['errors']:
                    row_errors.append(RowError(
                        row=row_number, field=label, column_letter='', message=message))
            if not row_errors:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail='这份文件没有错误，不需要失败明细。',
                )
            return build_error_report(data, row_errors)

        # ---- 没传（老前端 / 直接调接口）：回退到重新校验 ----
        existing = load_existing_unique(db, UNIQUE_FIELDS, Student)
        seen_in_batch: dict[str, dict[str, int]] = {}
        allowed = None if user.is_admin else frozenset(user.classes)

        row_errors: list[RowError] = []
        for row_number, row in rows:
            errors = validate_row(row, field_map, region_tree, nodes, values)
            # 班级权限要和 apply 用同一套规则 —— 否则明细会说"这行没问题"，
            # 但导入时却被拒，老师会以为系统出了 bug
            if allowed is not None:
                row_class = str(build_payload(row, nodes).get('className') or '').strip()
                if row_class not in allowed:
                    errors.append((
                        '班级', '',
                        f'无权导入「{row_class or "（空）"}」的学生，'
                        '你只能导入被分配班级的数据',
                    ))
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
        # 自动模式下的统计：更新了几条、几条原样未变
        'updated': result.updated,
        'unchanged': result.unchanged,
        # 每条更新的字段级变化（before/after）——
        # 只有数字的话，老师没法判断"我是不是改错地方了"
        'updatedRows': result.updated_rows,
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
    user=Depends(require_password_changed),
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
    user=Depends(require_password_changed),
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
    raw_classes = payload.get('classes') if isinstance(payload, dict) else None
    query = select(Student)

    # ⚠️ 班级权限必须在导出时也生效。
    #
    # 之前这里只按 ids 过滤，没有班级条件 ——
    # 老师只要往请求体里塞别人的学生 id，就能把全校数据导走。
    # 这是"列表挡了、导出没挡"的经典漏法。
    #
    # 顺序很重要：
    #   ① 先加班级范围（老师 = 自己的班，管理员 = 不限）
    #   ② 再按用户勾选的班级收窄
    #   ③ 最后按 ids 收窄（如果传了）
    # 这样即便请求里带了别人的学生，也会被 ① 过滤掉。
    scope = class_scope_condition(Student.class_name, user)
    if scope is not None:
        query = query.where(scope)

    # **班级必选**（需求）。
    #
    # 前端已经拦了一次，这里再拦一次 —— 前端校验挡不住直接调接口的人，
    # 而"不传班级 = 导出全部"是最容易出事的默认行为
    #（老师以为在导某个班，实际把全校导走了）。
    wanted = [
        str(item).strip()
        for item in (raw_classes if isinstance(raw_classes, list) else [])
        if str(item).strip() != ''
    ]
    if not wanted:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='请至少选择一个班级再导出',
        )
    query = query.where(Student.class_name.in_(wanted))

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
