-- ============================================================================
-- 迁移：恢复 10 个唯一字段的索引
--
-- 之前一度把唯一约束缩减到 3 个（学号/身份证号/电话），是理解错需求导致的。
-- 需求清单里标了「数据库唯一」的其实是 **10 个**：
--
--   学号、身份证号、本人联系电话、微信号、QQ号、抖音号、
--   小红书账号、考生号、通知书编号、本人社保卡/银行卡号
--
-- 本脚本把这 7 个补回来（另外 3 个本来就在）。
--
-- ⚠️ 跑之前先确认没有重复数据，否则建索引会失败。检查：
--
--   SELECT wechat, COUNT(*) FROM student WHERE wechat <> ''
--     GROUP BY wechat HAVING COUNT(*) > 1;
--   （其余 6 个字段同理）
--
-- 用法：
--   docker exec -i <pg容器> psql -U brander -d shzgczyjsxy < restore-unique.sql
-- ============================================================================

-- CREATE UNIQUE INDEX IF NOT EXISTS：重复执行也安全
CREATE UNIQUE INDEX IF NOT EXISTS uniq_student_wechat ON student(wechat)      WHERE wechat      <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_student_qq     ON student(qq)          WHERE qq          <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_student_douyin ON student(douyin)      WHERE douyin      <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_student_xhs    ON student(xiaohongshu) WHERE xiaohongshu <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_student_exam   ON student(exam_no)     WHERE exam_no     <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_student_notice ON student(notice_no)   WHERE notice_no   <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_student_bank   ON student(bank_card)   WHERE bank_card   <> '';

-- 确认现在有 10 个
SELECT indexname FROM pg_indexes
WHERE tablename = 'student' AND indexname LIKE 'uniq_student%'
ORDER BY indexname;
