# ADR 0003: 多角色人格领养、跨鱼社交、庭院网格改造与长缺席演进

日期：2026-12-03。状态：已采纳并实施（覆盖完整版工单 05、08、09、10、11、12）。

## 背景与约束

ADR 0002 将单角色“小深”的日常需求、物件、建造成果与阅读记忆迁入 Python + SQLite 服务端（`world` 表第 1 行）。在此基础上，完整版产品规格（`.scratch/fish-full-product/spec.md`）要求补齐五项核心差异化能力：

1. **多角色人格领养与隔离（工单 05）**：不同测试身份领养不同名字与初始人格的角色，拥有独立私人庭院与存档，越权访问被拒绝；相同信件或生活机会因人格形成可解释的不同候选倾向，且后续经历可持续影响演化。
2. **跨鱼公共相遇与私人拜访（工单 08、09）**：多条鱼各自形成外出意图，服务端只撮合机会，仅在实际重叠到场时产生唯一一份共同经历与关系变化；私人庭院拜访需要双方同意并在到访前复核同意与访问范围，拒绝、撤销与未成行如实记录。
3. **自由格子布局与分步庭院改造（工单 10）**：服务端裁定庭院网格占位与冲突；鱼依据自身兴趣与布局发起跨至少两类物件的分步改造计划，玩家可看到进行中与最终变化及改动缘由。
4. **同存档三种玩法偏好（工单 11）**：观察、养成、互动在同一世界时间线上即时切换，不破坏身份、庭院、目标、关系、历史与正在进行的活动。
5. **长缺席降频与合并（工单 12）**：长时间未回访时普通日常降频推进并合并记录，缺席期间涉及另一条鱼的明确约定仍按时间照实结算，多次重开不重复写入。

同时必须保持对既有单角色存档（v1–v5、`world.id = 1`）与全部现有 API/回归测试的完全兼容。

## 架构决策

### 1. 存储模型与向后兼容

同一 SQLite 数据库内扩展三张逻辑表（保留原 `world` 表不动）：

- `world (id INTEGER PRIMARY KEY, state TEXT NOT NULL)`：保持原样，固定承载默认世界 `world_id = "default"`（归属 `owner_id = "local-player"`，角色小深）。现有直接读 `world WHERE id = 1` 的测试与客户端零改动继续工作。
- `worlds (world_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, created_at REAL NOT NULL, state TEXT NOT NULL)`：承载通过领养接口创建的全部独立角色世界。每个世界拥有完整独立的 `character`、`objects`、`rounds`、`events`、`postcards`、`gifts`、`placements`、`life`、`visit`、`play_style`。
- `social_state (id INTEGER PRIMARY KEY, state TEXT NOT NULL)`：承载跨世界共享的社会事实——公共场所（`lakeside_plaza` 湖畔茶亭广场）的外出意向/到场记录、已成行的共同经历（`encounters`）、双向关系表（`relationships`）以及私人拜访邀约与同意状态（`private_visits`）。所有跨世界状态变更在单个 `BEGIN IMMEDIATE` 事务内原子提交。

### 2. 身份校验与访问范围

- HTTP 请求通过请求头 `X-Player-Id` 声明调用者身份。
- 默认世界 `"default"` 在未传 `X-Player-Id` 时按 `"local-player"` 处理，保持旧客户端与测试兼容。
- 非默认世界的所有读写端点均验证 `owner_id == player_id`；越权请求返回 `403 Forbidden`。
- **私人拜访例外**：仅当 `private_visits` 存在 `status == "active"`、且双方同意有效且未撤销的拜访记录时，来访鱼的 `owner_id` 获得对东道主庭院只读快照（`GET`）的临时访问权，仍禁止向对方庭院写入摆放/寄信/送礼；无关第三方身份始终返回 `403`。

### 3. 人格原型与可解释倾向（`backend/personalities.py`）

- 预设四类差异化初始人格：`explorer`（好奇探索）、`craftsman`（专注匠心）、`homebody`（慵懒居家）、`social`（热络社交）。
- 每类人格定义显式的 `traits`、`interests`、`profile`（`curiosity` / `sociability` / `diligence` / `flexibility`）及对不同行动类别与明信片主题的权重偏置。
- 明信片决策与 Utility AI 选择均输出结构化 `candidates`（含 `attraction`、`pullback`、`tendency`、`personality_factor`、`experience_factor`、`reason`），固定输入下不同人格产生可复核的候选排序差异，同时保留概率采样得到的真实结果；后续记忆与完成经历通过 `experience_factor` 持续调整后续倾向。

### 4. 跨鱼社交裁定（`backend/social.py`）

- **公共场所**：外出意向（`outings`）记录 `world_id`、`place_id`、`window_start`、`window_end`、`status`。服务端在相容地点与重叠时段内标注匹配机会（`matched`），但不生成共同经历。仅当两条鱼同时处于 `arrived` 且时间重叠时，按确定性幂等键写入一份 `encounter`（原则上单次互动最多一次模型调用，无模型时由确定性模板生成），同步更新双方 `relationships` 并向双方 `life_events` 写入关联条目。未匹配的第三条鱼同时段到达同一地点时自动触发 `serendipitous`（偶遇）。取消或中断时另一条鱼按独立行程完成，不生成共同经历。
- **私人拜访**：状态机 `proposed -> accepted | declined`，以及执行前 `revoked`、到期未到场 `missed`、实际到访 `active -> completed`。进入 `active` 前强制复核同意状态与访问范围；`active` 期间东道主快照附带 `active_visit` 供 Unity 渲染来访鱼实体；完成或未成行均在双方世界留下可回查的真实记录。

### 5. 庭院自由网格与自主分步改造（`backend/courtyard.py`）

- 定义 `8 x 6` 逻辑庭院网格，并为既有 6 个命名锚点映射规范格位，兼容旧存档与旧摆放接口。
- 物件目录划分至少四类（`plant`、`lighting`、`seating`、`decor`），每类包含 `asset_key`、`z_order` 与允许区域；快照输出统一 `land.layout`（网格坐标、锚点、遮挡层级、独立物件与来源事件 ID），保证重启或替换符合规范的美术素材后布局一致。
- 鱼依据自身兴趣、近期记忆与当前布局生成跨至少两类物件的 `renovation_plan`（包含 `add` / `move` / `store` 步骤与出发点原因），通过 `renovate_courtyard` 活动分步执行；服务端裁定格位占用冲突，受阻步骤如实记录且不覆盖已有物件。

### 6. 三种玩法偏好与长缺席演进

- **玩法偏好**：`play_style`（`observe` / `nurture` / `interact`）存于世界状态并通过 `POST /api/playstyle` 幂等切换；快照附带只读 `play_style_view`，突出对应视角的信息摘要，绝不重置世界时间线或打断当前活动。
- **长缺席**：当距上次推进的离线跨度超过 `LONG_ABSENCE_THRESHOLD`（默认 6 小时）时，服务端先按时间顺序照实结算缺席窗口内的跨鱼重要约定（公共相遇与私人拜访），再对区间内的普通日常执行低频补算并将重复日常合并为带确定性编号的 `merged_routine` 事实记录（保留实际执行的活动清单、需求与目标推进），多次重开严格幂等。

## 验证与回退

- 改动前后端基线已完整备份至 `.scratch/item2-p3-p7-20261203/before/backend/`。
- 每个切片配独立 `unittest` 验收套件（幂等、越权拒绝、重启读回、竞态/冲突与旧档兼容），并全量复跑既有服务端回归测试。
- 回退只需恢复备份文件；新增 `worlds` 与 `social_state` 表不影响旧代码读取 `world.id = 1`。
