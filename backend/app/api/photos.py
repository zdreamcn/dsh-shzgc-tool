"""
照片上传与读取。

## 存储

文件存**服务器磁盘**（`/app/photos`，容器里挂载到宿主机目录），
数据库只存相对路径。Nginx 直接发文件，比经过 Python 快 10 倍。

## 为什么不用对象存储

需求：照片存服务器本地。学生也就几千张，每张 200 KB，总共不到 1 GB。
服务器 40G 硬盘够用，也省了对象存储的钱和配置。

## 文件名

用 `学号.jpg` —— 和现在本地版一致，老师一眼能认出来，
备份时直接看文件名就知道是谁。
"""
from __future__ import annotations

import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..deps import get_current_user
from ..models_sql import Photo, Student

router = APIRouter(prefix='/students', tags=['photos'])

# 允许的图片类型
ALLOWED_TYPES = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
}


def _photo_root() -> Path:
    root = get_settings().photo_dir
    root.mkdir(parents=True, exist_ok=True)
    return root


@router.post('/{student_id}/photo')
async def upload_photo(
    student_id: uuid.UUID,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> dict:
    """
    上传学生照片。

    限制：
      • 只能是 jpeg/png/webp
      • 默认最大 8 MB（配置里可改）

    重复上传会**覆盖**旧文件（同名），但会删掉旧的文件记录。
    """
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')

    content_type = (file.content_type or '').lower()
    ext = ALLOWED_TYPES.get(content_type)
    if ext is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'不支持的图片类型：{content_type}（只支持 jpeg/png/webp）',
        )

    data = await file.read()
    limit = get_settings().photo_max_mb * 1024 * 1024
    if len(data) > limit:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'照片太大（{len(data) // 1024} KB），上限 {get_settings().photo_max_mb} MB',
        )

    # 文件名用**身份证号**（需求）—— 身份证终身唯一，学号可能变。
    # 身份证为空时退回 student_id，保证不会写出「.png」这种没有主名的文件。
    key = f'{student.id_card or student_id}{ext}'
    target = _photo_root() / key
    target.write_bytes(data)

    # 换过扩展名时（png → jpg），把同一个人旧扩展名的文件删掉，
    # 否则硬盘上会同时留 xxx.png 和 xxx.jpg 两份。
    if student.photo and student.photo != key:
        old_path = _photo_root() / student.photo
        if old_path.is_file():
            old_path.unlink(missing_ok=True)

    # 清掉旧记录再插新的。
    #
    # **必须先 flush**：SQLAlchemy 在 commit 时才批量执行，
    # insert 会排在 delete 前面，同名 object_key 会跟旧的撞唯一约束
    # （踩过 —— 重复上传照片直接 500，报 uniq_photo_key 冲突）。
    old = db.scalars(select(Photo).where(Photo.student_id == student_id)).all()
    for row in old:
        db.delete(row)
    if old:
        db.flush()

    db.add(Photo(
        student_id=student_id,
        object_key=key,
        mime_type=content_type,
        size_bytes=len(data),
    ))
    # 学生表里的相对路径同步更新（前端显示要用）
    student.photo = key
    db.commit()

    return {'ok': True, 'photo': key, 'size': len(data)}


@router.get('/{student_id}/photo')
def get_photo(
    student_id: uuid.UUID,
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> FileResponse:
    """
    取学生照片。

    生产环境里这个请求通常被 Nginx 直接拦掉（`/photos/*` 走静态文件），
    走不到这里。但保留这个路由，方便排查和开发时使用。
    """
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')
    if not student.photo:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='该学生没有照片')

    path = _photo_root() / student.photo
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='照片文件不存在')

    return FileResponse(path)


@router.delete('/{student_id}/photo')
def delete_photo(
    student_id: uuid.UUID,
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> dict:
    """删除学生照片（文件和记录都删）。"""
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')

    removed = student.photo
    if removed:
        path = _photo_root() / removed
        path.unlink(missing_ok=True)

    for row in db.scalars(select(Photo).where(Photo.student_id == student_id)).all():
        db.delete(row)
    student.photo = ''
    db.commit()

    return {'ok': True, 'removed': removed}
