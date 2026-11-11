"""核对宿舍数据的真实分布。"""
import sys
sys.path.insert(0, '.')
import logging
logging.disable(logging.INFO)

from collections import Counter
from sqlalchemy import select, func
from app.db import SessionLocal
from app.models_sql import Student

db = SessionLocal()

print('=== 按 宿舍楼 + 房间号 分组的真实数量 ===')
rows = db.execute(
    select(Student.dorm_building, Student.dorm_room, func.count())
    .group_by(Student.dorm_building, Student.dorm_room)
    .order_by(Student.dorm_building, Student.dorm_room)
).all()
for building, room, n in rows:
    print(f'  {building:12} {room:10} {n} 人')

print(f'\n共 {len(rows)} 个房间')

print('\n=== 按班级分布 ===')
for name, n in db.execute(
    select(Student.class_name, func.count()).group_by(Student.class_name)
).all():
    print(f'  {name:24} {n} 人')

print('\n=== 性别 vs 宿舍楼（看是否男女混住）===')
for building, gender, n in db.execute(
    select(Student.dorm_building, Student.gender, func.count())
    .group_by(Student.dorm_building, Student.gender)
    .order_by(Student.dorm_building, Student.gender)
).all():
    print(f'  {building:12} {gender:4} {n} 人')

print('\n=== 样例：4号公寓 331室 住的是谁 ===')
for s in db.scalars(select(Student).where(
        Student.dorm_building == '4号公寓', Student.dorm_room == '331室')).all():
    print(f'  {s.name:20} {s.gender} {s.class_name}')

db.close()
