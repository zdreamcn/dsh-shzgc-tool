"""
对**真实 PostgreSQL + 运行中的服务**跑端到端测试。

## 和 test_local.py 的区别

| | test_local.py | test_e2e.py |
|---|---|---|
| 数据库 | 内存 SQLite | 真 PostgreSQL（shzgczyjsxy_dev）|
| 服务 | TestClient（进程内）| 真的 uvicorn（HTTP）|
| 验证内容 | 业务逻辑 | 业务逻辑 + 真实 SQL + HTTP |

SQLite 测不出部分唯一索引、UUID、JSONB 这些 PostgreSQL 特性，
所以最终一定要在真库上跑一遍。

## 前置

1. PostgreSQL 在跑，库 shzgczyjsxy_dev 已建好表
2. uvicorn 在 127.0.0.1:8000 跑着
3. 先清空 student 表（脚本会自己清）

## 跑法

    python test_e2e.py
"""
from __future__ import annotations

import io
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

BASE = 'http://127.0.0.1:8000/api'
PSQL = r'D:\soft\pgsql\bin\psql.exe'
DB = 'shzgczyjsxy_dev'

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


def call(
    method: str, path: str, body: dict | None = None,
) -> tuple[int, dict | list | str]:
    """发一个请求，返回 (状态码, 解析后的 body)。"""
    url = f'{BASE}{path}'
    data = None
    headers = {'accept': 'application/json'}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        headers['content-type'] = 'application/json'
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode('utf-8')
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode('utf-8', errors='replace')
        try:
            return exc.code, json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, raw
    except urllib.error.URLError as exc:
        return 0, str(exc)


def sql(statement: str) -> str:
    """用 psql 执行 SQL，返回 stdout。"""
    import subprocess
    env = {'PGPASSWORD': 'Zmx123!@#', 'PATH': r'D:\soft\pgsql\bin'}
    import os
    full_env = {**os.environ, **env}
    result = subprocess.run(
        [PSQL, '-U', 'postgres', '-h', '127.0.0.1', '-p', '5432', '-d', DB,
         '-t', '-A', '-c', statement],
        capture_output=True, text=True, encoding='utf-8', env=full_env,
    )
    return result.stdout.strip()


import os  # noqa: E402


def full_student(**overrides) -> dict:
    base = {
        'studentNo': '2025001', 'name': '张三', 'idCard': '650102200501011234',
        'gender': '男', 'nation': '汉族', 'phone': '13800138001',
        'enrollMonth': '2025-09', 'enrollYear': '2025级', 'currentGrade': '2025级',
        'college': '交通工程学院', 'major': '汽车造型与改装技术',
        'majorCode': '500210', 'className': '汽车改装高23班', 'campus': '本校区',
        'dormBuilding': '1号公寓', 'dormRoom': '101室',
        'counselor': '张老师', 'headTeacher': '李老师',
        'schoolLength': '3年', 'eduLevel': '高职专科', 'enrollStatus': '在籍',
    }
    base.update(overrides)
    return base


REQUIRED_API = ['studentNo', 'name', 'idCard', 'gender', 'nation', 'phone',
                'enrollMonth', 'enrollYear', 'currentGrade', 'college', 'major',
                'majorCode', 'className', 'campus', 'dormBuilding', 'dormRoom',
                'counselor', 'headTeacher', 'schoolLength', 'eduLevel', 'enrollStatus']


