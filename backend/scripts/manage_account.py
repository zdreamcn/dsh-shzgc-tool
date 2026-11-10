"""
小石工账号管理（命令行，不交互）。

## 为什么是脚本而不是界面

第一期先把「谁能登录、能看哪些班」跑通。界面留到第二期 ——
用脚本能确保每一步都明确，也不会因为界面做错而混淆「权限本身对不对」。

## 用法

    cd backend
    python scripts/manage_account.py create-admin admin 密码123456 --name 管理员
    python scripts/manage_account.py create-teacher zhang 密码123456 --name 张老师
    python scripts/manage_account.py assign zhang "大数据高25-1班" "计算机高24班"
    python scripts/manage_account.py unassign zhang "计算机高24班"
    python scripts/manage_account.py list
    python scripts/manage_account.py disable zhang
    python scripts/manage_account.py enable zhang
    python scripts/manage_account.py reset-password zhang 新密码123456

## 设计约定

- **不交互**：所有参数走命令行。脚本是给管理员用的，参数明确反而不会错
- **班级按名字指定**，脚本自己翻译成 `dict_node.id` 存进授权表 ——
  管理员不需要去查 UUID
- **重复执行不报错**：create 同名账号会提示已存在；assign 已授权的会跳过
- 密码**不打印、不回显**到日志
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.stdout = __import__('io').TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import logging  # noqa: E402

from sqlalchemy import select  # noqa: E402

logging.disable(logging.INFO)

from app.db import SessionLocal  # noqa: E402
from app.models_sql import Account, AccountClass, DictNode, DictVersion  # noqa: E402
from app.security import hash_password  # noqa: E402

# 小石工账号的密码规则：**只要求 8 位以上、不全是一个字符**。
# 不搞「必须大小写+数字+符号」—— 那是给内网系统添堵，
# 老师记不住就会写在便签上，反而更不安全。
MIN_PASSWORD = 8


def check_password(password: str) -> str | None:
    """返回错误提示；合规返回 None。"""
    if len(password) < MIN_PASSWORD:
        return f'密码至少 {MIN_PASSWORD} 位'
    if len(set(password)) == 1:
        return '密码不能是同一个字符重复'
    return None


def current_version(db) -> DictVersion | None:
    return db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))


def find_class_node(db, name: str) -> DictNode | None:
    """
    按**名字**找班级节点。

    只在当前字典版本里找 —— 老版本里的班级可能已经改名或撤销，
    拿它授权等于给了一个不存在的班。
    """
    version = current_version(db)
    if version is None:
        return None
    return db.scalar(
        select(DictNode).where(
            DictNode.version_id == version.id,
            DictNode.kind == 'class',
            DictNode.name == name.strip(),
        )
    )


def cmd_create(db, args, role: str) -> int:
    existing = db.scalar(select(Account).where(Account.username == args.username))
    if existing is not None:
        print(f'[跳过] 账号「{args.username}」已存在（role={existing.role}）')
        return 0

    problem = check_password(args.password)
    if problem is not None:
        print(f'[错误] {problem}')
        return 1

    account = Account(
        username=args.username.strip(),
        password_hash=hash_password(args.password),
        display_name=args.name or args.username,
        role=role,
    )
    db.add(account)
    db.commit()
    print(f'[完成] 已创建{"管理员" if role == "admin" else "老师"}账号：'
          f'{account.username}（{account.display_name}）')
    if role == 'teacher':
        print('       还没有分配班级，用 assign 命令分配。')
    return 0


def cmd_assign(db, args, remove: bool = False) -> int:
    account = db.scalar(select(Account).where(Account.username == args.username))
    if account is None:
        print(f'[错误] 账号「{args.username}」不存在')
        return 1

    changed = 0
    for raw in args.classes:
        node = find_class_node(db, raw)
        if node is None:
            print(f'[警告] 字典里没有班级「{raw}」，跳过')
            continue

        existing = db.scalar(
            select(AccountClass).where(
                AccountClass.account_id == account.id,
                AccountClass.class_node_id == node.id,
            )
        )
        if remove:
            if existing is not None:
                db.delete(existing)
                changed += 1
                print(f'  撤销  {node.name}')
        elif existing is None:
            db.add(AccountClass(account_id=account.id, class_node_id=node.id))
            changed += 1
            print(f'  授权  {node.name}')
        else:
            print(f'  已是  {node.name}（跳过）')

    db.commit()
    verb = '撤销' if remove else '授权'
    print(f'[完成] {account.username}：本次{verb} {changed} 个班级')

    # 打印当前全部授权，管理员能一眼确认结果
    rows = db.execute(
        select(DictNode.name)
        .join(AccountClass, AccountClass.class_node_id == DictNode.id)
        .where(AccountClass.account_id == account.id)
        .order_by(DictNode.name)
    ).scalars().all()
    print(f'       当前共 {len(rows)} 个班级：' + ('、'.join(rows) if rows else '（无）'))
    return 0


def cmd_list(db, _args) -> int:
    accounts = db.scalars(select(Account).order_by(Account.role, Account.username)).all()
    if not accounts:
        print('（还没有任何账号）')
        return 0

    print(f'{"账号":<16} {"姓名":<12} {"角色":<8} {"状态":<6} 班级')
    print('-' * 72)
    for account in accounts:
        names = db.execute(
            select(DictNode.name)
            .join(AccountClass, AccountClass.class_node_id == DictNode.id)
            .where(AccountClass.account_id == account.id)
            .order_by(DictNode.name)
        ).scalars().all()
        state = '停用' if account.disabled else '正常'
        detail = '全部（管理员）' if account.role == 'admin' else (f'{len(names)} 个' if names else '未分配')
        print(f'{account.username:<16} {account.display_name:<12} {account.role:<8} {state:<6} {detail}')
        if account.role != 'admin' and names:
            print(f'{"":<44}└ ' + '、'.join(names))
    return 0


def cmd_set_disabled(db, args, disabled: bool) -> int:
    account = db.scalar(select(Account).where(Account.username == args.username))
    if account is None:
        print(f'[错误] 账号「{args.username}」不存在')
        return 1
    if account.role == 'admin' and disabled:
        # 防止把最后一个管理员停掉，把自己锁在系统外面
        admins = db.scalars(
            select(Account).where(Account.role == 'admin', Account.disabled.is_(False))
        ).all()
        if len(admins) <= 1:
            print('[错误] 这是最后一个可用的管理员账号，停用后将无法管理账号。')
            return 1
    account.disabled = disabled
    db.commit()
    print(f'[完成] {account.username} 已{"停用" if disabled else "启用"}')
    return 0


def cmd_reset_password(db, args) -> int:
    account = db.scalar(select(Account).where(Account.username == args.username))
    if account is None:
        print(f'[错误] 账号「{args.username}」不存在')
        return 1
    problem = check_password(args.password)
    if problem is not None:
        print(f'[错误] {problem}')
        return 1
    account.password_hash = hash_password(args.password)
    db.commit()
    print(f'[完成] {account.username} 的密码已重置')
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description='小石工账号管理')
    sub = parser.add_subparsers(dest='command', required=True)

    p = sub.add_parser('create-admin', help='创建管理员')
    p.add_argument('username')
    p.add_argument('password')
    p.add_argument('--name', default='')

    p = sub.add_parser('create-teacher', help='创建老师账号')
    p.add_argument('username')
    p.add_argument('password')
    p.add_argument('--name', default='')

    p = sub.add_parser('assign', help='给老师分配班级')
    p.add_argument('username')
    p.add_argument('classes', nargs='+', help='班级名（可从「小石工云端数据」的班级下拉里看到）')

    p = sub.add_parser('unassign', help='撤销某人的班级授权')
    p.add_argument('username')
    p.add_argument('classes', nargs='+')

    sub.add_parser('list', help='列出所有账号和授权')

    p = sub.add_parser('disable', help='停用账号')
    p.add_argument('username')

    p = sub.add_parser('enable', help='启用账号')
    p.add_argument('username')

    p = sub.add_parser('reset-password', help='重置密码')
    p.add_argument('username')
    p.add_argument('password')

    args = parser.parse_args()
    db = SessionLocal()
    try:
        if args.command == 'create-admin':
            return cmd_create(db, args, 'admin')
        if args.command == 'create-teacher':
            return cmd_create(db, args, 'teacher')
        if args.command == 'assign':
            return cmd_assign(db, args)
        if args.command == 'unassign':
            return cmd_assign(db, args, remove=True)
        if args.command == 'list':
            return cmd_list(db, args)
        if args.command == 'disable':
            return cmd_set_disabled(db, args, True)
        if args.command == 'enable':
            return cmd_set_disabled(db, args, False)
        if args.command == 'reset-password':
            return cmd_reset_password(db, args)
        parser.print_help()
        return 1
    finally:
        db.close()


if __name__ == '__main__':
    raise SystemExit(main())
