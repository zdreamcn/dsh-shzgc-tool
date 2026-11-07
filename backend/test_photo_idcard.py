"""
测试照片按身份证号命名（需求）。

覆盖：
  1. 上传 → 文件名 = 身份证号
  2. 改身份证号 → 照片跟着改名
  3. 删学生 → 照片文件也删掉
  4. 换图片格式（png→jpg）→ 旧文件清掉
"""
from __future__ import annotations

import io
import json
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

BASE = 'http://127.0.0.1:8000/api'
PHOTO_DIR = Path(r'C:\Users\55185\Desktop\dsh_ui\shzgczyjsxy-tool\backend\photos')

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


def call(method: str, path: str, body=None, raw=None, ctype=None):
    url = BASE + path
    headers = {'accept': 'application/json'}
    data = None
    if raw is not None:
        data = raw
        headers['content-type'] = ctype
    elif body is not None:
        data = json.dumps(body, ensure_ascii=False).encode()
        headers['content-type'] = 'application/json'
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw_bytes = r.read()
            ctype = r.headers.get('content-type', '')
            # 图片接口返回二进制，不能按 UTF-8 解码
            if 'json' in ctype:
                text = raw_bytes.decode('utf-8')
                return r.status, (json.loads(text) if text else {})
            return r.status, raw_bytes
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors='replace')[:300]


def upload(sid: str, data: bytes = PNG, mime: str = 'image/png', filename: str = 'a.png'):
    boundary = b'----t' + uuid.uuid4().hex.encode()
    payload = (
        b'--' + boundary + b'\r\n'
        + f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'.encode()
        + f'Content-Type: {mime}\r\n\r\n'.encode()
        + data + b'\r\n'
        + b'--' + boundary + b'--\r\n'
    )
    return call('POST', f'/students/{sid}/photo', raw=payload,
                ctype=f'multipart/form-data; boundary={boundary.decode()}')


def fake_id_card() -> str:
    """18 位纯数字身份证号（日期段用固定值，尾号随机保证不重复）。"""
    tail = str(uuid.uuid4().int % 10000).zfill(4)
    return f'65010220050101{tail}'


def full_student(**overrides) -> dict:
    base = {
        'studentNo': f'T{uuid.uuid4().hex[:8]}',
        'name': '照片测试',
        'idCard': fake_id_card(),
        'gender': '男', 'nation': '汉族',
        'phone': '138' + str(uuid.uuid4().int % 100000000).zfill(8),
        'enrollMonth': '2025-09', 'enrollYear': '2025级', 'currentGrade': '2025级',
        'college': '交通工程学院', 'major': '汽车造型与改装技术',
        'majorCode': '500210', 'className': '汽车改装高23班', 'campus': '本校区',
        'dormBuilding': '1号公寓', 'dormRoom': '101室',
        'counselor': '张老师', 'headTeacher': '李老师',
        'schoolLength': '3年', 'eduLevel': '高职专科', 'enrollStatus': '在籍',
    }
    base.update(overrides)
    return base


def main() -> int:
    print('=' * 66)
    print('照片按身份证号命名')
    print('=' * 66)

    # ---- 1. 上传后文件名 = 身份证号 ----
    print('\n[1] 上传照片 → 文件名用身份证号')
    payload = full_student()
    id_card = payload['idCard']
    status, body = call('POST', '/students', payload)
    if not check(status == 201, '建学生', f'{status} {str(body)[:200]}'):
        return 1
    sid = body['id']

    status, body = upload(sid)
    check(status == 200, '上传照片 → 200', f'{status} {str(body)[:200]}')
    key = body.get('photo', '') if isinstance(body, dict) else ''
    check(key == f'{id_card}.png', f'文件名 = {id_card}.png（实际 {key}）')
    check((PHOTO_DIR / key).is_file(), '文件真的写到磁盘了')

    # ---- 2. 改身份证号 → 照片改名 ----
    print('\n[2] 改身份证号 → 照片跟着改名')
    # 用随机新身份证号 —— 写死的话第二次跑就会撞上一轮留下的记录（唯一约束）
    new_id = fake_id_card()
    while new_id == id_card:
        new_id = fake_id_card()
    status, body = call('PATCH', f'/students/{sid}', {'idCard': new_id})
    check(status == 200, '改身份证号 → 200', f'{status} {str(body)[:200]}')
    new_key = body.get('photo', '') if isinstance(body, dict) else ''
    check(new_key == f'{new_id}.png', f'新的 photo = {new_id}.png（实际 {new_key}）')
    check((PHOTO_DIR / f'{new_id}.png').is_file(), '新文件存在')
    check(not (PHOTO_DIR / f'{id_card}.png').is_file(), '旧文件已删除')

    # 照片还能读出来
    status, raw = call('GET', f'/students/{sid}/photo')
    check(status == 200, '改名后仍能读到照片', f'{status}')

    # ---- 3. 换格式（png → jpg）→ 旧文件清掉 ----
    print('\n[3] 换图片格式 → 旧扩展名文件清除')
    jpg = b'\xff\xd8\xff\xe0' + b'\x00' * 100   # 假 JPEG 头，后端只看 content-type
    status, body = upload(sid, data=jpg, mime='image/jpeg', filename='a.jpg')
    check(status == 200, '上传 jpg → 200', f'{status} {str(body)[:150]}')
    jpg_key = body.get('photo', '') if isinstance(body, dict) else ''
    check(jpg_key == f'{new_id}.jpg', f'新文件名 = {new_id}.jpg（实际 {jpg_key}）')
    check(not (PHOTO_DIR / f'{new_id}.png').is_file(), '旧的 .png 已清除')

    # ---- 4. 删学生 → 照片文件也删掉 ----
    print('\n[4] 删学生 → 照片文件一起删')
    status, body = call('DELETE', f'/students/{sid}')
    check(status == 200, '删除学生 → 200', f'{status} {str(body)[:150]}')
    check(not (PHOTO_DIR / f'{new_id}.jpg').is_file(), '照片文件已删除')

    print('\n' + '=' * 66)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 66)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
