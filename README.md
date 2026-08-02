# 未明档案

一个面向自由调查的侦探游戏后端。案件的核心真相在开案前锁定，玩家可以用自然语言调查、移动、询问、记录推理并提交结案；运行时模型只能扩展玩家明确执行的行动，不能替玩家破案。

> 本项目公开源代码供学习、研究、个人娱乐与非商业创作使用，但**禁止商业使用**。它属于 source-available 项目，不是 OSI 定义下允许任意商业用途的开源软件。详见 [LICENSE.md](LICENSE.md) 与 [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md)。

## 特性

- 一套 API 支持所有案件包，不为每个案件增加专用路由
- 自由文本行动与跨地点“移动 + 调查”单回合执行
- `view=compact` 与 brief 叙事，减少重复状态和模型消耗
- 案件生成、最多三轮自动修复、结构校验与异步任务状态
- 核心真相、人物池与连续性约束，防止运行中临时改答案
- 证据板、时间线、推理记录、结案评分与运行记录
- Node.js 标准库实现，无运行时 npm 依赖

## 快速开始

```bash
cp .env.example .env
set -a
. ./.env
set +a
npm test
npm start
```

默认监听 `127.0.0.1:3001`。不配置模型时，确定性案件引擎和测试仍可运行；案件自动生成与自由行动扩写需要配置兼容 OpenAI `chat/completions` 的模型服务。

## 核心 API

- `GET /api/detective/health`
- `GET /api/detective/meta`
- `GET /api/detective/cases`
- `POST /api/detective/runs`
- `GET /api/detective/runs/:id/packet?view=compact`
- `POST /api/detective/runs/:id/actions?view=compact`
- `GET /api/detective/runs/:id/evidence`
- `GET /api/detective/runs/:id/timeline`
- `POST /api/detective/runs/:id/theories`
- `POST /api/detective/runs/:id/conclude`
- `GET /api/detective/generation/options`
- `POST /api/detective/generation/jobs`
- `GET /api/detective/generation/jobs`

创建案件生成任务要求请求的 `Origin` 或 `Referer` 与 `Host` 同源。游戏存档使用每局单独生成的 token 保护。

## 数据目录

```text
data/
├── detective-case-packs/
│   ├── approved/
│   ├── drafts/
│   └── rejected/
├── detective-game/
│   ├── runs/
│   └── events/
└── detective-generation/
    └── jobs/
```

真实案件、存档、生成任务和被拒绝草稿默认不进入 Git。公开示例只放在 `examples/`。

可以把 `examples/example-case.json` 复制到 `data/detective-case-packs/approved/`，然后启动一局测试。

## 接入宿主后端

如果已有 Node HTTP 服务，可以直接调用：

```js
const { handleDetectiveRoutes } = require('./detective-routes');

// 在宿主请求处理器中：
if (await handleDetectiveRoutes(req, res, parseBody, corsHeaders)) return;
```

也可以直接运行本仓库的 `server.js` 作为独立后端。

## 许可与署名

本项目使用 PolyForm Noncommercial License 1.0.0。个人学习、研究、实验、非商业修改与再分发被允许；商业用途不被授权。任何副本和衍生版本都必须保留许可证与 `NOTICE` 中的 `Required Notice`。

如果你公开展示衍生版本，请明确说明它基于“未明档案 / Weiming Detective Engine”，并标明你修改过的部分。不得把原始项目或轻微改版冒充为自己的原创作品。
