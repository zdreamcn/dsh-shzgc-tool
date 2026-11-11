-- 宿舍容量：每个房间单独设，未设的房间按默认 6 人算。
--
-- 需求：宿舍人数超过上限时在界面上标红。
-- 用户选择「每个宿舍单独设」—— 因为 911 个房间里大部分是标准的，
-- 只有少数特殊（比如教师发展中心可能是 2 人间）。
-- 所以**不给 911 间房都写一行**，只存被显式改过的那些，其余走默认值。
--
-- 支持重复执行。

CREATE TABLE IF NOT EXISTS dorm_capacity (
    id           BIGSERIAL PRIMARY KEY,
    -- 宿舍楼 / 房间号存的是**名称快照**，和 student.dorm_building 一致。
    -- 不挂 dict_node 外键：手输/历史数据里的房间名未必在字典里，
    -- 挂外键会让"给一个字典里没有的房间设容量"直接失败。
    building     VARCHAR(64) NOT NULL,
    room         VARCHAR(64) NOT NULL,
    capacity     INTEGER NOT NULL,
    updated_by   VARCHAR(64) NOT NULL DEFAULT '',
    updated_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    CONSTRAINT dorm_capacity_unique UNIQUE (building, room)
);

COMMENT ON TABLE dorm_capacity IS '宿舍容量覆盖值；未出现的房间按默认 6 人';
COMMENT ON COLUMN dorm_capacity.building IS '宿舍楼名称（和 student.dorm_building 同一套写法）';
COMMENT ON COLUMN dorm_capacity.room IS '房间号（和 student.dorm_room 同一套写法）';
COMMENT ON COLUMN dorm_capacity.capacity IS '这个房间最多住几人';
COMMENT ON COLUMN dorm_capacity.updated_by IS '最后修改人的用户名（审计用）';

CREATE INDEX IF NOT EXISTS idx_dorm_capacity_lookup
    ON dorm_capacity (building, room);
