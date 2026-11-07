"""
发布前检查：一次把所有能想到的问题都查出来。

跑法：python preflight.py
返回 0 表示可以发布，非 0 表示有问题。
"""
from __future__ import annotations

import ast
import io
import re
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

ROOT = Path(__file__).resolve().parent
APP = ROOT / 'app'

problems: list[str] = []
warnings: list[str] = []


def fail(msg: str) -> None:
    problems.append(msg)
    print(f'  [X] {msg}')


def warn(msg: str) -> None:
    warnings.append(msg)
    print(f'  [!] {msg}')


def ok(msg: str) -> None:
    print(f'  [OK] {msg}')


# ===========================================================================
# 1. 所有 .py 语法正确
# ===========================================================================
print('\n[1] Python 语法')
for path in sorted(APP.rglob('*.py')):
    try:
        ast.parse(path.read_text(encoding='utf-8'))
    except SyntaxError as exc:
        fail(f'{path.relative_to(ROOT)} 语法错误：{exc}')
ok(f'{len(list(APP.rglob("*.py")))} 个文件语法正确')

# ===========================================================================
# 2. 必填 / 唯一 / 选填 三处对齐
# ===========================================================================
print('\n[2] 字段规则对齐（前端 / 后端 / 数据库）')
schemas = (APP / 'schemas.py').read_text(encoding='utf-8')
students = (APP / 'api' / 'students.py').read_text(encoding='utf-8')
schema_sql = (ROOT / 'schema.sql').read_text(encoding='utf-8')
front = (ROOT.parent / 'src' / 'local-student-schema.ts').read_text(encoding='utf-8')
fblock = front[front.index('export const STUDENT_FIELDS'):front.index('] as const', front.index('export const STUDENT_FIELDS'))]

# 前端的唯一字段
front_unique = set(re.findall(r"key:\s*'(\w+)'[^}]*?unique:\s*true", fblock))
front_unique_snake = {re.sub(r'([a-z0-9])([A-Z])', r'\1_\2', k).lower() for k in front_unique}

# 后端的唯一字段
# 注意：不能简单找第一个 ']' —— 类型标注 list[tuple[str, str]] 里也有，
# 必须找行首的 ']'（列表结束）
uniq_start = students.index('UNIQUE_FIELDS')
uniq_end = students.index('\n]', uniq_start)
back_block = students[uniq_start:uniq_end]
back_unique = set(re.findall(r"\('(\w+)',", back_block))

if front_unique_snake == back_unique:
    ok(f'唯一字段一致（{len(front_unique)} 个）')
else:
    fail(f'唯一字段不一致：前端多 {front_unique_snake - back_unique}，后端多 {back_unique - front_unique_snake}')

# 数据库的唯一索引
sql_indexes = set(re.findall(r'CREATE UNIQUE INDEX (uniq_student_\w+)', schema_sql))
if len(sql_indexes) == len(back_unique):
    ok(f'数据库唯一索引 {len(sql_indexes)} 个，和后端一致')
else:
    fail(f'数据库索引 {len(sql_indexes)} 个，后端唯一字段 {len(back_unique)} 个，数量不符')

# 前端的必填字段
front_required = set(re.findall(r"key:\s*'(\w+)'[^}]*?required:\s*true", fblock))
front_required_snake = {re.sub(r'([a-z0-9])([A-Z])', r'\1_\2', k).lower() for k in front_required}

# 后端 StudentBaseSchema 里 Field(...) 的字段
base = schemas[schemas.index('class StudentBaseSchema'):schemas.index('class StudentCreateSchema')]
back_required = set()
for line in base.split('\n'):
    m = re.match(r'\s{4}(\w+):.*Field\(\.\.\.', line)
    if m:
        back_required.add(m.group(1))

if front_required_snake == back_required:
    ok(f'必填字段一致（{len(front_required)} 个）')
else:
    fail(f'必填不一致：前端多 {front_required_snake - back_required}，后端多 {back_required - front_required_snake}')

