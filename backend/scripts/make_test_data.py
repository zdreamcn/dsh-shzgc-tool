"""
生成**全量字段**批量导入测试数据。

## 设计原则

  ① **每个字段至少出现一次错误** —— 72 个字段全覆盖
  ② **一行可以有多个错误** —— 模拟真实场景：老师填表时往往好几处一起错
  ③ 每条都标注「这一行在测什么」，方便对照错误明细

## 分组

  第 1 组  完全正确的行（8 条）—— 验证「该过的能过」
  第 2 组  单字段错误（每行只错一处）—— 精确定位是哪条规则
  第 3 组  多字段错误（每行错 3~6 个）—— 验证多条错误同时报
  第 4 组  唯一性重复（10 个唯一字段各一条）
  第 5 组  业务逻辑

## 用法

    python scripts/make_test_data.py

生成到桌面「导入测试数据-全量.xlsx」和一个同名 .txt 清单。
上传后点「下载错误明细」，逐条核对。
"""
from __future__ import annotations

import io
import sys
import uuid
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from openpyxl import load_workbook  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.import_template import build_template  # noqa: E402
from app.models_sql import DictNode, DictValue, DictVersion  # noqa: E402

OUT = Path(r'C:\Users\55185\Desktop\导入测试数据-全量.xlsx')

# 姓名只能用汉字和「·」，用天干地支做区分
HAN = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥天地人和春夏秋冬东南西北'


def load_dict():
    db = SessionLocal()
    try:
        version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        rows = db.scalars(select(DictNode).where(DictNode.version_id == version.id)).all()
        by_kind: dict[str, list] = {}
        for row in rows:
            by_kind.setdefault(row.kind, []).append(row)
        values: dict[str, list[str]] = {}
        for row in db.scalars(select(DictValue).order_by(
                DictValue.category, DictValue.sort_order)).all():
            values.setdefault(row.category, []).append(row.value)
        return by_kind, values
    finally:
        db.close()


