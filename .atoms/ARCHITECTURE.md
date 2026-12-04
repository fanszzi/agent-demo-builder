---
last_updated: 2026-11-26T05:00:00Z
---

# Architecture Design

## System Overview
智能体驱动的应用生成器（类 Atoms）：首页输入需求 → 工作区由 AI 智能体流式生成单文件 HTML 应用 → 沙箱 iframe 实时预览；支持对话迭代修改、版本历史与回滚；数据存于 Atoms Cloud（FuncSea）数据库，无需注册（localStorage 匿名 visitor_id）。

## Tech Stack
Vite + React + TS + shadcn/ui + Tailwind；FuncSea 后端（FastAPI + PostgreSQL）；AI：client.ai.gentxt 流式调用 claude-opus-4.6。

## Module Design
| Module | Responsibility | Key Files |
|--------|---------------|-----------|
| 数据/智能体层 | 实体 CRUD、visitor_id、提示词、流式解析 | app/frontend/src/lib/builder.ts |
| 首页 | 输入框、示例、项目列表/删除 | src/pages/Index.tsx |
| 工作区 | 对话、步骤条、预览/代码/版本、回滚 | src/pages/Workspace.tsx |
| 组件 | 输入框、沙箱 iframe | src/components/builder/* |
| 后端表 | projects / project_messages / project_versions（自动生成 router） | app/backend/models, routers |

## Tech Decisions
| Decision | Choice | Rationale |
|----------|--------|-----------|
| 生成产物 | 单文件 HTML，iframe srcDoc 沙箱 | 无构建即可运行、安全隔离 |
| 身份 | 浏览器匿名 visitor_id | 需求不要注册 |
| 回滚 | 复制旧版代码为新版本 | 历史不丢失 |
| 输出长度 | 后端 GenTxtRequest 默认 max_tokens=16000 | 避免完整 HTML 被截断 |

## File Tree Plan
见 Module Design。

## Implementation Guide
新增功能沿用 lib/builder.ts 的数据访问函数；版本号单调递增，project.current_version 指向最新版本。
