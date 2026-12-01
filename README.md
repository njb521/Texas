# 德州扑克 · 2~6 人桌

一个可以和朋友联机打的无限注德州扑克（Texas Hold'em）。同一套规则引擎跑在服务端，
浏览器里只负责"显示"和"发意图"—— 别人手牌永远不会下发到你的设备上。

- **人数 2~6 自由可调**：建房时选人数，房里房主也能随时改（单挑到六人桌都行）
- 无限注，盲注 10/20 起，可换 25/50、50/100、100/200
- 完整下注规则：最小加注、短码全下、边池（side pot）、平分与零头
- 断线 60 秒内可以回到原座位，期间不会把牌桌卡死
- 单人练习：机器人自动补满座位，蒙特卡洛算胜率的打法
- 牌桌内文字聊天（顶栏「聊天」，未读有小红点）
- 账号 + 生涯净胜 + 排行榜 + 每手历史（`node:sqlite`，零外部服务）

## 跑起来

需要 Node 22.6 以上（用到原生 TypeScript 剥离与 `node:sqlite`）。

```bash
npm install
npm run build          # 构建前端到 packages/web/dist
npm start              # http://localhost:3000
```

Windows 下也可以直接双击 **`启动.cmd`**：首次会自动装依赖、构建前端，然后开服务并打开浏览器。

开发模式（前端热更新）：

```bash
npm run dev:web        # 5173，/api 自动代理到 3000
npm run dev:server     # 3000
```

和朋友一起玩：让朋友连同一个 WiFi，打开终端里打印的
`http://<你的局域网IP>:3000`，输入同一个 6 位房号即可。
账号只要用户名 + 密码，不需要手机号或邮箱。

## 目录结构

```
packages/
  shared/                前后端共用的协议类型（纯类型，无运行时依赖）
    src/view.ts          View / SeatView / ViewRules / ActionEvent —— 唯一真相源
  rules/                 纯规则引擎（无 IO、无框架依赖，前后端共用）
    src/cards.ts         牌、牌堆、可复现随机
    src/evaluate.ts      牌型判定：5 张定牌型，7 张取最优 5 张，压缩成整数比大小
    src/pot.ts           边池切分与派彩（含平分零头规则）
    src/game.ts          一手牌的状态机：盲注 → 翻前 → 翻牌 → 转牌 → 河牌 → 摊牌
    src/ai.ts            机器人：蒙特卡洛胜率 + 一点性格
    cli/sim.ts           机器人压测（2~6 人桌各一档，查筹码守恒 / 死局）
    test/                node:test 用例
  server/                Colyseus 房间 + 账号接口 + 静态文件
    src/room.ts          房间：座位、准备、托管、重连、结算入库；seatCount 决定本桌几人
    src/views.ts         为每个座位单独构建"可见视图"（安全边界在这里）
    src/rules-options.ts 盲注档位 + 座位数白名单
    src/db.ts            SQLite：用户、生涯、每手记录
    src/api.ts           注册 / 登录 / 战绩 / 排行榜 / 在线列表
    scripts/e2e.ts       单人全链路自测（可带参数：手数、座位数）
    scripts/multi.ts     双人视图隔离自测
    scripts/seats.ts     座位数 2~6 的房间逻辑自测
  web/                   React + Vite
    src/Table.tsx        牌桌（含聊天抽屉）
    src/App.tsx          登录、大厅、连接与重连
    src/game.css         全部样式（深青台面 + 金色）
```

技术栈与参考项目「独食」一致：npm workspaces + 原生 TS + Colyseus 0.16 + React 18 + Vite 6，
没有打包器以外的构建步骤，也没有 ORM 和原生扩展。

## 规则实现里的几个决定

**盲注不足额**：大盲只剩 15 时只能推出 15，但"当前注"仍按完整大盲 20 算 ——
别人要跟的是 20。多出来的 5 会在摊牌时按边池层次退回去。

**短码全下不足一个最小加注**：允许推，但不抬高最小加注额。同时为了让牌桌不至于互相
卡住，任何一次抬高当前注都会重置其他人的"已表态"，也就是说允许对短码全下再加注。
这是家庭局里最通行的处理，和某些比赛规则（不重开加注）有细微差别。

**边池**：不按"逐个全下者递归"，而是按投入额分层 —— 把出现过的投入额排序，每一层累计
"所有人这一层里的钱"，能分这个池的是"没弃牌且投入到这一层"的人。层数最多等于人数。

**平分零头**：例如 3 人平分 100，每人 33 剩 1 —— 多出的 1 给**按钮左手边第一个赢家**。
这条必须写死，否则不同实现算出来的结果对不上。

**花色不比大小**：牌型、点数、踢脚全部相同就是平分。

**托管**：真人 30 秒不操作，能免费看牌就过牌，要掏钱就弃牌。断线的人由同一套逻辑接管，
不会让机器人替他"把这手牌打完"。

**生涯净胜**：每手结束时的筹码变化累加，补码不计。任何一手里有 AI 参与就只记历史、
不计生涯（否则拿机器人刷分）。筹码见底会自动补码，这是娱乐局，不想让谁被抬走。

## 自测

```bash
npm test                       # 规则引擎 32 个用例（牌型/边池/下注/机器人）
npm run sim                    # 2000 手机器人对战（约 90s，2~6 人桌各跑一档）；npm run sim -- 300 是快速版
npm run typecheck              # 四个包的 TypeScript 类型检查
npm run e2e                    # 单人：注册 → 进房 → 打 3 手；可带参数 npm run e2e -- 3 4
npm run multi                  # 双人：验证"看不到对手手牌"
npm run seats                  # 座位数：2~6 建房、改小踢人、越界收敛、单挑盲注位置
```

跑 `e2e` / `multi` / `seats` 时把服务端调快一点：

```bash
TEXAS_AI_MS=30 TEXAS_NEXT_MS=400 PORT=3100 npm start
TEXAS_BASE=http://localhost:3100 npm run e2e
TEXAS_BASE=http://localhost:3100 npm run multi
TEXAS_BASE=http://localhost:3100 npm run seats
```

## 账号与数据

数据库落在 `data/texas.db`，会话密钥首次启动生成在 `data/jwt.key`。
删掉 `data/` 就是全新开始。可用 `TEXAS_DATA_DIR` 换目录，`PORT` 换端口，
`TEXAS_JWT_SECRET` 固定密钥（多实例部署时用）。

房间码是 6 位数字，`joinOrCreate` 按房号过滤 —— 不同房号不会串房。

## 文档

| 文件 | 读者 | 内容 |
| --- | --- | --- |
| `README.md` | 玩家 / 使用者 | 怎么跑、玩什么、规则取舍 |
| `启动.cmd` | Windows 用户 | 双击即开（装依赖 → 构建 → 起服务 → 开浏览器） |
| `AGENTS.md` | 自动化 agent | 约束、禁令、改动配方、验收门 |
| `开发交接文档.md` | 接手的人 | 架构、协议、13 个坑、TODO 与落点 |
