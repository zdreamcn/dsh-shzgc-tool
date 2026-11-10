-- 增量迁移：账号支持「首次登录强制改密码」。**可以重复执行**。
--
-- 背景：几百个老师用批量导入建号，初始密码是系统随机生成的，
-- 由管理员通过 Excel 清单转发（微信群）。
-- 这种密码必须**一次性**：老师第一次登录就要改成自己的。
--
-- 为什么不用「密码有效期」之类的方案：
-- 这里要解决的只是「初始密码在微信群里传过」，改成自己的就安全了。
-- 过期策略对老师是纯负担，反而会让他们写成便签贴在显示器上。

ALTER TABLE account
    ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

-- 批量导入时记一下来源，方便以后清理误导入的账号
ALTER TABLE account
    ADD COLUMN IF NOT EXISTS source VARCHAR(32) NOT NULL DEFAULT '';

COMMENT ON COLUMN account.must_change_password IS '首次登录必须修改密码（批量导入建的号）';
COMMENT ON COLUMN account.source IS '账号来源：manual=界面/脚本创建，import=批量导入';
