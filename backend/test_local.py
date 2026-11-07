"""
本地端到端测试：用 SQLite + FastAPI TestClient 把所有接口跑一遍。

## 为什么本地测

线上是 PostgreSQL，本地用 SQLite —— 两者在 SQLAlchemy 层基本一致，
能验证 95% 的逻辑（Pydantic 校验、必填、唯一、空串、序列化、路由）。
剩下 5%（部分唯一索引的 WHERE 子句）在 schema.sql 里已经单独确认过。

**目的：一次把所有 bug 找出来，只让用户上传一次。**

## 跑法

    python test_local.py
"""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
from pathlib import Path

# ---- 先把环境变量指向临时 SQLite，必须在 import app 之前 ----
TMP = Path(tempfile.mkdtemp(prefix='shzgc-test-'))
os.environ['DATABASE_URL'] = f'sqlite:///{TMP / "test.db"}'
os.environ['PHOTO_DIR'] = str(TMP / 'photos')
os.environ['DEBUG'] = 'false'

sys.path.insert(0, str(Path(__file__).resolve().parent))

from sqlalchemy import create_engine, text  # noqa: E402

from app.db import engine  # noqa: E402
from app.main import app  # noqa: E402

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


# ---------------------------------------------------------------------------
# 建表（用 SQLite 兼容的子集）
# ---------------------------------------------------------------------------

