# 《鱼生有事 · Life of a Fish》

> **知乎黑客松 S3｜湾区共创季 · AI × 陪伴与交互赛道**
>
> 一条「不随叫随到」的 AI 小鱼：她住在自己的 3D 森系庄园里，按自己的时钟过日子、读真实知乎讨论、写生活手记、做决定、改造庭院——你关掉页面后，她的生活依然在继续。

![3D 庄园日景](docs/screenshots/01-manor-day.png)

---

## 核心理念：把「陪伴」还给时间与因果

当大多数 AI 陪伴产品都在追逐「秒回」与「顺从」时，《鱼生有事》反其道而行之：**在这个庄园里，你是访客，她是主人。**

- **世界时钟独立于玩家**：服务端持有唯一世界事实与连续时钟（基于香港时间午夜切日）。关闭浏览器后，小鱼的日程、建造、阅读与约定仍持续推进；回访时先看见庄园的真实变化，再通过可回查的时间线追溯原因。
- **知乎作为她的「窗外世界」**：接入知乎开放平台 HTTP API（热榜、回答摘要、知乎搜索与额度接口）。小鱼在书桌前真实阅读知乎讨论，基于原文摘录形成带出处指纹的个人笔记与行动意图——绝不编造未读过的事实，也绝不把玩家口头观点当成已核实信源。
- **模型提意图，规则做裁定**：大模型负责生成人格化日程倾向、阅读感悟与自由闲聊；服务端确定性规则负责合法性校验、需求演化、A* 混合导航、格位占用防困裁定与幂等结算——AI 可以有自己的小脾气，世界绝不出戏。
- **异步参与而非即时指令**：寄明信片、送礼物、庭院自由摆家具、给池塘喂鱼，全都会融入她的生活流。她忙完手头的事才会读你的信，并按自己的性格决定采纳、搁置还是礼貌婉拒。

---

## 实机画面

| 3D 庄园夜景与暖窗光影 | 知乎真实见闻与原文溯源 |
| :---: | :---: |
| ![庄园夜景](docs/screenshots/02-manor-night.jpg) | ![知乎见闻](docs/screenshots/03-zhihu-insights.jpg) |
| **院中自由网格布置（带渐隐院界与防困校验）** | **有据可查的庄园闲聊** |
| ![庭院布置](docs/screenshots/04-furnishing-grid.jpg) | ![庄园闲聊](docs/screenshots/06-grounded-chat.png) |

---

## 核心功能一览

1. **实时 3D 森系庄园（Three.js + TypeScript + Vite）**
   - 完整木屋剖面（支持自动/显示/隐藏屋顶切换）、壁炉火光、书房、厨房、池塘水体光学与锦鲤喂食互动、秋千、工棚火箭装配台。
   - 跟随真实时间的昼夜光照与大气循环（清晨 / 午后 / 黄昏 / 深夜）、晴/小雨/中雨/暴雨天气系统（雨天自动穿黄雨衣）。
2. **知乎开放平台直连与安全密钥管理（`backend/zhihu.py` & `backend/credential_vault.py`）**
   - 玩家点击「点亮知乎书灯」输入自己的知乎开放平台 Access Secret，服务端调用 `/api/v1/quota` 零业务消耗校验凭证。
   - 密钥仅经由纯 Python 标准库实现的认证加密（SHA-256 CTR + HMAC-SHA256 + `player_id` 关联数据，本地 `0600` 主密钥）保存在服务端，不落入浏览器 `localStorage`、URL、日志或快照；随时可一键断开清除。
   - 支持热榜（`/api/v1/content/hot_list`）、问题回答摘要（`/api/v1/content/question_answers`）与知乎搜索（`/api/v1/content/zhihu_search`），所有网络失败、限流、额度耗尽均提供真实降级提示，保留已有见闻。
3. **生成式自主生活与可回查证据链（`backend/autonomy.py` & `backend/insight.py`）**
   - 饥饿、精力、心情、好奇心等内生需求驱动的完整生活循环：备饭→用餐→洗碗、池塘钓鱼、电脑阅读、火箭分阶段组装与发射、睡前复盘。
   - 每条见闻记录保存 `provider`、`url`、`retrieved_at` 与内容指纹 `fingerprint`，清晰区分已核实材料与玩家口头讨论。
4. **混合导航与自由庭院布置（`backend/outdoor_nav.py` & `backend/courtyard.py`）**
   - 室内保留精准路点与楼梯姿态，室外采用 20 场景单位加权 A*（优先石板路），动态计算家具通行净空；防止任何摆放封死活动入口或将居民困在院角。
   - 小鱼可根据个人兴趣发起跨类别的分步自主庭院改造计划。
5. **多角色人格领养、跨鱼社交与三种玩法偏好（`backend/personalities.py` & `backend/social.py`）**
   - 支持领养多条独立人格小鱼（好奇探索 / 专注匠心 / 慵懒居家 / 热络社交 / 随机独立人格），各自拥有隔离的私人庭院与存档。
   - 湖畔茶亭公共相遇、双方同意制私人庭院拜访、长缺席降频合并结算，以及「观察 / 养成 / 互动」三种视角即时切换。

---

## 技术架构

