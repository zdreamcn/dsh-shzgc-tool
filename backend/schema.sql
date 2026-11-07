-- ============================================================================
-- 小石工 · 学生资料数据库
-- PostgreSQL 18
--
-- ## 设计要点
--
-- ① **字典带版本**：教务每次采集得到一整份快照，只 INSERT 不 DELETE。
--    旧的留作历史，`is_current` 指向当前使用的版本。
--    好处：采集失败不会破坏现有数据；能回滚；能查历史班级名。
--
-- ② **层级共用一张表** `dict_node`，用 `kind` 区分种类。
--    校区/学院/专业/班级、宿舍楼/宿舍号、专业代码四层，全在这里。
--    父级用 `parent_id` 自关联表达。
--
-- ③ **学生表同时存字典 ID 和名字快照**。
--    ID 用于筛选统计（准），名字快照用于显示导出（快，且字典变了也不影响历史）。
--
-- ④ **10 个业务字段唯一，但空值不算重复** —— 用部分唯一索引实现。
--
-- ⑤ 民族、入学年级**不建表**（需求：留在客户端本地）。
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. 字典版本
-- ---------------------------------------------------------------------------
CREATE TABLE dict_version (
    id          BIGSERIAL PRIMARY KEY,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- 来源：jw=教务采集 / excel=宿舍表导入 / catalog=专业目录（我发版时更新）
    source      VARCHAR(16) NOT NULL,
    -- 给人看的说明，比如「2026-2027 第1学期采集」
    note        VARCHAR(256) NOT NULL DEFAULT '',
    -- 当前生效的版本（全表只有一个 true）
    is_current  BOOLEAN NOT NULL DEFAULT false
);

-- 只允许一个 current：靠部分唯一索引保证，不用应用层判断
CREATE UNIQUE INDEX uniq_dict_current ON dict_version(is_current) WHERE is_current;

COMMENT ON TABLE dict_version IS '字典版本：每次采集/导入生成一个新版本';


-- ---------------------------------------------------------------------------
-- 2. 字典节点（所有层级共用）
-- ---------------------------------------------------------------------------
CREATE TABLE dict_node (
    id          UUID PRIMARY KEY,
    version_id  BIGINT NOT NULL REFERENCES dict_version(id) ON DELETE CASCADE,

    -- 节点种类。层级关系如下（parent_id 指向父节点）：
    --   campus        校区        parent = NULL
    --   college       学院        parent = NULL（不绑校区，只有一个校区）
    --   major         专业        parent = 学院
    --   class         班级        parent = 专业
    --   dormBuilding  宿舍楼      parent = NULL
    --   dormRoom      宿舍号      parent = 宿舍楼
    --   majorSection  专业代码区块 parent = NULL
    --   majorCategory 专业代码大类 parent = 区块
    --   majorClass    专业代码类   parent = 大类
    --   majorCode     专业代码     parent = 类
    kind        VARCHAR(32) NOT NULL,
    name        VARCHAR(128) NOT NULL,
    parent_id   UUID REFERENCES dict_node(id) ON DELETE CASCADE,

    -- 教务原始 id，用于幂等导入（同一版本内去重）
    external_id VARCHAR(128) NOT NULL DEFAULT '',
    -- 显示顺序（教务给的顺序 / 房间号排序）
    sort_order  INTEGER NOT NULL DEFAULT 0,

    -- 仅 dormRoom 使用：床位数。其它 kind 为 NULL。
    capacity    SMALLINT,
    /*
      仅 dormBuilding 使用：该楼住男生还是女生（'男' / '女' / '' 不限）。
      宿舍号（dormRoom）**不单独存**，一律继承所属宿舍楼的设置 ——
      中国高校宿舍通常整栋楼分男女，逐间设置反而容易漏。
      校验时用「房间 → 楼」追溯，见业务层 ensure_dorm_gender_matches()。
    */
    gender_limit VARCHAR(8)
);

CREATE INDEX idx_node_version_kind ON dict_node(version_id, kind);
CREATE INDEX idx_node_parent ON dict_node(parent_id);

-- 同一版本、同一父级下不允许重名（防止重复导入）
CREATE UNIQUE INDEX uniq_node_name ON dict_node(version_id, kind, parent_id, name);

COMMENT ON TABLE dict_node IS '字典节点：校区/学院/专业/班级/宿舍/专业代码，层级自关联';
COMMENT ON COLUMN dict_node.capacity IS '仅宿舍号使用：床位数；其它节点为 NULL';
COMMENT ON COLUMN dict_node.gender_limit IS '仅宿舍楼使用：男/女/空；房间继承所属宿舍楼';