def create_tables() -> None:
    """
    手工建表。

    不用 schema.sql —— 那是 PostgreSQL 专用的（UUID 类型、部分唯一索引、
    JSONB、TRIGGER）。这里用 SQLite 兼容的等价结构，**字段和约束保持一致**。
    """
    ddl = [
        '''CREATE TABLE dict_version (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            source TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            is_current INTEGER NOT NULL DEFAULT 0)''',
        '''CREATE TABLE dict_node (
            id TEXT PRIMARY KEY,
            version_id INTEGER NOT NULL,
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            parent_id TEXT,
            external_id TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            capacity INTEGER,
            gender_limit TEXT)''',
        '''CREATE TABLE dict_value (
            category TEXT NOT NULL,
            value TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (category, value))''',
        '''CREATE TABLE account (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            display_name TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT 'teacher',
            disabled INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            last_login_at TEXT)''',
        '''CREATE TABLE audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id TEXT,
            username TEXT NOT NULL DEFAULT '',
            action TEXT NOT NULL,
            target_id TEXT,
            target_label TEXT NOT NULL DEFAULT '',
            detail TEXT,
            ip TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')))''',
        '''CREATE TABLE photo (
            id TEXT PRIMARY KEY,
            student_id TEXT NOT NULL,
            object_key TEXT NOT NULL UNIQUE,
            mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
            size_bytes INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')))''',
    ]

    # student：全部列 + 部分唯一索引（SQLite 也支持 WHERE）
    cols = {
        'id': 'TEXT PRIMARY KEY',
        # 字典外键
        'campus_id': 'TEXT', 'college_id': 'TEXT', 'major_id': 'TEXT', 'class_id': 'TEXT',
        'dorm_building_id': 'TEXT', 'dorm_room_id': 'TEXT', 'major_code_id': 'TEXT',
        # 名字快照
        'campus': "TEXT NOT NULL DEFAULT ''", 'college': "TEXT NOT NULL DEFAULT ''",
        'major': "TEXT NOT NULL DEFAULT ''", 'class_name': "TEXT NOT NULL DEFAULT ''",
        'dorm_building': "TEXT NOT NULL DEFAULT ''", 'dorm_room': "TEXT NOT NULL DEFAULT ''",
        'major_code': "TEXT NOT NULL DEFAULT ''",
        # 基础
        'student_no': "TEXT NOT NULL DEFAULT ''", 'name': "TEXT NOT NULL DEFAULT ''",
        'former_name': "TEXT NOT NULL DEFAULT ''", 'id_card': "TEXT NOT NULL DEFAULT ''",
        'gender': "TEXT NOT NULL DEFAULT ''", 'nation': "TEXT NOT NULL DEFAULT ''",
        'birthday': "TEXT NOT NULL DEFAULT ''", 'political': "TEXT NOT NULL DEFAULT ''",
        'phone': "TEXT NOT NULL DEFAULT ''", 'photo': "TEXT NOT NULL DEFAULT ''",
        'counselor': "TEXT NOT NULL DEFAULT ''", 'head_teacher': "TEXT NOT NULL DEFAULT ''",
        'class_duty': "TEXT NOT NULL DEFAULT ''", 'school_length': "TEXT NOT NULL DEFAULT ''",
        'edu_level': "TEXT NOT NULL DEFAULT ''", 'enroll_status': "TEXT NOT NULL DEFAULT ''",
        'league_at': "TEXT NOT NULL DEFAULT ''", 'party_at': "TEXT NOT NULL DEFAULT ''",
        # 招生
        'exam_province': "TEXT NOT NULL DEFAULT ''", 'source_kind': "TEXT NOT NULL DEFAULT ''",
        'admit_kind': "TEXT NOT NULL DEFAULT ''", 'middle_school': "TEXT NOT NULL DEFAULT ''",
        'enroll_score': 'NUMERIC(12,2)', 'exam_no': "TEXT NOT NULL DEFAULT ''",
        'notice_no': "TEXT NOT NULL DEFAULT ''", 'enroll_month': "TEXT NOT NULL DEFAULT ''",
        'enroll_year': "TEXT NOT NULL DEFAULT ''", 'current_grade': "TEXT NOT NULL DEFAULT ''",
        # 户籍
        'id_card_address': "TEXT NOT NULL DEFAULT ''", 'hukou_address': "TEXT NOT NULL DEFAULT ''",
        'home_address': "TEXT NOT NULL DEFAULT ''", 'birthplace': "TEXT NOT NULL DEFAULT ''",
        'hukou_kind': "TEXT NOT NULL DEFAULT ''", 'police_station': "TEXT NOT NULL DEFAULT ''",
        'xinjiang_hukou': "TEXT NOT NULL DEFAULT ''", 'south_xinjiang': "TEXT NOT NULL DEFAULT ''",
        'bingtuan_hukou': "TEXT NOT NULL DEFAULT ''",
        # 家校
        'family_kind': "TEXT NOT NULL DEFAULT ''", 'father_name': "TEXT NOT NULL DEFAULT ''",
        'father_phone': "TEXT NOT NULL DEFAULT ''", 'father_work': "TEXT NOT NULL DEFAULT ''",
        'mother_name': "TEXT NOT NULL DEFAULT ''", 'mother_phone': "TEXT NOT NULL DEFAULT ''",
        'mother_work': "TEXT NOT NULL DEFAULT ''", 'guardian_name': "TEXT NOT NULL DEFAULT ''",
        'guardian_phone': "TEXT NOT NULL DEFAULT ''", 'village_name': "TEXT NOT NULL DEFAULT ''",
        'village_phone': "TEXT NOT NULL DEFAULT ''",
        # 社媒
        'wechat': "TEXT NOT NULL DEFAULT ''", 'qq': "TEXT NOT NULL DEFAULT ''",
        'douyin': "TEXT NOT NULL DEFAULT ''", 'xiaohongshu': "TEXT NOT NULL DEFAULT ''",
        # 资助
        'bank_card': "TEXT NOT NULL DEFAULT ''", 'bank_no': "TEXT NOT NULL DEFAULT ''",
        'bank_name': "TEXT NOT NULL DEFAULT ''", 'tuition_fee': "TEXT NOT NULL DEFAULT ''",
        'dorm_fee': "TEXT NOT NULL DEFAULT ''", 'book_fee': "TEXT NOT NULL DEFAULT ''",
        'disabled': "TEXT NOT NULL DEFAULT ''", 'dibao': "TEXT NOT NULL DEFAULT ''",
        'poverty_monitor': "TEXT NOT NULL DEFAULT ''", 'veteran': "TEXT NOT NULL DEFAULT ''",
        'difficulty_level': "TEXT NOT NULL DEFAULT ''", 'grant_level': "TEXT NOT NULL DEFAULT ''",
        'note': "TEXT NOT NULL DEFAULT ''",
        # 审计
        'created_at': "TEXT NOT NULL DEFAULT (datetime('now'))",
        'updated_at': "TEXT NOT NULL DEFAULT (datetime('now'))",
        'updated_by': 'TEXT',
    }
    ddl.append('CREATE TABLE student (' + ', '.join(f'{k} {v}' for k, v in cols.items()) + ')')

    # 部分唯一索引（SQLite 也支持 WHERE）
    for name, col in [
        ('uniq_student_no', 'student_no'), ('uniq_student_idcard', 'id_card'),
        ('uniq_student_phone', 'phone'), ('uniq_student_wechat', 'wechat'),
        ('uniq_student_qq', 'qq'), ('uniq_student_douyin', 'douyin'),
        ('uniq_student_xhs', 'xiaohongshu'), ('uniq_student_exam', 'exam_no'),
        ('uniq_student_notice', 'notice_no'), ('uniq_student_bank', 'bank_card'),
    ]:
        ddl.append(
            f"CREATE UNIQUE INDEX {name} ON student({col}) WHERE {col} <> ''")

    with engine.begin() as conn:
        for stmt in ddl:
            conn.execute(text(stmt))