```text
├── backend/                     # Python 3 零第三方依赖服务端（HTTP + SQLite + AI + 知乎）
│   ├── server.py                # ThreadingHTTPServer：同源托管前端静态资源 + REST API + 后台调度时钟
│   ├── world.py                 # 权威世界状态机、SQLite 事务持久化、多世界隔离与长缺席补算
│   ├── autonomy.py              # 生成式日程规划、需求演化、睡前复盘与自主改造执行
│   ├── decision.py              # OpenAI 兼容 LLM 接入（支持 DeepSeek）与公开百科检索
│   ├── zhihu.py                 # 知乎开放平台 HTTPS 直连客户端（quota / hot_list / answers / search）
│   ├── credential_vault.py      # 每玩家独立加密凭证库（纯标准库认证加密）
│   ├── insight.py               # 真实阅读笔记、出处指纹、防幻觉证据链与意图绑定
│   ├── courtyard.py             # 庭院网格规则、物件目录与自主改造计划
│   ├── outdoor_nav.py           # 室外加权 A* 混合导航与防困连通性裁定
│   ├── personalities.py         # 持久化人格倾向与可解释候选评分
│   ├── social.py                # 公共相遇撮合、私人拜访同意状态机与关系演化
│   ├── pond.py                  # 池塘鱼群生态与喂食状态
│   └── ...
├── fish-manor-three/            # Three.js + TypeScript + Vite 前端（兼支持 Electron 桌面端）
│   ├── src/engine/              # ManorEngine 场景编排、相机模式与主循环
│   ├── src/world/               # 庄园资产、屋顶剖面、壁炉、池塘水体光学、庭院网格遮罩
│   ├── src/character/           # 小鱼骨骼/程序动画、家务动作、雨衣换装与路径跟随
│   ├── src/environment/         # 实时昼夜大气、室内局部光源、雨雪与萤火虫粒子
│   ├── src/ui/                  # 无边框手账 HUD、主菜单、知乎书灯引导屏、3D 布置交互
│   ├── public/                  # GLB 3D 模型、贴图、霞鹜文楷字体、布局与动作数据
│   └── electron/                # 可选桌面客户端壳（自动拉起本地 Python 后端）
├── tests/                       # 78 项纯 Python 自动化测试（零外部依赖）
├── docs/adr/                    # 架构决策记录（ADR 0001–0003）
├── Dockerfile                   # 多阶段容器构建（一键公网部署）
├── render.yaml                  # 云平台部署 Blueprint 示例
└── start.sh                     # 本地一键构建并启动脚本
```

---

## 快速启动

### 环境要求

- **Python 3.10+**（后端零第三方依赖，仅使用标准库）
- **Node.js 20+**（仅用于构建 Three.js 前端）

### 方式一：一键本地启动（推荐）

```bash
# 1. 可选：配置大模型环境变量（不配置也可直接体验完整庄园与规则自主生活）
cp .env.example .env
# 编辑 .env 填入 FISH_MODEL_URL / FISH_MODEL_NAME / FISH_MODEL_API_KEY

# 2. 一键构建前端并启动服务（默认监听 http://127.0.0.1:8774）
./start.sh
```

浏览器打开 `http://127.0.0.1:8774` 即可体验：
- 无需登录即可直接进入默认庄园观察「小深」，或点击「领养我的小鱼」创建专属角色。
- 点击「点亮知乎书灯」，前往 [知乎开放平台个人中心](https://developer.zhihu.com/profile) 生成并粘贴自己的 Access Secret，即可开启真实知乎热榜与搜索探索。

### 方式二：Docker 一键公网部署

```bash
docker build -t life-of-a-fish .
docker run -p 8774:8774 \
  -e FISH_MODEL_URL=https://api.deepseek.com/chat/completions \
  -e FISH_MODEL_NAME=deepseek-chat \
  -e FISH_MODEL_API_KEY=your_model_api_key_here \
  -v $(pwd)/data:/app/data \
  life-of-a-fish
```

容器监听 `0.0.0.0:${PORT:-8774}`，可直接部署至 Render、Fly.io、Zeabur、Railway 或任意云服务器。

### 方式三：前后端开发热重载模式

```bash
# 终端 1：启动后端
python3 -m backend.server --db data/manor.sqlite3 --port 8774 --threejs

# 终端 2：启动 Vite 开发服务器（自动代理 /api 到 8774）
cd fish-manor-three && npm install && npm run dev
```

---

## 自动化测试与构建验证

```bash
# 运行全部 78 项后端与核心规则测试（无需联网、无需密钥）
python3 -m unittest discover -s tests -v

# 验证 Three.js TypeScript 类型检查、生产打包与核心 3D 资产完整性
cd fish-manor-three && npm run build
```

测试覆盖范围包括：知乎凭证加密存储与降级处理、生成式自主规划与复盘、混合导航与家具防困裁定、庭院自由布置与自主改造、池塘喂食生态、多世界隔离与送礼/明信片/跨天目标机制。

---

## 致谢与授权说明

- 界面中文字体使用开源字体 [霞鹜文楷（LXGW WenKai）](https://github.com/lxgw/LxgwWenKai)（SIL Open Font License）。
- 项目由「鱼生有事」参赛团队原创开发，专为知乎黑客松 S3 湾区共创季打造。