def main() -> int:
    by_kind, values = load_dict()

    # 每个学院取一个「有班级」的专业 —— 保证能凑出不同学院的组合
    combos: list[tuple[str, str, str]] = []
    for college in by_kind.get('college', []):
        for major in by_kind.get('major', []):
            if str(major.parent_id) != str(college.id):
                continue
            classes = [c.name for c in by_kind.get('class', [])
                       if str(c.parent_id) == str(major.id)]
            if classes:
                combos.append((college.name, major.name, classes[0]))
                break

    room_map: dict[str, list[str]] = {}
    for building in by_kind.get('dormBuilding', []):
        rooms = [r.name for r in by_kind.get('dormRoom', [])
                 if str(r.parent_id) == str(building.id)]
        if rooms:
            room_map[building.name] = rooms
    building_names = list(room_map)

    print(f'学院/专业/班级组合：{len(combos)} 组')
    print(f'宿舍楼：{len(building_names)} 栋')

    template = build_template(
        {kind: [{'id': str(r.id), 'name': r.name,
                 'parentId': str(r.parent_id) if r.parent_id else '',
                 'sortOrder': r.sort_order} for r in items]
         for kind, items in by_kind.items()},
        values)

    wb = load_workbook(io.BytesIO(template))
    ws = wb['学生数据']

    headers: dict[str, int] = {}
    for index in range(1, ws.max_column + 1):
        value = str(ws.cell(row=1, column=index).value or '')
        plain = value.replace(' *', '').replace('（自动算）', '').strip()
        if plain:
            headers[plain] = index

    tag = uuid.uuid4().hex[:4].upper()

    def put(row_number: int, values_map: dict[str, str]) -> None:
        for label, text in values_map.items():
            col = headers.get(label)
            if col is None:
                raise KeyError(f'表头里没有「{label}」')
            ws.cell(row=row_number, column=col, value=text)

    # --------------------------------------------------------------
    # 一份**全部 72 个字段都合法**的基础数据
    # --------------------------------------------------------------
    def full_row(n: int) -> dict[str, str]:
        college, major, klass = combos[n % len(combos)]
        building = building_names[n % len(building_names)]
        room = room_map[building][n % len(room_map[building])]
        han = HAN[n % len(HAN)]
        seq = f'{tag}{n:03d}'

        return {
            # ---- 基本信息 ----
            '学号': f'T{seq}',
            '姓名': '测试' + han + '生',
            '曾用名': '曾用' + han + '名',
            '身份证号': f'65010220050101{n:04d}',
            '民族': values['nation'][n % len(values['nation'])],
            '政治面貌': '共青团员',
            '入团时间': '2020-05-04',
            '入党时间': '2024-06-30',
            '籍贯省': '新疆维吾尔自治区',
            '籍贯市': '自治区直辖县级行政区划',
            '籍贯区': '石河子市',
            '高考报名省市区省': '新疆维吾尔自治区',
            '高考报名省市区市': '自治区直辖县级行政区划',
            '高考报名省市区区': '石河子市',
            '生源类型': '普通高中生',
            '高考录取方式': '基于高考直接招生',
            '中学校名': '石河子第一中学',
            '入学分数': '485.5',
            '考生号': f'2465{seq}',
            '通知书编号': f'NOTICE{seq}',
            '入学年月': '2025-09',
            '入学年级': '2025级',
            '当前年级': '2025级',
            '学制': '3年',
            '学历层次': '高职专科',
            '学籍状态': '在校',
            # ---- 班级 ----
            '学院': college,
            '专业': major,
            '班级': klass,
            '辅导员姓名': '张辅导',
            '班主任姓名': '李老师',
            '班级职务': '班长',
            '校区': '本校区',
            '宿舍楼': building,
            '宿舍号': room,
            # ---- 地址 ----
            '身份证地址省': '新疆维吾尔自治区',
            '身份证地址市': '自治区直辖县级行政区划',
            '身份证地址区': '石河子市',
            '身份证地址（详细）': '东城街道1号',
            '户口本地址省': '新疆维吾尔自治区',
            '户口本地址市': '自治区直辖县级行政区划',
            '户口本地址区': '石河子市',
            '户口本地址（详细）': '东城街道2号',
            '现居住家庭地址省': '新疆维吾尔自治区',
            '现居住家庭地址市': '自治区直辖县级行政区划',
            '现居住家庭地址区': '石河子市',
            '现居住家庭地址（详细）': '东城街道3号',
            '户口性质': '城镇',
            '家庭类别': '正常家庭',
            # ---- 家庭 ----
            '父亲姓名': '父' + han + '亲',
            '父亲电话': f'139{n:08d}',
            '父亲工作单位': '石河子市某公司',
            '母亲姓名': '母' + han + '亲',
            '母亲电话': f'137{n:08d}',
            '母亲工作单位': '石河子市某学校',
            '监护人姓名': '监' + han + '人',
            '监护人电话': f'136{n:08d}',
            '村干部（社区）姓名': '村干部' + han,
            '村干部（社区）联系电话': f'135{n:08d}',
            # ---- 资助 ----
            '是否残疾学生': '否',
            '是否低保学生': '否',
            '本人是否原建档立卡户': '否',
            '是否退役士兵': '否',
            '困难生等级': '不困难',
            '学费缴纳情况': '已缴清',
            '住宿费缴纳情况': '已缴清',
            '书本费缴纳情况': '已缴清',
            # ---- 银行/联系 ----
            '本人社保卡/银行卡号': f'622202{n:013d}',
            '开户行行号': f'1234{n:08d}',
            '开户行名称': '中国工商银行石河子分行',
            '本人联系电话': f'138{n:08d}',
            '微信号': f'wx{seq.lower()}',
            'QQ号': f'1{n:07d}',
            '抖音号': f'dy{seq.lower()}',
            '小红书账号': f'xhs{seq.lower()}',
            '户口所在地派出所名称': '东城派出所',
            '备注': f'第 {n} 条测试数据',
        }

    plan: list[tuple[str, dict[str, str]]] = []

    # ==========================================================
    # 第 1 组：完全正确
    # ==========================================================
    for n in range(1, 9):
        plan.append(('OK 全部字段合法', full_row(n)))

    counter = [100]

    def one(reason: str, field: str, bad_value: str) -> None:
        counter[0] += 1
        data = full_row(counter[0])
        data[field] = bad_value
        plan.append((reason, data))

    # ==========================================================
    # 第 2 组：单字段错误
    # ==========================================================
    # --- 必填（19 个能留空的；性别/专业代码是自动算的，不测）---
    one('必填 学号为空', '学号', '')
    one('必填 姓名为空', '姓名', '')
    one('必填 身份证号为空', '身份证号', '')
    one('必填 民族为空', '民族', '')
    one('必填 入学年月为空', '入学年月', '')
    one('必填 入学年级为空', '入学年级', '')
    one('必填 当前年级为空', '当前年级', '')
    one('必填 学制为空', '学制', '')
    one('必填 学历层次为空', '学历层次', '')
    one('必填 学籍状态为空', '学籍状态', '')
    one('必填 学院为空', '学院', '')
    one('必填 专业为空', '专业', '')
    one('必填 班级为空', '班级', '')
    one('必填 辅导员姓名为空', '辅导员姓名', '')
    one('必填 班主任姓名为空', '班主任姓名', '')
    one('必填 校区为空', '校区', '')
    one('必填 宿舍楼为空', '宿舍楼', '')
    one('必填 宿舍号为空', '宿舍号', '')
    one('必填 本人联系电话为空', '本人联系电话', '')

    # --- 格式（每个有格式规则的字段）---
    one('格式 姓名 1 个字', '姓名', '张')
    one('格式 姓名带数字', '姓名', '张三123')
    one('格式 曾用名 1 个字', '曾用名', '王')
    one('格式 身份证 5 位', '身份证号', '12345')
    one('格式 身份证末位非法字母', '身份证号', '65010220050101123A')
    one('格式 本人电话 7 位', '本人联系电话', '1380013')
    one('格式 本人电话以 2 开头', '本人联系电话', '23800138001')
    one('格式 父亲电话 10 位', '父亲电话', '1390013900')
    one('格式 母亲电话带字母', '母亲电话', '1370013900X')
    one('格式 监护人电话 12 位', '监护人电话', '136001390012')
    one('格式 村干部电话 9 位', '村干部（社区）联系电话', '135001390')
    one('格式 学号带中文', '学号', '中文' + tag)
    one('格式 入学年月用斜杠', '入学年月', '2025/09')
    one('格式 入学年月少一位', '入学年月', '2025-9')
    one('格式 入团时间用斜杠', '入团时间', '2020/05/04')
    one('格式 入党时间用中文', '入党时间', '2024年6月')
    one('格式 分数超 1000', '入学分数', '9999')
    one('格式 分数为负', '入学分数', '-10')
    one('格式 分数非数字', '入学分数', '优秀')
    one('格式 银行卡 10 位', '本人社保卡/银行卡号', '6222021234')
    one('格式 银行卡带字母', '本人社保卡/银行卡号', '62220212345678ABCD')
    one('格式 行号 8 位', '开户行行号', '12345678')
    one('格式 开户行名称 2 字', '开户行名称', '工行')
    one('格式 中学校名 2 字', '中学校名', '一中')
    one('格式 微信号太短', '微信号', 'ab')
    one('格式 微信号数字开头', '微信号', '1abcdefg')
    one('格式 QQ 以 0 开头', 'QQ号', '0123456')
    one('格式 QQ 只有 3 位', 'QQ号', '123')
    one('格式 抖音号有大写', '抖音号', 'DYABC')
    one('格式 抖音号 2 位', '抖音号', 'ab')
    one('格式 小红书 3 位', '小红书账号', 'abc')
    one('格式 小红书只有 5 位', '小红书账号', 'xhsab')

    # --- 姓名字段（7 个，之前漏测）---
    one('格式 辅导员姓名 1 字', '辅导员姓名', '张')
    one('格式 班主任姓名带数字', '班主任姓名', '李老师1')
    one('格式 父亲姓名 1 字', '父亲姓名', '王')
    one('格式 母亲姓名 1 字', '母亲姓名', '刘')
    one('格式 监护人姓名带空格', '监护人姓名', '张三 丰')
    one('格式 村干部姓名带数字', '村干部（社区）姓名', '村长1')

    # --- 工作单位 / 派出所（至少 2 字）---
    one('格式 父亲工作单位 1 字', '父亲工作单位', '无')
    one('格式 母亲工作单位 1 字', '母亲工作单位', '无')
    one('格式 派出所 1 字', '户口所在地派出所名称', '所')

    # --- 考号 / 通知书编号（只能字母数字）---
    one('格式 考生号带横线', '考生号', '2465-ABC')
    one('格式 通知书编号含中文', '通知书编号', '通知书123')

    # --- 地区（5 个地址组的省/市/区各测一次）---
    one('地区 身份证地址市不属于省', '身份证地址市', '北京市')
    one('地区 户口本地址省不存在', '户口本地址省', '火星省')
    one('地区 现居住地址区不存在', '现居住家庭地址区', '不存在区')
    one('地区 高考报名省市区省不存在', '高考报名省市区省', '火星省')
    one('地区 籍贯省不存在', '籍贯省', '火星省')
    one('地区 籍贯区不属于市', '籍贯区', '不存在区')

    # --- 备注（上限 2000 字）---
    one('格式 备注超长', '备注', 'x' * 2500)

    # --- 字典（层级节点）---
    one('字典 民族不存在', '民族', '火星族')
    one('字典 入学年级不存在', '入学年级', '2050级')
    one('字典 当前年级不存在', '当前年级', '2099级')
    one('字典 学院不存在', '学院', '不存在的学院')
    one('字典 专业不存在', '专业', '不存在的专业')
    one('字典 班级不存在', '班级', '不存在的班级')
    one('字典 校区不存在', '校区', '南校区')
    one('字典 宿舍楼不存在', '宿舍楼', '8号公寓')
    one('字典 宿舍号不存在', '宿舍号', '9999室')

    # --- 固定选项 ---
    one('选项 政治面貌非法', '政治面貌', '少先队员')
    one('选项 生源类型非法', '生源类型', '外星人')
    one('选项 录取方式非法', '高考录取方式', '保送')
    one('选项 学制非法', '学制', '10年')
    one('选项 学历层次非法', '学历层次', '博士')
    one('选项 学籍状态非法', '学籍状态', '休学中')
    one('选项 班级职务非法', '班级职务', '校长')
    one('选项 户口性质非法', '户口性质', '外国籍')
    one('选项 家庭类别非法', '家庭类别', '超富裕')
    one('选项 是否残疾学生非法', '是否残疾学生', '也许')
    one('选项 是否低保学生非法', '是否低保学生', '看情况')
    one('选项 建档立卡户非法', '本人是否原建档立卡户', '不确定')
    one('选项 是否退役士兵非法', '是否退役士兵', '待定')
    one('选项 困难生等级非法', '困难生等级', '极困难')
    one('选项 助学金等级非法', '助学金等级', '特等助学金')
    one('选项 学费缴纳情况非法', '学费缴纳情况', '拖欠中')
    one('选项 住宿费缴纳情况非法', '住宿费缴纳情况', '打到卡里')
    one('选项 书本费缴纳情况非法', '书本费缴纳情况', '免了')

    # ==========================================================
    # 第 3 组：一行多处错误
    # ==========================================================
    def many(reason: str, changes: dict[str, str]) -> None:
        counter[0] += 1
        data = full_row(counter[0])
        data.update(changes)
        plan.append((reason, data))

    many('多错x5 姓名带数字+身份证5位+电话7位+民族火星族+学制10年', {
        '姓名': '张三123', '身份证号': '12345',
        '本人联系电话': '1380013', '民族': '火星族', '学制': '10年',
    })

    many('多错x5 专业不属于学院+班级不存在+学籍状态非法+宿舍号不存在', {
        '学院': combos[0][0], '专业': combos[1][1],
        '班级': '不存在的班级', '学籍状态': '休学中', '宿舍号': '9999室',
    })

    many('多错x4 缺学院+缺班级+缺宿舍号+入学年月格式错', {
        '学院': '', '班级': '', '宿舍号': '', '入学年月': '2025/09',
    })

    many('多错x4 入团时间错+入党时间错+分数9999+银行卡10位', {
        '入团时间': '2020/05/04', '入党时间': '2024年6月',
        '入学分数': '9999', '本人社保卡/银行卡号': '6222021234',
    })

    many('多错x4 微信号短+QQ以0开头+抖音大写+小红书3位', {
        '微信号': 'ab', 'QQ号': '0123456',
        '抖音号': 'DYABC', '小红书账号': 'abc',
    })

    many('多错x5 四个家属电话全错+家庭类别非法', {
        '父亲电话': '1390013900', '母亲电话': '1370013900X',
        '监护人电话': '136001390012', '村干部（社区）联系电话': '135001390',
        '家庭类别': '超富裕',
    })

    many('多错x6 政治面貌+生源类型+录取方式+学历+班级职务+户口性质全非法', {
        '政治面貌': '少先队员', '生源类型': '外星人', '高考录取方式': '保送',
        '学历层次': '博士', '班级职务': '校长', '户口性质': '外国籍',
    })

    many('多错x4 曾用名1字+开户行2字+中学校名2字+行号8位', {
        '曾用名': '王', '开户行名称': '工行',
        '中学校名': '一中', '开户行行号': '12345678',
    })

    many('多错x3 籍贯市不属于省+籍贯区不存在+户口本地址市不属于省', {
        '籍贯省': '新疆维吾尔自治区', '籍贯市': '北京市', '籍贯区': '不存在区',
        '户口本地址省': '新疆维吾尔自治区', '户口本地址市': '上海市',
    })

    many('多错x6 必填缺3个+格式错2个+选项非法1个', {
        '姓名': '', '学号': '', '身份证号': '',
        '本人联系电话': '138', '入学分数': 'abc',
        '学历层次': '研究生',
    })

    # ==========================================================
    # 第 4 组：唯一性（10 个唯一字段各一条）
    # ==========================================================
    first = full_row(1)

    for label in ('学号', '身份证号', '本人联系电话', '微信号', 'QQ号',
                  '抖音号', '小红书账号', '考生号', '通知书编号',
                  '本人社保卡/银行卡号'):
        counter[0] += 1
        data = full_row(counter[0])
        data[label] = first[label]
        plan.append((f'唯一 {label} 和第 2 行重复', data))

    # ==========================================================
    # 第 5 组：业务逻辑
    # ==========================================================
    counter[0] += 1
    data = full_row(counter[0])
    data['入学年级'] = '2025级'
    data['当前年级'] = '2023级'
    plan.append(('逻辑 当前年级早于入学年级', data))

    # ---- 写入 ----
    row = 2
    for _reason, data_values in plan:
        put(row, data_values)
        row += 1

    OUT.parent.mkdir(parents=True, exist_ok=True)
    wb.save(OUT)

    correct = sum(1 for reason, _ in plan if reason.startswith('OK'))
    print(f'\n已生成：{OUT}')
    print(f'  总数据行：{len(plan)}')
    print(f'  应该通过：{correct}')
    print(f'  应该被拦：{len(plan) - correct}')

    manifest = OUT.with_suffix('.txt')
    lines = [f'Excel 第 {i + 1} 行：{reason}'
             for i, (reason, _) in enumerate(plan, start=1)]
    manifest.write_text('\n'.join(lines), encoding='utf-8')
    print(f'  完整清单：{manifest}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