# ---------------------------------------------------------------------------
# 测试数据
# ---------------------------------------------------------------------------

def full_student(**overrides) -> dict:
    """一份完整合法的学生数据（21 个必填都填了）。"""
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
    print('=' * 70)
    print('本地测试：SQLite + FastAPI TestClient')
    print('=' * 70)

    create_tables()
    from fastapi.testclient import TestClient
    client = TestClient(app)

    # ---- 0. 健康检查 ----
    print('\n[0] 健康检查')
    r = client.get('/api/health')
    check(r.status_code == 200, 'GET /api/health → 200', f'{r.status_code} {r.text[:200]}')

    # ---- 1. 21 个必填字段：逐个删掉，都应该报错 ----
    print('\n[1] 必填校验（21 个字段逐个测试）')
    for field_key in REQUIRED_API:
        payload = full_student()
        del payload[field_key]
        r = client.post('/api/students', json=payload)
        detail = r.json().get('detail', []) if r.status_code >= 400 else []
        hit = isinstance(detail, list) and any(
            field_key in (d.get('loc') or []) for d in detail)
        check(r.status_code == 422 and hit, f'缺少 {field_key} → 422 且指出该字段',
              f'status={r.status_code} detail={str(detail)[:120]}')

    # ---- 2. 全部填了 → 成功 ----
    print('\n[2] 完整数据新增')
    r = client.post('/api/students', json=full_student())
    student = r.json() if r.status_code in (200, 201) else {}
    check(r.status_code in (200, 201) and 'id' in student, '完整数据 → 201 并返回 id',
          f'{r.status_code} {r.text[:200]}')
    sid = student.get('id', '')

    # ---- 3. 空字符串：文本字段可以空，数字字段空串当 null ----
    print('\n[3] 空字符串处理')
    r = client.post('/api/students', json=full_student(
        studentNo='2025002', idCard='650102200501015678', phone='13800138002',
        enrollScore='', note='', wechat='', qq='',
    ))
    check(r.status_code in (200, 201), 'enrollScore 传空串 → 成功（当 null）',
          f'{r.status_code} {r.text[:200]}')
    if r.status_code == 200:
        check(r.json().get('enrollScore') is None, 'enrollScore 存成 null')
    r2 = client.post('/api/students', json=full_student(
        studentNo='2025003', idCard='650102200501019999', phone='13800138003',
        enrollScore=None,
    ))
    check(r2.status_code in (200, 201), 'enrollScore 传 null → 成功', f'{r2.status_code}')

    # ---- 4. 10 个唯一字段 ----
    print('\n[4] 唯一校验（10 个字段）')
    uniq_cases = [
        ('studentNo', '2025001', '学号'),
        ('idCard', '650102200501011234', '身份证号'),
        ('phone', '13800138001', '本人联系电话'),
    ]
    for index, (field, value, label) in enumerate(uniq_cases):
        # 先取基础数据再覆盖字段 —— 不能写 full_student(studentNo=..., **{field: value})，
        # 同一个键传两次会 TypeError。
        # 每次换一套学号/身份证/电话，否则第二个用例撞的是「学号重复」。
        payload = full_student(
            studentNo=f'99910{index}',
            idCard=f'6501022005010188{index:02d}',
            phone=f'1380013888{index}')
        payload[field] = value
        r = client.post('/api/students', json=payload)
        check(r.status_code == 400 and label in r.text, f'{label} 重复 → 400',
              f'{r.status_code} {r.text[:150]}')

    # 剩下的唯一字段需要先有一条带值的记录
    r = client.post('/api/students', json=full_student(
        studentNo='2025010', idCard='650102200501017777', phone='13800138010',
        wechat='wx_test', qq='12345678', douyin='dy_test',
        xiaohongshu='xhs_test', examNo='EXAM001', noticeNo='NOTICE001',
        bankCard='6222021234567890123',
    ))
    check(r.status_code in (200, 201), '建立带社媒/考生号/银行卡的记录', f'{r.status_code} {r.text[:150]}')
    # 每个字段用不同的学号/身份证/电话 —— 否则第二次就撞上「学号重复」，
    # 测的就不是目标字段了（踩过）。
    for index, (field, value, label) in enumerate([
        ('wechat', 'wx_test', '微信号'), ('qq', '12345678', 'QQ号'),
        ('douyin', 'dy_test', '抖音号'), ('xiaohongshu', 'xhs_test', '小红书账号'),
        ('examNo', 'EXAM001', '考生号'), ('noticeNo', 'NOTICE001', '通知书编号'),
        ('bankCard', '6222021234567890123', '本人社保卡/银行卡号'),
    ]):
        payload = full_student(
            studentNo=f'99900{index:02d}',
            idCard=f'6501022005010166{index:02d}',
            phone=f'1380013886{index}')
        payload[field] = value
        r = client.post('/api/students', json=payload)
        check(r.status_code == 400 and label in r.text, f'{label} 重复 → 400',
              f'{r.status_code} {r.text[:150]}')

    # ---- 5. 空值不算重复 ----
    print('\n[5] 空值不参与唯一检查')
    r = client.post('/api/students', json=full_student(
        studentNo='2025020', idCard='650102200501015555', phone='13800138020',
        wechat='', qq='', douyin='', xiaohongshu=''))
    check(r.status_code in (200, 201), '四个社媒都空 → 不冲突', f'{r.status_code} {r.text[:150]}')
    r = client.post('/api/students', json=full_student(
        studentNo='2025021', idCard='650102200501014444', phone='13800138021',
        wechat='', qq='', douyin='', xiaohongshu=''))
    check(r.status_code in (200, 201), '再来一个也全空 → 仍然不冲突', f'{r.status_code} {r.text[:150]}')

    # ---- 6. PATCH 只改一个字段 ----
    print('\n[6] PATCH 只改一个字段')
    r = client.patch(f'/api/students/{sid}', json={'phone': '13900009999'})
    check(r.status_code == 200, '只改 phone → 成功', f'{r.status_code} {r.text[:200]}')
    if r.status_code == 200:
        check(r.json().get('phone') == '13900009999', 'phone 已更新')
        check(r.json().get('name') == '张三', 'name 没被清空')

    # ---- 7. PATCH 传空串：必填要拦 ----
    print('\n[7] PATCH 必填校验')
    r = client.patch(f'/api/students/{sid}', json={'gender': ''})
    check(r.status_code == 400 and '性别' in r.text, 'PATCH 性别为空 → 400',
          f'{r.status_code} {r.text[:150]}')
    r = client.patch(f'/api/students/{sid}', json={'className': ''})
    check(r.status_code == 400 and '班级' in r.text, 'PATCH 班级为空 → 400',
          f'{r.status_code} {r.text[:150]}')
    r = client.patch(f'/api/students/{sid}', json={'campus': ''})
    check(r.status_code == 400 and '校区' in r.text, 'PATCH 校区为空 → 400',
          f'{r.status_code} {r.text[:150]}')

    # ---- 8. PATCH 空串的选填字段（应该允许） ----
    print('\n[8] PATCH 选填字段可以清空')
    r = client.patch(f'/api/students/{sid}', json={'note': ''})
    check(r.status_code == 200, 'PATCH note 为空 → 成功', f'{r.status_code} {r.text[:150]}')
    r = client.patch(f'/api/students/{sid}', json={'enrollScore': ''})
    check(r.status_code == 200, 'PATCH enrollScore 空串 → 成功', f'{r.status_code} {r.text[:150]}')

    # ---- 9. 列表 + 筛选 ----
    print('\n[9] 列表与筛选')
    r = client.get('/api/students')
    check(r.status_code == 200, 'GET /api/students → 200', f'{r.status_code} {r.text[:150]}')
    if r.status_code == 200:
        data = r.json()
        check(data['total'] >= 1, f'列表有数据（total={data["total"]}）')
        check(len(data['items']) > 0, 'items 非空')
    r = client.get('/api/students', params={'page': 1, 'pageSize': 200})
    check(r.status_code == 200, '带分页参数 → 200（不报 college 必填）',
          f'{r.status_code} {r.text[:200]}')
    r = client.get('/api/students', params={'college': '交通工程学院'})
    check(r.status_code == 200, '按学院筛选 → 200', f'{r.status_code}')
    r = client.get('/api/students', params={'name': '张'})
    check(r.status_code == 200, '按姓名模糊筛选 → 200', f'{r.status_code}')

    # ---- 10. 详情 / 删除 ----
    print('\n[10] 详情与删除')
    r = client.get(f'/api/students/{sid}')
    check(r.status_code == 200 and r.json().get('id') == sid, 'GET 详情 → 200')
    r = client.get('/api/students/00000000-0000-0000-0000-000000000000')
    check(r.status_code == 404, '不存在的 id → 404', f'{r.status_code}')
    r = client.delete(f'/api/students/{sid}')
    check(r.status_code == 200, 'DELETE → 200', f'{r.status_code}')
    r = client.get(f'/api/students/{sid}')
    check(r.status_code == 404, '删除后查不到 → 404', f'{r.status_code}')

    # ---- 11. 字典（空库） ----
    print('\n[11] 字典接口（未导入时应友好提示）')
    r = client.get('/api/dict/nodes')
    check(r.status_code == 404 and '尚未初始化' in r.text, '未导入字典 → 404 且提示清楚',
          f'{r.status_code} {r.text[:150]}')
    r = client.get('/api/dict/values')
    check(r.status_code == 200 and r.json() == {}, '扁平字典空库 → 返回空对象',
          f'{r.status_code} {r.text[:150]}')

    # ---- 12. 照片上传 ----
    print('\n[12] 照片上传')
    # 先建一个学生（POST 返回 201，不是 200）
    r = client.post('/api/students', json=full_student(
        studentNo='2025030', idCard='650102200501013333', phone='13800138030'))
    pid = r.json().get('id', '') if r.status_code in (200, 201) else ''
    check(pid != '', '先建一个学生用于传照片', f'{r.status_code} {r.text[:200]}')
    if pid:
        # 1x1 PNG
        png = bytes.fromhex(
            '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4'
            '890000000a49444154789c6360000002000100ffff03000006000557bfabd400'
            '00000049454e44ae426082')
        r = client.post(f'/api/students/{pid}/photo',
                        files={'file': ('t.png', io.BytesIO(png), 'image/png')})
        check(r.status_code == 200, '上传 PNG → 200', f'{r.status_code} {r.text[:200]}')
        if r.status_code == 200:
            key = r.json().get('photo', '')
            check(key != '', f'返回文件路径 {key}')
            r2 = client.get(f'/api/students/{pid}')
            check(r2.json().get('photo') == key, '学生记录的 photo 字段已更新')
        # 不支持的格式
        r = client.post(f'/api/students/{pid}/photo',
                        files={'file': ('t.txt', io.BytesIO(b'hello'), 'text/plain')})
        check(r.status_code == 400, '上传 txt → 400', f'{r.status_code}')

    # ---- 13. 校验规则 ----
    print('\n[13] 字段校验规则')
    cases = [
        ('idCard', '12345', '身份证号应为 18 位'),
        ('phone', '123', '本人联系电话应为 11 位'),
        ('name', 'A', '至少 2 个汉字'),
        ('studentNo', '中国', '学号只能输入字母、数字'),
        ('wechat', '1abc', '微信号应为字母开头'),
        ('qq', 'abc', 'QQ 号应为'),
        ('bankCard', '123', '银行卡号应为'),
        ('bankNo', 'abc', '开户行行号应为 12 位数字'),
        ('bankName', '工行', '开户行名称应为 6 个以上汉字'),
        ('middleSchool', '中学', '中学校名应为 4 个以上汉字'),
    ]
    for field, value, expect in cases:
        payload = full_student(
            studentNo='8880001', idCard='650102200501012222', phone='13800138822')
        payload[field] = value
        r = client.post('/api/students', json=payload)
        check(r.status_code == 422 and expect in r.text, f'{field}={value} → 422（{expect}）',
              f'{r.status_code} {r.text[:150]}')

    # ---- 14. 当前年级不能早于入学年级 ----
    print('\n[14] 年级逻辑')
    r = client.post('/api/students', json=full_student(
        studentNo='8880002', idCard='650102200501011111', phone='13800138111',
        enrollYear='2025级', currentGrade='2023级'))
    check(r.status_code == 422 and '不能早于' in r.text, '当前年级早于入学年级 → 422',
          f'{r.status_code} {r.text[:150]}')

    # ---- 汇总 ----
    print('\n' + '=' * 70)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    if FAILURES:
        print('\n失败清单：')
        for item in FAILURES:
            print(f'  ✗ {item}')
    print('=' * 70)

    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