-- ---------------------------------------------------------------------------
-- 3. 学生
-- ---------------------------------------------------------------------------
CREATE TABLE student (
    id          UUID PRIMARY KEY,

    -- ===== 字典关联（指向某个版本里的节点）=====
    -- ON DELETE SET NULL：字典版本被清理时，学生记录的 ID 置空，
    -- 但下面的「名字快照」还在，显示和导出不受影响。
    campus_id         UUID REFERENCES dict_node(id) ON DELETE SET NULL,
    college_id        UUID REFERENCES dict_node(id) ON DELETE SET NULL,
    major_id          UUID REFERENCES dict_node(id) ON DELETE SET NULL,
    class_id          UUID REFERENCES dict_node(id) ON DELETE SET NULL,
    dorm_building_id  UUID REFERENCES dict_node(id) ON DELETE SET NULL,
    dorm_room_id      UUID REFERENCES dict_node(id) ON DELETE SET NULL,
    major_code_id     UUID REFERENCES dict_node(id) ON DELETE SET NULL,

    -- ===== 名字快照（录入时的值，字典变了也不改）=====
    campus          VARCHAR(64)  NOT NULL DEFAULT '',
    college         VARCHAR(128) NOT NULL DEFAULT '',
    major           VARCHAR(128) NOT NULL DEFAULT '',
    class_name      VARCHAR(128) NOT NULL DEFAULT '',
    dorm_building   VARCHAR(64)  NOT NULL DEFAULT '',
    dorm_room       VARCHAR(64)  NOT NULL DEFAULT '',
    major_code      VARCHAR(64)  NOT NULL DEFAULT '',

    -- ===== 基础信息 =====
    student_no      VARCHAR(32)  NOT NULL DEFAULT '',
    name            VARCHAR(64)  NOT NULL DEFAULT '',
    former_name     VARCHAR(64)  NOT NULL DEFAULT '',
    id_card         VARCHAR(32)  NOT NULL DEFAULT '',
    gender          VARCHAR(8)   NOT NULL DEFAULT '',
    nation          VARCHAR(32)  NOT NULL DEFAULT '',
    birthday        VARCHAR(16)  NOT NULL DEFAULT '',
    political       VARCHAR(32)  NOT NULL DEFAULT '',
    phone           VARCHAR(32)  NOT NULL DEFAULT '',
    photo           VARCHAR(256) NOT NULL DEFAULT '',
    counselor       VARCHAR(64)  NOT NULL DEFAULT '',
    head_teacher    VARCHAR(64)  NOT NULL DEFAULT '',
    class_duty      VARCHAR(32)  NOT NULL DEFAULT '',
    school_length   VARCHAR(32)  NOT NULL DEFAULT '',
    edu_level       VARCHAR(32)  NOT NULL DEFAULT '',
    enroll_status   VARCHAR(32)  NOT NULL DEFAULT '',
    league_at       VARCHAR(16)  NOT NULL DEFAULT '',
    party_at        VARCHAR(16)  NOT NULL DEFAULT '',

    -- ===== 招生信息 =====
    exam_province   VARCHAR(128) NOT NULL DEFAULT '',
    source_kind     VARCHAR(64)  NOT NULL DEFAULT '',
    admit_kind      VARCHAR(64)  NOT NULL DEFAULT '',
    middle_school   VARCHAR(128) NOT NULL DEFAULT '',
    enroll_score    NUMERIC(12,2),
    exam_no         VARCHAR(64)  NOT NULL DEFAULT '',
    notice_no       VARCHAR(64)  NOT NULL DEFAULT '',
    enroll_month    VARCHAR(16)  NOT NULL DEFAULT '',
    enroll_year     VARCHAR(16)  NOT NULL DEFAULT '',
    current_grade   VARCHAR(16)  NOT NULL DEFAULT '',

    -- ===== 户籍与地址 =====
    id_card_address VARCHAR(256) NOT NULL DEFAULT '',
    hukou_address   VARCHAR(256) NOT NULL DEFAULT '',
    home_address    VARCHAR(256) NOT NULL DEFAULT '',
    birthplace      VARCHAR(128) NOT NULL DEFAULT '',
    hukou_kind      VARCHAR(32)  NOT NULL DEFAULT '',
    police_station  VARCHAR(128) NOT NULL DEFAULT '',
    xinjiang_hukou  VARCHAR(8)   NOT NULL DEFAULT '',
    south_xinjiang  VARCHAR(8)   NOT NULL DEFAULT '',
    bingtuan_hukou  VARCHAR(8)   NOT NULL DEFAULT '',

    -- ===== 家校联系 =====
    family_kind     VARCHAR(32)  NOT NULL DEFAULT '',
    father_name     VARCHAR(64)  NOT NULL DEFAULT '',
    father_phone    VARCHAR(32)  NOT NULL DEFAULT '',
    father_work     VARCHAR(128) NOT NULL DEFAULT '',
    mother_name     VARCHAR(64)  NOT NULL DEFAULT '',
    mother_phone    VARCHAR(32)  NOT NULL DEFAULT '',
    mother_work     VARCHAR(128) NOT NULL DEFAULT '',
    guardian_name   VARCHAR(64)  NOT NULL DEFAULT '',
    guardian_phone  VARCHAR(32)  NOT NULL DEFAULT '',
    village_name    VARCHAR(64)  NOT NULL DEFAULT '',
    village_phone   VARCHAR(32)  NOT NULL DEFAULT '',

    -- ===== 社媒信息（都要求唯一：空值不算重复）=====
    wechat          VARCHAR(64)  NOT NULL DEFAULT '',
    qq              VARCHAR(32)  NOT NULL DEFAULT '',
    douyin          VARCHAR(64)  NOT NULL DEFAULT '',
    xiaohongshu     VARCHAR(64)  NOT NULL DEFAULT '',

    -- ===== 资助与缴费 =====
    bank_card       VARCHAR(32)  NOT NULL DEFAULT '',
    bank_no         VARCHAR(32)  NOT NULL DEFAULT '',
    bank_name       VARCHAR(128) NOT NULL DEFAULT '',
    tuition_fee     VARCHAR(32)  NOT NULL DEFAULT '',
    dorm_fee        VARCHAR(32)  NOT NULL DEFAULT '',
    book_fee        VARCHAR(32)  NOT NULL DEFAULT '',
    disabled        VARCHAR(8)   NOT NULL DEFAULT '',
    dibao           VARCHAR(8)   NOT NULL DEFAULT '',
    poverty_monitor VARCHAR(8)   NOT NULL DEFAULT '',
    veteran         VARCHAR(8)   NOT NULL DEFAULT '',
    difficulty_level VARCHAR(32) NOT NULL DEFAULT '',
    grant_level     VARCHAR(32)  NOT NULL DEFAULT '',

    -- ===== 备注 =====
    note            TEXT NOT NULL DEFAULT '',

    -- ===== 审计字段 =====
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- 谁最后改的（可选，方便追责）
    updated_by  UUID
);