# ===========================================================================
# 3. 校验正则前后端一致
# ===========================================================================
print('\n[3] 校验正则（用样本实测行为）')
back_consts = dict(re.findall(r"(\w+)_PATTERN\s*=\s*re\.compile\(r'([^']+)'\)", schemas))
front_rules = dict(re.findall(r"\{\s*key:\s*'(\w+)',[^}]*?pattern:\s*/([^/\n]+)/", fblock))

SAMPLES = ['', 'a', 'ab', 'abc123', 'Abc123', 'AB12', '123', '12345', '012345',
           '55185294', '13800138001', '12800138001', '10000000000',
           'as156156', 'DY_123', 'dy.123', 'dy_123', 'xhs_test', 'ZhangSan',
           '张三', '张', '阿卜杜拉·买买提', '650102200501011234', '65010220050101123X',
           '6222021234567890123', '123456789012', 'EXAM001', '啊手动阀中学', '中国工商银行']

BACK_MAP = {
    'name': 'NAME', 'formerName': 'NAME', 'fatherName': 'NAME', 'motherName': 'NAME',
    'guardianName': 'NAME', 'villageName': 'NAME', 'counselor': 'NAME', 'headTeacher': 'NAME',
    'phone': 'PHONE', 'fatherPhone': 'PHONE_LOOSE', 'motherPhone': 'PHONE_LOOSE',
    'guardianPhone': 'PHONE_LOOSE', 'villagePhone': 'PHONE_LOOSE',
    'idCard': 'ID_CARD', 'wechat': 'WECHAT', 'qq': 'QQ', 'douyin': 'DOUYIN',
    'xiaohongshu': 'XHS', 'bankCard': 'BANK_CARD', 'bankNo': 'BANK_NO',
    'bankName': 'BANK_NAME', 'middleSchool': 'MIDDLE_SCHOOL',
    'examNo': 'ALNUM', 'noticeNo': 'ALNUM', 'studentNo': 'ALNUM',
}

rule_bad = 0
for field, fpat in sorted(front_rules.items()):
    const = BACK_MAP.get(field)
    if const is None:
        continue
    bpat = back_consts.get(const, '')
    try:
        fr = re.compile(fpat)
        br = re.compile(bpat)
    except re.error as exc:
        fail(f'{field} 正则编译失败：{exc}')
        rule_bad += 1
        continue
    diff = [s for s in SAMPLES if bool(fr.fullmatch(s)) != bool(br.fullmatch(s))]
    if diff:
        fail(f'{field} 规则不一致（样本 {diff[:3]}）')
        rule_bad += 1
if rule_bad == 0:
    ok(f'{len(front_rules)} 个字段的校验规则前后端一致')

# ===========================================================================
# 4. 关键路由存在
# ===========================================================================
print('\n[4] 路由完整性')
routes = {
    'GET /students': r"@router\.get\('', response_model=StudentListOut\)",
    'POST /students': r"@router\.post\(''",
    'GET /students/{id}': r"@router\.get\('/\{student_id\}'",
    'PATCH /students/{id}': r"@router\.patch\('/\{student_id\}'",
    'DELETE /students/{id}': r"@router\.delete\('/\{student_id\}'",
}
for name, pattern in routes.items():
    if re.search(pattern, students):
        ok(name)
    else:
        fail(f'缺路由 {name}')

dicts = (APP / 'api' / 'dicts.py').read_text(encoding='utf-8')
for name, pattern in {
    'GET /dict/nodes': r"@router\.get\('/nodes'",
    'POST /dict/import': r"@router\.post\('/import'",
    'GET /dict/versions': r"@router\.get\('/versions'",
    'GET /dict/values': r"@router\.get\('/values'",
    'POST /dict/values': r"@router\.post\('/values'",
}.items():
    if re.search(pattern, dicts):
        ok(name)
    else:
        fail(f'缺路由 {name}')

photos = (APP / 'api' / 'photos.py').read_text(encoding='utf-8')
for name, pattern in {
    'POST /students/{id}/photo': r"@router\.post\('/\{student_id\}/photo'",
    'GET /students/{id}/photo': r"@router\.get\('/\{student_id\}/photo'",
    'DELETE /students/{id}/photo': r"@router\.delete\('/\{student_id\}/photo'",
}.items():
    if re.search(pattern, photos):
        ok(name)
    else:
        fail(f'缺路由 {name}')

