"""测试批量上传照片（按身份证号/学号匹配）。"""
import io
import json
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from sqlalchemy import select

from app.db import SessionLocal
from app.models_sql import Student

BASE = 'http://127.0.0.1:8000/api'
PHOTO_DIR = Path(r'C:\Users\55185\Desktop\dsh_ui\shzgczyjsxy-tool\backend\photos')

# 最小的合法 PNG（1x1）
PNG = bytes.fromhex(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4'
    '890000000a49444154789c6360000002000100ffff03000006000557bfabd400'
    '00000049454e44ae426082')

PASS = 0
FAIL = 0


def ok(msg: str) -> None:
    global PASS
    PASS += 1
    print(f'  [OK] {msg}')


def bad(msg: str, detail: str = '') -> None:
    global FAIL
    FAIL += 1
    print(f'  [FAIL] {msg}')
    if detail:
        print(f'         {detail}')


def check(cond: bool, msg: str, detail: str = '') -> bool:
    if cond:
        ok(msg)
    else:
        bad(msg, detail)
    return cond


def upload_photos(files: list[tuple[str, bytes, str]]):
    """files: [(文件名, 内容, content-type)]"""
    boundary = b'----p' + uuid.uuid4().hex.encode()
    parts = []
    for filename, data, ctype in files:
        parts.append(
            b'--' + boundary + b'\r\n'
            + f'Content-Disposition: form-data; name="files"; filename="{filename}"\r\n'.encode()
            + f'Content-Type: {ctype}\r\n\r\n'.encode()
            + data + b'\r\n'
        )
    parts.append(b'--' + boundary + b'--\r\n')
    payload = b''.join(parts)

    req = urllib.request.Request(
        f'{BASE}/import/photos', data=payload, method='POST',
        headers={
            'accept': 'application/json',
            'content-type': f'multipart/form-data; boundary={boundary.decode()}',
        })
    try:
        with urllib.request.urlopen(req, timeout=120) as response:
            return response.status, json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        text = exc.read().decode(errors='replace')
        try:
            return exc.code, json.loads(text)
        except json.JSONDecodeError:
            return exc.code, text


def main() -> int:
    print('=' * 66)
    print('批量上传照片')
    print('=' * 66)

    # 找一个有身份证号的学生
    db = SessionLocal()
    try:
        student = db.scalar(
            select(Student).where(Student.id_card != '').limit(1))
        if student is None:
            print('库里没有带身份证号的学生，先建一个')
            return 1
        id_card = student.id_card
        student_no = student.student_no
        student_id = str(student.id)
    finally:
        db.close()

    print(f'\n测试学生: {student_no}  身份证 {id_card}')

    # ---- 1. 按身份证号匹配 ----
    print('\n[1] 按身份证号匹配')
    status, body = upload_photos([
        (f'{id_card}.png', PNG, 'image/png'),
    ])
    if check(status == 200, '上传成功', f'{status} {str(body)[:300]}'):
        check(body.get('saved') == 1, f'保存 1 张（实际 {body.get("saved")}）')
        check(body.get('unmatched') == [], '没有匹配不上的')
        if body.get('items'):
            item = body['items'][0]
            check(item.get('matchedBy') == 'idCard', '匹配方式 = 身份证号')
            check(item.get('photo') == f'{id_card}.png', f'文件名 = {item.get("photo")}')
        check((PHOTO_DIR / f'{id_card}.png').is_file(), '文件写进磁盘了')

    # ---- 2. 按学号兜底 ----
    print('\n[2] 按学号兜底匹配')
    # 先删掉身份证命名的照片，避免干扰
    status, body = upload_photos([
        (f'{student_no}.png', PNG, 'image/png'),
    ])
    if check(status == 200, '上传成功', f'{status}'):
        check(body.get('saved') == 1, f'保存 1 张（实际 {body.get("saved")}）')
        if body.get('items'):
            item = body['items'][0]
            check(item.get('matchedBy') == 'studentNo', '匹配方式 = 学号')
            # 文件名仍然存成身份证号
            check(item.get('photo') == f'{id_card}.png',
                  f'最终文件名用身份证号：{item.get("photo")}')

    # ---- 3. 匹配不上的列出来 ----
    print('\n[3] 匹配不上的照片')
    status, body = upload_photos([
        ('999999999999999999.png', PNG, 'image/png'),   # 不存在的身份证
        (f'{id_card}.png', PNG, 'image/png'),            # 这个存在
    ])
    if check(status == 200, '上传成功', f'{status}'):
        check(body.get('saved') == 1, f'保存 1 张（实际 {body.get("saved")}）')
        check(len(body.get('unmatched', [])) == 1,
              f'1 张匹配不上（实际 {len(body.get("unmatched", []))}）')
        if body.get('unmatched'):
            print(f"         没匹配上的: {body['unmatched'][0]['file']}")

    # ---- 4. 不支持的格式 ----
    print('\n[4] 不支持的格式')
    status, body = upload_photos([
        ('test.txt', b'hello world', 'text/plain'),
    ])
    if check(status == 200, '接口不报错', f'{status}'):
        check(len(body.get('rejected', [])) == 1,
              f'1 张被拒绝（实际 {len(body.get("rejected", []))}）')
        if body.get('rejected'):
            print(f"         拒绝原因: {body['rejected'][0]['reason']}")

    # ---- 5. 支持 bmp ----
    print('\n[5] bmp 格式')
    bmp = b'BM' + b'\x00' * 100   # 假 BMP 头
    status, body = upload_photos([
        (f'{id_card}.bmp', bmp, 'image/bmp'),
    ])
    if check(status == 200, '接口不报错', f'{status}'):
        check(body.get('saved') == 1, f'bmp 能保存（实际 {body.get("saved")}）')
        if body.get('items'):
            check(body['items'][0]['photo'].endswith('.bmp'),
                  f"存成 {body['items'][0]['photo']}")

    # ---- 6. 覆盖已有照片 ----
    print('\n[6] 覆盖已有照片')
    status1, body1 = upload_photos([(f'{id_card}.png', PNG, 'image/png')])
    status2, body2 = upload_photos([(f'{id_card}.png', PNG, 'image/png')])
    check(status1 == 200 and status2 == 200,
          '连续传两次都成功（不会 500）', f'{status1} / {status2}')

    # ---- 7. 超过 300 张 ----
    print('\n[7] 超过上限')
    many = [(f'fake{i}.png', PNG, 'image/png') for i in range(301)]
    status, body = upload_photos(many)
    check(status == 400 and '最多' in str(body),
          '301 张 → 400 且说明上限', f'{status} {str(body)[:150]}')

    # ---- 清理 ----
    db = SessionLocal()
    try:
        from app.models_sql import Photo
        st = db.get(Student, uuid.UUID(student_id))
        if st is not None:
            for row in db.scalars(select(Photo).where(Photo.student_id == st.id)).all():
                path = PHOTO_DIR / row.object_key
                if path.is_file():
                    path.unlink()
                db.delete(row)
            st.photo = ''
            db.commit()
    finally:
        db.close()

    print('\n' + '=' * 66)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 66)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