CREATE INDEX idx_student_class ON student(class_id);
CREATE INDEX idx_student_college ON student(college_id);
CREATE INDEX idx_student_name ON student(name);
CREATE INDEX idx_student_updated ON student(updated_at DESC);
-- 列表默认按学号排序
CREATE INDEX idx_student_no_sort ON student(student_no);

/*
  唯一约束：需求清单里标了「数据库唯一」的 10 个字段。

  **部分唯一索引**（WHERE x <> ''）是关键：
  多个学生都没填时，空串不算重复；填了就必须唯一。
  这是 MySQL 做不到、PostgreSQL 原生支持的能力。
*/
CREATE UNIQUE INDEX uniq_student_no     ON student(student_no)     WHERE student_no     <> '';
CREATE UNIQUE INDEX uniq_student_idcard ON student(id_card)        WHERE id_card        <> '';
CREATE UNIQUE INDEX uniq_student_phone  ON student(phone)          WHERE phone          <> '';
CREATE UNIQUE INDEX uniq_student_wechat ON student(wechat)         WHERE wechat         <> '';
CREATE UNIQUE INDEX uniq_student_qq     ON student(qq)             WHERE qq             <> '';
CREATE UNIQUE INDEX uniq_student_douyin ON student(douyin)         WHERE douyin         <> '';
CREATE UNIQUE INDEX uniq_student_xhs    ON student(xiaohongshu)    WHERE xiaohongshu    <> '';
CREATE UNIQUE INDEX uniq_student_exam   ON student(exam_no)        WHERE exam_no        <> '';
CREATE UNIQUE INDEX uniq_student_notice ON student(notice_no)      WHERE notice_no      <> '';
CREATE UNIQUE INDEX uniq_student_bank   ON student(bank_card)      WHERE bank_card      <> '';

COMMENT ON TABLE student IS '学生资料主表：73 个字段 + 字典外键 + 名字快照';


