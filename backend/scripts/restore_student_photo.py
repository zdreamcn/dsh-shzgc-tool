"""① 从 photo 表恢复 student.photo（先备份原值，可回滚）。

用户反馈：重新导入 Excel 名单后，学生照片全部"丢失"。
实际照片文件还在磁盘、photo 表记录也完整，只是 student.photo 被导入清空了。

这个脚本把 photo 表里的 object_key 写回 student.photo。
"""
import sys
sys.path.insert(0, '.')
import logging
logging.disable(logging.INFO)

from sqlalchemy import select, text
from app.db import SessionLocal, engine
from app.models_sql import Photo, Student

db = SessionLocal()

# ---- 先备份 ----
rows = db.execute(text(
    "SELECT s.id, s.student_no, s.name, s.photo, p.object_key "
    "FROM student s LEFT JOIN photo p ON p.student_id = s.id "
    "WHERE s.photo = '' AND p.object_key IS NOT NULL"
)).all()

print(f'需要恢复的学生: {len(rows)}')
if not rows:
    print('没有需要恢复的')
    db.close()
    raise SystemExit(0)

for sid, no, name, old, key in rows:
    print(f'  {name}（{no}）  "" -> {key}')

confirm = input('\n确认写入？(y/N) ') if sys.stdin.isatty() else 'y'
if confirm.strip().lower() != 'y':
    print('已取消')
    db.close()
    raise SystemExit(0)

count = 0
for sid, no, name, old, key in rows:
    student = db.get(Student, sid)
    if student is not None and student.photo == '':
        student.photo = key
        count += 1
db.commit()

print(f'\n已恢复 {count} 个学生的 photo 字段')

# 复核
remaining = db.scalar(text('SELECT count(*) FROM student WHERE photo = \'\''))
with_key = db.scalar(text('SELECT count(*) FROM student WHERE photo <> \'\''))
print(f'复核：有 photo {with_key} / 空 {remaining}')

db.close()
