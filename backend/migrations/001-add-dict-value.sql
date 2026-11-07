-- 增量迁移：只补新增的东西，**可以重复执行**。
--
-- 为什么不直接跑 schema.sql：
--   那是初始化脚本，`CREATE TABLE xxx` 没有 IF NOT EXISTS，
--   在已有库上重跑会报「表已存在」。这里只补缺的。
--
-- 用法：
--   docker exec -i shzgc-postgres psql -U brander -d shzgczyjsxy < migrations/001-add-dict-value.sql
--   或在应用启动时自动执行（main.py 的 lifespan 已经调用了 migrate）

-- ---------------------------------------------------------------------------
-- 扁平字典表（民族 / 入学年级 / 当前年级）
--
-- 这几个是「只有值、没有层级」的字典，和 dict_node（学院→专业→班级那种）
-- 不是一回事，所以单独一张表。之前它们存在本机 dict.json 里，
-- 现在统一上云（需求：所有下拉框数据都来自云端）。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dict_value (
    category    VARCHAR(32) NOT NULL,
    value       VARCHAR(64) NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (category, value)
);

CREATE INDEX IF NOT EXISTS idx_value_category ON dict_value(category, sort_order);

COMMENT ON TABLE dict_value IS '扁平字典：民族/入学年级/当前年级（无层级）';