# ===========================================================================
# 5. 筛选参数必须可选（踩过的坑）
# ===========================================================================
print('\n[5] 筛选参数可选性')
qblock = schemas[schemas.index('class StudentQuerySchema'):schemas.index('class DictNodeOut')]
if 'Field(...' in qblock:
    fail('StudentQuerySchema 里有必填字段（会导致列表 400）')
else:
    ok('筛选参数全部可选')

# ===========================================================================
# 6. merged 用全部列（踩过的坑）
# ===========================================================================
print('\n[6] PATCH 的 merged 构造')
if 'merged = {col.name: getattr(student, col.name) for col in Student.__table__.columns}' in students:
    ok('merged 用全部列打底')
else:
    fail('merged 没有用全部列（必填检查会误报）')

# ===========================================================================
# 7. 空串转 None（踩过的坑）
# ===========================================================================
print('\n[7] 空串处理')
if schemas.count('_v_enroll_score') >= 2:
    ok('enroll_score 空串转 None（新增 + 修改两处都处理了）')
else:
    fail('enroll_score 空串处理不全')

# ===========================================================================
# 8. 密码等敏感信息泄漏检查
# ===========================================================================
print('\n[8] 敏感信息')
for path in APP.rglob('*.py'):
    content = path.read_text(encoding='utf-8')
    if 'Zmx123' in content:
        fail(f'{path.relative_to(ROOT)} 里硬编码了数据库密码')
if 'Zmx123' not in (APP / 'config.py').read_text(encoding='utf-8'):
    ok('代码里没有硬编码数据库密码（走环境变量）')

# ===========================================================================
print('\n[9] 依赖完整性（代码 import 的包必须写进 requirements.txt）')
#
# 这一项是踩坑后加的：import_template.py 里用了 openpyxl，
# 但 requirements.txt 忘了写，本地能跑、容器启动就
# ModuleNotFoundError，整个 API 起不来。

# 标准库名字（不用写进 requirements）
import sys as _sys
STDLIB = set(_sys.stdlib_module_names) | {'__future__'}

# 第三方库的 import 名 → pip 包名（两者不总是一样的）
PIP_NAME = {
    'fastapi': 'fastapi',
    'uvicorn': 'uvicorn',
    'sqlalchemy': 'sqlalchemy',
    'psycopg': 'psycopg',
    'pydantic': 'pydantic',
    'pydantic_settings': 'pydantic-settings',
    'multipart': 'python-multipart',
    'openpyxl': 'openpyxl',
}

requirements_text = (ROOT / 'requirements.txt').read_text(encoding='utf-8').lower()
declared = {
    line.split('==')[0].split('[')[0].strip()
    for line in requirements_text.splitlines()
    if line.strip() and not line.strip().startswith('#')
}

used_third_party: set[str] = set()
for path in APP.rglob('*.py'):
    tree = ast.parse(path.read_text(encoding='utf-8'))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                used_third_party.add(alias.name.split('.')[0])
        elif isinstance(node, ast.ImportFrom):
            # 相对导入（level > 0）是本项目内部模块，跳过
            if node.level > 0 or node.module is None:
                continue
            used_third_party.add(node.module.split('.')[0])

missing: list[str] = []
for module in sorted(used_third_party):
    if module in STDLIB:
        continue
    pip = PIP_NAME.get(module, module).lower()
    if pip not in declared:
        missing.append(f'{module}（应该写 {pip}）')

if missing:
    for item in missing:
        fail(f'requirements.txt 少了 {item} —— 容器会启动失败')
else:
    third = sorted(m for m in used_third_party if m not in STDLIB)
    ok(f'代码用到的 {len(third)} 个第三方包都已在 requirements.txt 里')


# ===========================================================================
print('\n' + '=' * 70)
if problems:
    print(f'✗ 发现 {len(problems)} 个问题')
    for p in problems:
        print(f'   - {p}')
    print('=' * 70)
    sys.exit(1)

print('✓ 预检全部通过，可以发布')
if warnings:
    print(f'（{len(warnings)} 条提醒）')
print('=' * 70)
sys.exit(0)
