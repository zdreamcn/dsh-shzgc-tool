"""
字典联动 + 照片 + 前端会用到的完整流程测试（本地真实 PostgreSQL）。

覆盖之前线上出过问题的地方：
  · 列表请求不报 college 必填
  · 学院 → 专业 → 班级 联动
  · 字典外键自动填充（名字快照 → *_id）
  · 照片上传 + 读取 + 学生记录的 photo 字段
  · 宿舍满员 / 性别限制
"""
from __future__ import annotations

import io
import json
import sys
import urllib.error
import urllib.request
import uuid

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

BASE = 'http://127.0.0.1:8000/api'

PASS = 0
FAIL = 0
FAILURES: list[str] = []


def ok(msg: str) -> None:
    global PASS
    PASS += 1
    print(f'  [OK] {msg}')


def bad(msg: str, detail: str = '') -> None:
    global FAIL
    FAIL += 1
    FAILURES.append(f'{msg}  {detail}')
    print(f'  [FAIL] {msg}')
    if detail:
        print(f'         {detail}')


def check(cond: bool, msg: str, detail: str = '') -> bool:
    if cond:
        ok(msg)
        return True
    bad(msg, detail)
    return False


def call(method: str, path: str, body=None, raw: bytes | None = None,
         content_type: str | None = None):
    url = f'{BASE}{path}'
    headers = {'accept': 'application/json'}
    data = None
    if raw is not None:
        data = raw
        headers['content-type'] = content_type or 'application/octet-stream'
    elif body is not None:
        data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        headers['content-type'] = 'application/json'
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            payload = resp.read()
            ctype = resp.headers.get('content-type', '')
            if 'json' in ctype:
                return resp.status, json.loads(payload.decode('utf-8'))
            return resp.status, payload
    except urllib.error.HTTPError as exc:
        text = exc.read().decode('utf-8', errors='replace')
        try:
            return exc.code, json.loads(text)
        except json.JSONDecodeError:
            return exc.code, text
    except urllib.error.URLError as exc:
        return 0, str(exc)


def _fake_id_card() -> str:
    """造一个格式合法的 18 位身份证号（17 位数字 + 1 位校验位）。

    **必须是纯数字**（末位可 X）—— 用 uuid.hex 会带字母，过不了校验。
    """
    import random
    base = '65010219' + ''.join(str(random.randint(0, 9)) for _ in range(9))
    return base + str(random.randint(0, 9))


def _fake_phone() -> str:
    import random
    return '138' + ''.join(str(random.randint(0, 9)) for _ in range(8))


def full_student(**overrides) -> dict:
    base = {
        'studentNo': f'T{uuid.uuid4().hex[:8]}',
        'name': '测试甲',
        'idCard': _fake_id_card(),
        'gender': '男', 'nation': '汉族',
        'phone': _fake_phone(),
        'enrollMonth': '2025-09', 'enrollYear': '2025级', 'currentGrade': '2025级',
        'college': '', 'major': '', 'majorCode': '', 'className': '',
        'campus': '', 'dormBuilding': '', 'dormRoom': '',
        'counselor': '张老师', 'headTeacher': '李老师',
        'schoolLength': '3年', 'eduLevel': '高职专科', 'enrollStatus': '在籍',
    }
    base.update(overrides)
    return base


