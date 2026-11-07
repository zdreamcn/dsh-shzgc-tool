"""
端到端测试：下载模板 → 填数据 → 上传导入。

真实流程：
  1. GET /api/import/template 下载模板
  2. 用 openpyxl 往模板里填几行（含正确的和错误的）
  3. POST /api/import/preview 看校验结果
  4. POST /api/import/apply 真正导入
  5. 确认正确的进了库、错误的被跳过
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
sys.path.insert(0, str(Path(__file__).resolve().parent))

from openpyxl import load_workbook  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.models_sql import DictNode, DictVersion, Student  # noqa: E402

BASE = 'http://127.0.0.1:8000/api'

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


def call(method: str, path: str, body=None):
    url = BASE + path
    headers = {'accept': 'application/json'}
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode()
        headers['content-type'] = 'application/json'
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as response:
            raw = response.read()
            ctype = response.headers.get('content-type', '')
            if 'json' in ctype:
                return response.status, json.loads(raw.decode())
            return response.status, raw
    except urllib.error.HTTPError as exc:
        text = exc.read().decode(errors='replace')
        try:
            return exc.code, json.loads(text)
        except json.JSONDecodeError:
            return exc.code, text
    except urllib.error.URLError as exc:
        return 0, str(exc)


def upload(path: str, data: bytes, filename: str = 'test.xlsx'):
    boundary = b'----b' + uuid.uuid4().hex.encode()
    payload = (
        b'--' + boundary + b'\r\n'
        + f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'.encode()
        + b'Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n'
        + data + b'\r\n'
        + b'--' + boundary + b'--\r\n'
    )
    req = urllib.request.Request(
        BASE + path, data=payload, method='POST',
        headers={
            'accept': 'application/json',
            'content-type': f'multipart/form-data; boundary={boundary.decode()}',
        })
    try:
        with urllib.request.urlopen(req, timeout=120) as response:
            raw = response.read()
            ctype = response.headers.get('content-type', '')
            if 'json' in ctype:
                return response.status, json.loads(raw.decode())
            return response.status, raw
    except urllib.error.HTTPError as exc:
        text = exc.read().decode(errors='replace')
        try:
            return exc.code, json.loads(text)
        except json.JSONDecodeError:
            return exc.code, text


def load_dict():
    db = SessionLocal()
    try:
        version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        rows = db.scalars(select(DictNode).where(DictNode.version_id == version.id)).all()
        by_kind = {}
        by_id = {}
        for row in rows:
            by_kind.setdefault(row.kind, []).append(row)
            by_id[str(row.id)] = row
        return by_kind, by_id
    finally:
        db.close()


def main() -> int:
    print('=' * 70)
    print('导入流程端到端测试')
    print('=' * 70)

    # ---- 0. 服务 ----
    status, body = call('GET', '/health')
    if not check(status == 200, '服务在跑', f'{status} {body}'):
        return 1

    # ---- 1. 下载模板 ----
    print('\n[1] 下载模板')
    status, data = call('GET', '/import/template')
    if not check(status == 200 and isinstance(data, bytes) and len(data) > 10000,
                 f'模板下载成功（{len(data) // 1024 if isinstance(data, bytes) else 0} KB）',
                 f'{status} {str(data)[:200]}'):
        return 1

    wb = load_workbook(io.BytesIO(data))
    check('学生数据' in wb.sheetnames, '有「学生数据」sheet')
    check('填写说明' in wb.sheetnames, '有「填写说明」sheet')
    ws = wb['学生数据']

    # 表头 → 列号
    headers = {}
    for index in range(1, ws.max_column + 1):
        value = str(ws.cell(row=1, column=index).value or '')
        value = value.replace(' *', '').replace('（自动算）', '').strip()
        if value:
            headers[value] = index

    print(f'  表头 {len(headers)} 列')

    # ---- 2. 找一组真实可用的数据 ----
    by_kind, by_id = load_dict()
    class_majors = {str(n.parent_id) for n in by_kind.get('class', []) if n.parent_id}
    major = next((n for n in by_kind.get('major', []) if str(n.id) in class_majors), None)
    college = by_id.get(str(major.parent_id)) if major else None
    classes = [n.name for n in by_kind.get('class', []) if str(n.parent_id) == str(major.id)]
    building = by_kind.get('dormBuilding', [None])[0]
    rooms = [n.name for n in by_kind.get('dormRoom', [])
             if str(n.parent_id) == str(building.id)]

    print(f'  测试数据：{college.name} / {major.name} / {classes[0]}')

    def write_row(row: int, values: dict[str, str]) -> None:
        for label, text in values.items():
            col = headers.get(label)
            if col:
                ws.cell(row=row, column=col, value=text)

    base = {
        '姓名': '', '身份证号': '', '民族': '汉族', '本人联系电话': '',
        '入学年月': '2025-09', '入学年级': '2025级', '当前年级': '2025级',
        '学院': college.name, '专业': major.name, '班级': classes[0],
        '校区': '本校区', '宿舍楼': building.name, '宿舍号': rooms[0],
        '辅导员姓名': '张老师', '班主任姓名': '李老师',
        '学制': '3年', '学历层次': '高职专科', '学籍状态': '在校',
    }

    tag = uuid.uuid4().hex[:6]

    # 第 1 行：完全正确
    row1 = dict(base, **{
        '学号': f'T{tag}01', '姓名': '导入测试甲',
        '身份证号': f'65010220050101{int(tag, 16) % 10000:04d}',
        '本人联系电话': f'138{int(tag, 16) % 100000000:08d}',
    })
    write_row(2, row1)

    # 第 2 行：身份证格式错
    row2 = dict(base, **{
        '学号': f'T{tag}02', '姓名': '导入测试乙',
        '身份证号': '12345',
        '本人联系电话': f'139{int(tag, 16) % 100000000:08d}',
    })
    write_row(3, row2)

    # 第 3 行：专业不属于学院（后端一致性校验要拦住）
    other_college = next((n for n in by_kind.get('college', [])
                          if str(n.id) != str(college.id)), None)
    row3 = dict(base, **{
        '学号': f'T{tag}03', '姓名': '导入测试丙',
        '身份证号': f'65010220050102{int(tag, 16) % 10000:04d}',
        '本人联系电话': f'137{int(tag, 16) % 100000000:08d}',
        '学院': other_college.name if other_college else college.name,
    })
    write_row(4, row3)

    # ---- 3. 预览 ----
    print('\n[2] 预览校验')
    buffer = io.BytesIO()
    wb.save(buffer)
    filled = buffer.getvalue()

    status, body = upload('/import/preview', filled)
    if not check(status == 200, '预览接口返回 200', f'{status} {str(body)[:300]}'):
        return 1

    check(body.get('total') == 3, f'读到 3 行（实际 {body.get("total")}）')
    check(body.get('ok') == 1, f'1 行正确（实际 {body.get("ok")}）')
    check(body.get('failed') == 2, f'2 行有错（实际 {body.get("failed")}）')

    for item in body.get('items', []):
        if item['row'] == 2:
            check(item['ok'], '第 2 行（正确数据）通过')
        if item['row'] == 3:
            msgs = ' '.join(e['message'] for e in item['errors'])
            check(not item['ok'] and '18 位' in msgs,
                  '第 3 行身份证格式错被拦住', msgs)
        if item['row'] == 4:
            msgs = ' '.join(f"{e['field']}:{e['message']}" for e in item['errors'])
            check(not item['ok'] and '不属于' in msgs,
                  '第 4 行「专业不属于学院」被拦住', msgs)

    # ---- 4. 真正导入 ----
    print('\n[3] 执行导入')
    status, body = upload('/import/apply', filled)
    if not check(status == 200, '导入接口返回 200', f'{status} {str(body)[:300]}'):
        return 1

    check(body.get('success') == 1, f'成功 1 条（实际 {body.get("success")}）')
    check(body.get('failed') == 2, f'失败 2 条（实际 {body.get("failed")}）')

    # ---- 5. 确认入库 ----
    print('\n[4] 确认入库')
    db = SessionLocal()
    try:
        saved = db.scalar(select(Student).where(Student.student_no == row1['学号']))
        if check(saved is not None, '正确的行进了库'):
            check(saved.name == '导入测试甲', f'姓名正确：{saved.name}')
            check(saved.gender in ('男', '女'), f'性别自动算出：{saved.gender}')
            check(saved.birthday != '', f'出生日期自动算出：{saved.birthday}')
            check(saved.total if hasattr(saved, 'total') else True, '')
            print(f'         学院={saved.college} 专业={saved.major} 班级={saved.class_name}')
            print(f'         性别={saved.gender} 出生={saved.birthday} '
                  f'专业代码={saved.major_code or "（没匹配到）"}')
            print(f'         新疆户籍={saved.xinjiang_hukou}')

        bad_row = db.scalar(select(Student).where(Student.student_no == row2['学号']))
        check(bad_row is None, '身份证错的行没进库')

        bad_row3 = db.scalar(select(Student).where(Student.student_no == row3['学号']))
        check(bad_row3 is None, '专业不属于学院的行没进库')

        # 清理
        for student_no in (row1['学号'], row2['学号'], row3['学号']):
            found = db.scalar(select(Student).where(Student.student_no == student_no))
            if found is not None:
                db.delete(found)
        db.commit()
        print('         （已清理测试数据）')
    finally:
        db.close()

    print('\n' + '=' * 70)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 70)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