-- ---------------------------------------------------------------------------
-- 4. 老师账号
-- ---------------------------------------------------------------------------
CREATE TABLE account (
    id            UUID PRIMARY KEY,
    username      VARCHAR(64) NOT NULL,
    -- bcrypt 哈希。原文绝不入库。
    password_hash VARCHAR(128) NOT NULL,
    display_name  VARCHAR(64) NOT NULL DEFAULT '',
    -- admin=管理员（能管账号、能采集） / teacher=普通老师（只能看改学生）
    role          VARCHAR(16) NOT NULL DEFAULT 'teacher',
    disabled      BOOLEAN NOT NULL DEFAULT false,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX uniq_account_username ON account(username);

COMMENT ON TABLE account IS '老师账号：每个老师一个，密码用 bcrypt';


-- ---------------------------------------------------------------------------
-- 5. 照片
-- ---------------------------------------------------------------------------
CREATE TABLE photo (
    id          UUID PRIMARY KEY,
    student_id  UUID NOT NULL REFERENCES student(id) ON DELETE CASCADE,
    -- 磁盘上的相对路径，比如 photos/2025001.jpg
    object_key  VARCHAR(256) NOT NULL,
    mime_type   VARCHAR(64) NOT NULL DEFAULT 'image/jpeg',
    size_bytes  BIGINT NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_photo_student ON photo(student_id);
CREATE UNIQUE INDEX uniq_photo_key ON photo(object_key);

COMMENT ON TABLE photo IS '照片元数据；文件本身存服务器磁盘，由 Nginx 直接发';


-- ---------------------------------------------------------------------------
-- 6. 操作日志
--
-- 记录「谁、什么时候、对什么、做了什么、改前改后是什么」。
--
-- 用途（都是真实会遇到的场景）：
--   • 学生电话被改成错的 → 查日志看谁改的、原来是什么
--   • 学生被误删 → 查日志，detail 里存了删除前的完整记录，能还原
--   • 排查异常登录 → 看 login 记录和 IP
--   • 教务采集 → 记录采了多少、谁触发的
--
-- 写入策略：只记录**写操作**（增删改、登录、采集），不记查询 ——
-- 400 个老师天天翻列表，全记会把库撑爆。
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
    id          BIGSERIAL PRIMARY KEY,
    account_id  UUID REFERENCES account(id) ON DELETE SET NULL,
    -- 冗余存一份用户名：账号被删后日志仍可读
    username    VARCHAR(64) NOT NULL DEFAULT '',
    /*
      动作类型：
        login        登录
        logout       退出
        student.create  新增学生
        student.update  修改学生（detail 存字段级 diff）
        student.delete  删除学生（detail 存完整记录，可还原）
        student.import  批量导入
        dict.collect    从教务采集
        dict.import     导入宿舍/目录
        account.create / account.update / account.delete
    */
    action      VARCHAR(32) NOT NULL,
    -- 操作对象的主键（学生 id / 版本 id），没有则为 NULL
    target_id   UUID,
    -- 操作对象的可读标识（学号+姓名 / 版本说明），方便直接看日志
    target_label VARCHAR(256) NOT NULL DEFAULT '',
    /*
      变更明细。按动作不同存不同结构：

      student.update:
        {"phone": {"old": "138...", "new": "139..."},
         "class_name": {"old": "A班", "new": "B班"}}

      student.delete:
        {"snapshot": {完整的学生记录}}

      student.create:
        {"snapshot": {新建的记录}}

      login:
        {"ip": "1.2.3.4", "user_agent": "..."}
    */
    detail      JSONB,
    -- 客户端 IP，排查异常用
    ip          VARCHAR(64) NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 按时间倒序翻日志（最常用）
CREATE INDEX idx_audit_time ON audit_log(created_at DESC);
-- 查某个老师干了什么
CREATE INDEX idx_audit_account_time ON audit_log(account_id, created_at DESC);
-- 查某个学生被谁改过
CREATE INDEX idx_audit_target ON audit_log(target_id, created_at DESC);
-- 按动作类型筛选
CREATE INDEX idx_audit_action ON audit_log(action, created_at DESC);

COMMENT ON TABLE audit_log IS '操作日志：记录写操作（增删改/登录/采集），不记查询';
COMMENT ON COLUMN audit_log.detail IS '变更明细：update 存字段 diff，delete 存完整快照（可还原）';


-- ---------------------------------------------------------------------------
-- 触发：自动更新 student.updated_at
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_student_touch
    BEFORE UPDATE ON student
    FOR EACH ROW
    EXECUTE FUNCTION touch_updated_at();


-- ---------------------------------------------------------------------------
-- 7. 扁平字典（民族 / 入学年级 / 当前年级）
--
-- 这几项原本留在客户端 dict.json（需求：不上传），后来改成上云 ——
-- 多个老师共享同一份数据，本机各存一份会出现「我这里有、你那里没有」。
--
-- 和 dict_node 分开的原因：
--   • 它们**没有层级**，只是一个值列表
--   • 不参与教务采集的整批替换（dict_node 会被换掉，这些不会）
-- ---------------------------------------------------------------------------
CREATE TABLE dict_value (
    category    VARCHAR(32) NOT NULL,   -- nation / enrollYear / currentGrade
    value       VARCHAR(64) NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (category, value)
);

CREATE INDEX idx_value_category ON dict_value(category, sort_order);

COMMENT ON TABLE dict_value IS '扁平字典：民族/入学年级/当前年级（无层级）';