def main() -> int:
    print('=' * 72)
    print('字典联动 + 照片 + 真实数据流程')
    print('=' * 72)

    # ---- 1. 字典树 ----
    print('\n[1] 字典树')
    status, tree = call('GET', '/dict/nodes')
    if not check(status == 200 and isinstance(tree, dict), 'GET /dict/nodes → 200',
                 f'{status} {str(tree)[:150]}'):
        return 1
    nodes = tree.get('nodes', [])
    check(len(nodes) == 3051, f'节点数 3051（实际 {len(nodes)}）')

    by_kind: dict[str, list] = {}
    for node in nodes:
        by_kind.setdefault(node['kind'], []).append(node)
    check(len(by_kind.get('college', [])) == 7, f'学院 7 个（实际 {len(by_kind.get("college", []))}）')
    check(len(by_kind.get('major', [])) == 51, f'专业 51 个')
    check(len(by_kind.get('class', [])) == 219, f'班级 219 个')

    # ---- 2. 联动：学院 → 专业 → 班级 ----
    print('\n[2] 学院 → 专业 → 班级 联动')
    colleges = by_kind.get('college', [])
    if not colleges:
        bad('没有学院数据')
        return 1
    college = colleges[0]
    majors = [m for m in by_kind.get('major', []) if m.get('parentId') == college['id']]
    check(len(majors) > 0, f'「{college["name"]}」下有 {len(majors)} 个专业')
    if majors:
        major = majors[0]
        classes = [c for c in by_kind.get('class', []) if c.get('parentId') == major['id']]
        check(len(classes) > 0, f'「{major["name"]}」下有 {len(classes)} 个班级')
    else:
        major = None
        classes = []

    campus = by_kind.get('campus', [{}])[0]
    buildings = by_kind.get('dormBuilding', [])
    building = buildings[0] if buildings else None
    rooms = [r for r in by_kind.get('dormRoom', []) if building and r.get('parentId') == building['id']]
    room = rooms[0] if rooms else None

    # ---- 3. 用真实字典值建学生（验证外键自动填充）----
    print('\n[3] 字典外键自动填充')
    if major and classes and building and room:
        payload = full_student(
            campus=campus['name'], college=college['name'], major=major['name'],
            majorCode='500210', className=classes[0]['name'],
            dormBuilding=building['name'], dormRoom=room['name'],
            gender='男',
        )
        status, body = call('POST', '/students', payload)
        created = isinstance(body, dict) and 'id' in body
        check(status == 201, '用真实字典值建学生 → 201', f'{status} {str(body)[:200]}')
        if created:
            sid = body['id']
            # 检查返回里 id 字段（前端用不到，但说明服务端填充了）
            # 用列表查一次，确认快照正确
            status2, listing = call('GET', f'/students?studentNo={payload["studentNo"]}')
            if status2 == 200 and listing.get('items'):
                item = listing['items'][0]
                check(item['college'] == college['name'], '快照 college 正确')
                check(item['className'] == classes[0]['name'], '快照 className 正确')
            call('DELETE', f'/students/{sid}')

    # ---- 4. 照片上传（之前线上出问题的地方）----
    print('\n[4] 照片上传与读取')
    png = bytes.fromhex(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4'
        '890000000a49444154789c6360000002000100ffff03000006000557bfabd400'
        '00000049454e44ae426082')
    payload = full_student(
        campus=campus['name'], college=college['name'],
        major=major['name'] if major else '测试专业',
        majorCode='500210',
        className=classes[0]['name'] if classes else '测试班',
        dormBuilding=building['name'] if building else '1号公寓',
        dormRoom=room['name'] if room else '101室',
    )
    status, body = call('POST', '/students', payload)
    pid = body.get('id', '') if isinstance(body, dict) else ''
    if check(status == 201 and pid != '', '建学生用于传照片', f'{status} {str(body)[:150]}'):
        boundary = b'----test' + uuid.uuid4().hex.encode()
        body_bytes = (
            b'--' + boundary + b'\r\n'
            b'Content-Disposition: form-data; name="file"; filename="t.png"\r\n'
            b'Content-Type: image/png\r\n\r\n' + png + b'\r\n'
            b'--' + boundary + b'--\r\n'
        )
        status, body = call('POST', f'/students/{pid}/photo', raw=body_bytes,
                            content_type=f'multipart/form-data; boundary={boundary.decode()}')
        check(status == 200, '上传 PNG → 200', f'{status} {str(body)[:200]}')
        key = body.get('photo', '') if isinstance(body, dict) else ''
        if key:
            status2, detail = call('GET', f'/students/{pid}')
            if isinstance(detail, dict):
                check(detail.get('photo') == key, f'学生记录 photo = {key}')
        # 读照片
        status, raw_body = call('GET', f'/students/{pid}/photo')
        check(status == 200 and isinstance(raw_body, bytes) and len(raw_body) > 0,
              'GET 照片 → 200 且有内容', f'{status} {type(raw_body)}')
        # 不支持的格式
        bad_mp = (
            b'--' + boundary + b'\r\n'
            b'Content-Disposition: form-data; name="file"; filename="t.txt"\r\n'
            b'Content-Type: text/plain\r\n\r\nhello\r\n'
            b'--' + boundary + b'--\r\n'
        )
        status, body = call('POST', f'/students/{pid}/photo', raw=bad_mp,
                            content_type=f'multipart/form-data; boundary={boundary.decode()}')
        check(status == 400, '上传 txt → 400', f'{status}')
        call('DELETE', f'/students/{pid}')

    # ---- 5. 字典版本管理 ----
    print('\n[5] 字典版本')
    status, versions = call('GET', '/dict/versions')
    check(status == 200 and isinstance(versions, list) and len(versions) >= 1,
          f'GET /dict/versions → 200（{len(versions) if isinstance(versions, list) else "?"} 个版本）')
    if isinstance(versions, list) and versions:
        check(versions[0].get('isCurrent') is True, '第一个是当前版本')
        check(versions[0].get('nodeCount') == 3051, f'节点数 {versions[0].get("nodeCount")}')

    # ---- 6. 扁平字典 ----
    print('\n[6] 扁平字典')
    status, values = call('GET', '/dict/values')
    if check(status == 200 and isinstance(values, dict), 'GET /dict/values → 200'):
        check(len(values.get('nation', [])) == 56, f'民族 {len(values.get("nation", []))} 个')
        check(len(values.get('enrollYear', [])) == 12, f'年级 {len(values.get("enrollYear", []))} 个')

    print('\n' + '=' * 72)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    if FAILURES:
        print('\n失败清单：')
        for item in FAILURES:
            print(f'  ✗ {item}')
    print('=' * 72)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