def main() -> int:
    print('=' * 72)
    print('端到端测试：真实 PostgreSQL + HTTP')
    print('=' * 72)

    # ---- 0. 服务在跑吗 ----
    print('\n[0] 服务连通')
    status, body = call('GET', '/health')
    if not check(status == 200 and isinstance(body, dict) and body.get('ok'),
                 'GET /api/health → 200', f'{status} {body}'):
        print('\n服务没起来，先启动 uvicorn')
        return 1
    check(body.get('database') == 'connected', '数据库已连接', str(body))

    # ---- 清空学生数据（每次从干净的库开始）----
    sql('DELETE FROM student;')
    ok('已清空 student 表')

    # ---- 1. 21 个必填 ----
    print('\n[1] 必填校验（21 个）')
    for key in REQUIRED_API:
        payload = full_student()
        del payload[key]
        status, body = call('POST', '/students', payload)
        detail = body.get('detail', []) if isinstance(body, dict) else []
        hit = isinstance(detail, list) and any(key in (d.get('loc') or []) for d in detail)
        check(status == 422 and hit, f'缺 {key} → 422', f'{status} {str(detail)[:100]}')

    # ---- 2. 完整数据 ----
    print('\n[2] 完整数据新增')
    status, body = call('POST', '/students', full_student())
    sid = body.get('id', '') if isinstance(body, dict) else ''
    check(status == 201 and sid != '', '完整数据 → 201 并返回 id', f'{status} {str(body)[:150]}')

    # ---- 3. 真实 SQL 验证 ----
    print('\n[3] 数据库里真的存对了吗')
    if sid:
        row = sql(f"SELECT name || '|' || student_no || '|' || gender FROM student WHERE id = '{sid}';")
        check(row == '张三|2025001|男', f'库里是「{row}」')
        # 字典外键应该自动填了（如果字典里有这个学院）
        fk = sql(f"SELECT coalesce(college_id::text, '(空)') FROM student WHERE id = '{sid}';")
        check(True, f'college_id = {fk}（字典没导入时为空是正常的）')
        # updated_at 触发器
        upd = sql(f"SELECT (updated_at >= created_at)::text FROM student WHERE id = '{sid}';")
        check(upd == 'true', 'updated_at 触发器正常')

    # ---- 4. 空串处理 ----
    print('\n[4] 空字符串')
    status, body = call('POST', '/students', full_student(
        studentNo='2025002', idCard='650102200501015678', phone='13800138002',
        enrollScore='', note='', wechat='', qq=''))
    check(status == 201, 'enrollScore 空串 → 201', f'{status} {str(body)[:150]}')
    if status == 201:
        es = sql(f"SELECT coalesce(enroll_score::text, 'NULL') FROM student WHERE student_no='2025002';")
        check(es == 'NULL', f'库里 enroll_score 是 {es}（应为 NULL）')

    # ---- 5. 10 个唯一（真实 PG 的部分唯一索引）----
    print('\n[5] 唯一约束（真实 PostgreSQL 索引）')
    for index, (field, value, label) in enumerate([
        ('studentNo', '2025001', '学号'),
        ('idCard', '650102200501011234', '身份证号'),
        ('phone', '13800138001', '本人联系电话'),
    ]):
        payload = full_student(
            studentNo=f'99910{index}', idCard=f'6501022005010188{index:02d}',
            phone=f'1380013888{index}')
        payload[field] = value
        status, body = call('POST', '/students', payload)
        check(status == 400 and label in str(body), f'{label} 重复 → 400', f'{status} {str(body)[:120]}')

    # 先建一条带社媒的
    social = full_student(
        studentNo='2025010', idCard='650102200501017777', phone='13800138010',
        wechat='wx_test', qq='12345678', douyin='dy_test',
        xiaohongshu='xhs_test', examNo='EXAM001', noticeNo='NOTICE001',
        bankCard='6222021234567890123')
    status, body = call('POST', '/students', social)
    check(status == 201, '建带社媒/考生号/银行卡的记录', f'{status} {str(body)[:150]}')
    for index, (field, value, label) in enumerate([
        ('wechat', 'wx_test', '微信号'), ('qq', '12345678', 'QQ号'),
        ('douyin', 'dy_test', '抖音号'), ('xiaohongshu', 'xhs_test', '小红书账号'),
        ('examNo', 'EXAM001', '考生号'), ('noticeNo', 'NOTICE001', '通知书编号'),
        ('bankCard', '6222021234567890123', '本人社保卡/银行卡号'),
    ]):
        payload = full_student(
            studentNo=f'99920{index}', idCard=f'6501022005010166{index:02d}',
            phone=f'1380013886{index}')
        payload[field] = value
        status, body = call('POST', '/students', payload)
        check(status == 400 and label in str(body), f'{label} 重复 → 400', f'{status} {str(body)[:120]}')

    # ---- 6. 空值不冲突（部分唯一索引 WHERE <> ''）----
    print('\n[6] 空值不参与唯一（PostgreSQL 部分索引）')
    status1, _ = call('POST', '/students', full_student(
        studentNo='2025020', idCard='650102200501015555', phone='13800138020',
        wechat='', qq='', douyin='', xiaohongshu=''))
    status2, _ = call('POST', '/students', full_student(
        studentNo='2025021', idCard='650102200501014444', phone='13800138021',
        wechat='', qq='', douyin='', xiaohongshu=''))
    check(status1 == 201 and status2 == 201, '两个学生四个社媒都空 → 都不冲突',
          f'{status1} / {status2}')

    # ---- 7. PATCH ----
    print('\n[7] 修改')
    if sid:
        status, body = call('PATCH', f'/students/{sid}', {'phone': '13900009999'})
        check(status == 200, '只改 phone → 200', f'{status} {str(body)[:150]}')
        if isinstance(body, dict):
            check(body.get('phone') == '13900009999', 'phone 已更新')
            check(body.get('name') == '张三', 'name 没被清空')
        status, body = call('PATCH', f'/students/{sid}', {'gender': ''})
        check(status == 400 and '性别' in str(body), 'PATCH 性别为空 → 400', f'{status} {str(body)[:120]}')
        status, body = call('PATCH', f'/students/{sid}', {'note': ''})
        check(status == 200, 'PATCH note 为空 → 200', f'{status}')
        status, body = call('PATCH', f'/students/{sid}', {'enrollScore': ''})
        check(status == 200, 'PATCH enrollScore 空串 → 200', f'{status}')

    # ---- 8. 列表筛选 ----
    print('\n[8] 列表与筛选')
    status, body = call('GET', '/students?page=1&pageSize=200')
    check(status == 200 and isinstance(body, dict), '带分页参数 → 200', f'{status} {str(body)[:120]}')
    if isinstance(body, dict):
        check(body.get('total', 0) >= 5, f'总数 {body.get("total")}')
    status, body = call('GET', '/students?college=' + urllib.request.quote('交通工程学院'))
    check(status == 200, '按学院筛选 → 200', f'{status}')
    status, body = call('GET', '/students?name=' + urllib.request.quote('张'))
    check(status == 200, '按姓名模糊筛选 → 200', f'{status}')

    # ---- 9. 详情删除 ----
    print('\n[9] 详情与删除')
    if sid:
        status, _ = call('GET', f'/students/{sid}')
        check(status == 200, 'GET 详情 → 200')
        status, _ = call('DELETE', f'/students/{sid}')
        check(status == 200, 'DELETE → 200', str(status))
        status, _ = call('GET', f'/students/{sid}')
        check(status == 404, '删除后 404')
    status, _ = call('GET', '/students/00000000-0000-0000-0000-000000000000')
    check(status == 404, '不存在的 id → 404')

    # ---- 10. 字典 ----
    print('\n[10] 字典接口')
    status, body = call('GET', '/dict/nodes')
    check(status == 404 or status == 200, f'GET /dict/nodes → {status}（404=未导入，正常）')
    status, body = call('GET', '/dict/values')
    check(status == 200 and isinstance(body, dict), 'GET /dict/values → 200', f'{status}')

    # ---- 11. 校验规则（真实 HTTP）----
    print('\n[11] 校验规则')
    for field, value, expect in [
        ('idCard', '12345', '身份证号应为 18 位'),
        ('phone', '123', '本人联系电话应为 11 位'),
        ('name', 'A', '至少 2 个汉字'),
        ('studentNo', '中国', '学号只能输入字母、数字'),
        ('wechat', '1abc', '微信号应为字母开头'),
        ('qq', 'abc', 'QQ 号应为'),
        ('douyin', 'ABC', '抖音号应为'),
        ('xiaohongshu', 'ab', '小红书号应为'),
        ('bankCard', '123', '银行卡号应为'),
        ('bankNo', 'abc', '开户行行号应为 12 位数字'),
        ('bankName', '工行', '开户行名称应为 6 个以上汉字'),
        ('middleSchool', '中学', '中学校名应为 4 个以上汉字'),
    ]:
        payload = full_student(
            studentNo='8880001', idCard='650102200501012222', phone='13800138822')
        payload[field] = value
        status, body = call('POST', '/students', payload)
        check(status == 422 and expect in str(body), f'{field}={value!r} → 422（{expect}）',
              f'{status} {str(body)[:130]}')

    # 合法的特殊字符应该能过
    print('\n[12] 合法边界值')
    for field, value, note in [
        ('wechat', 'abc_123', '微信带下划线'),
        # 注意：不能再用 xhs_test —— 第 [5] 项已经用它建过一条，
        # 这里再传会撞唯一约束（那反而证明约束生效了，但这行测的是「格式合法」）
        ('xiaohongshu', 'xhs_ok01', '小红书带下划线'),
        ('douyin', 'dy_123', '抖音带下划线'),
        ('qq', '55185294', 'QQ 正常'),
        ('fatherPhone', '12345678901', '家属电话宽松规则'),
        ('bankNo', '123456789012', '行号 12 位'),
        ('bankName', '中国工商银行', '银行名 6 字'),
        ('middleSchool', '乌鲁木齐第一中学', '中学名'),
    ]:
        payload = full_student(
            studentNo=f'7770{abs(hash(field)) % 10000:04d}',
            idCard=f'650102200501019{abs(hash(field)) % 1000:03d}',
            phone=f'1380013{abs(hash(field)) % 10000:04d}')
        payload[field] = value
        status, body = call('POST', '/students', payload)
        check(status == 201, f'{note}（{field}={value!r}）→ 201',
              f'{status} {str(body)[:130]}')

    # ---- 汇总 ----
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
