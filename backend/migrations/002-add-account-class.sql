-- 增量迁移：账号 ↔ 班级 的授权关系。**可以重复执行**。
--
-- 背景：小石工账号登录后，只能查看/录入被授权班级的学生。
-- 这条关系需要单独一张表，因为：
--   · 一个老师带多个班（一对多）
--   · 学生表里存的是**班级名快照**，而权限要跟着班级改名走
--     → 所以这里存 dict_node.id，查询时再翻成当前名字

-- ---------------------------------------------------------------------------
-- 账号表：补一个更长的 password_hash
--
-- 原来 VARCHAR(128)，现在格式是
--   pbkdf2_sha256$600000$<44字节盐base64>$<44字节哈希base64>
-- 约 90 字符，128 够用；但将来换算法（比如 argon2）可能更长，
-- 这里放宽到 256，避免到时候又要迁移一次。
-- ---------------------------------------------------------------------------
ALTER TABLE account ALTER COLUMN password_hash TYPE VARCHAR(256);

-- ---------------------------------------------------------------------------
-- 授权表
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS account_class (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id     UUID NOT NULL REFERENCES account(id) ON DELETE CASCADE,
    -- 班级节点 id。**dict_node.id 是 UUID**，不是自增整数（实测确认）
    class_node_id  UUID NOT NULL REFERENCES dict_node(id) ON DELETE CASCADE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- 同一个人同一个班只能有一条，防止重复授权
    UNIQUE (account_id, class_node_id)
);

-- 按账号查权限是最频繁的查询：每次请求都要用它算出"能看哪些班"
CREATE INDEX IF NOT EXISTS idx_account_class_account ON account_class(account_id);
-- 按班级反查"谁能看这个班"（管理员排查问题时用）
CREATE INDEX IF NOT EXISTS idx_account_class_node ON account_class(class_node_id);

COMMENT ON TABLE account_class IS '账号 ↔ 班级 授权：老师只能看被授权班级的学生';
COMMENT ON COLUMN account_class.class_node_id IS 'dict_node.id（班级节点），不是班级名 —— 改名后权限跟着走';
