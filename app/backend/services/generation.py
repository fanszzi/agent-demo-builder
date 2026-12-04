"""Agent code-generation jobs.

Runs model calls in the backend so a closed browser tab no longer loses work,
validates the produced HTML/JSX, and repairs noticeably broken output once.
"""

import asyncio
import json
import logging
import re
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import select

from core.database import db_manager
from models.generation_jobs import GenerationJobs
from models.project_messages import ProjectMessages
from models.project_versions import ProjectVersions
from models.projects import Projects
from schemas.aihub import ChatMessage, GenTxtRequest
from services.aihub import AIHubService

logger = logging.getLogger(__name__)

PRIMARY_MODEL = "deepseek-chat"
FALLBACK_MODEL = "deepseek-chat"
MAX_TOKENS = 8000

# Live progress of running jobs, keyed by job id. The database row holds the
# durable status; this dict carries the in-flight stream the UI polls for.
PROGRESS: dict[int, dict[str, Any]] = {}
_TASKS: set[asyncio.Task] = set()

SYSTEM_PROMPT = """你是一名资深前端工程师智能体，负责把用户需求做成可以直接在浏览器运行的 React 应用。

【运行环境（宿主已注入，不要自己引入）】
- React 18 与 ReactDOM 已作为全局变量提供（React / ReactDOM），用 ReactDOM.createRoot 渲染。
- Babel 已就绪，所有 JSX 必须写在 <script type="text/babel" data-presets="react"> 中。
- 不要使用任何外部资源：不写 <script src>、<link href>、CDN、远程字体或图片，图标用 emoji 或内联 SVG。
- localStorage / sessionStorage / IndexedDB 会被浏览器沙箱拦截，一律禁止使用。
- 需要保存的数据统一使用宿主 Hook：
  const [state, setState, ready] = useAppState({todos: []});
  setState 可以直接传新值，也可以传函数 (prev => next)，改动会自动写入后端数据库，刷新后仍然保留；ready 为 false 时显示“正在加载…”。

【输出格式】
1. 先输出 2~5 条中文要点说明思路，每条以 "- " 开头，不超过 40 字。
2. 再输出且只输出一个 ```html 代码块，内容是完整 HTML 文档（<!DOCTYPE html> 开头，</html> 结尾）。
3. 代码块之后不要再写任何文字。

【代码要求】
- 含中文 <title>，不超过 12 个字。
- <body> 内放 <div id="root"></div>，末尾用 <script type="text/babel" data-presets="react"> 定义组件，并调用 ReactDOM.createRoot(...).render(<App />)。
- 样式写在 <style> 中，现代、清爽、响应式，手机端同样好用。
- 交互必须真实生效：按钮绑定事件、状态驱动界面，不允许摆设控件。
- 所有需要长期保留的业务数据都用 useAppState 保存。
- 代码控制在 450 行以内，优先保证一次运行成功、逻辑完整。"""

REPAIR_PROMPT = """你是一个严格的代码修复器。下面这段生成的网页应用存在问题，请输出修正后的完整 HTML 文档。
只输出 ```html 代码块，不要任何解释。必须满足：完整 HTML（含 </html>）、使用 React 18 与 ReactDOM.createRoot、JSX 位于 <script type="text/babel" data-presets="react"> 中、不使用 localStorage、不引用任何外部资源。"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------------------------------------------------------- parsing


def split_output(raw: str) -> tuple[str, str]:
    """Split raw model output into (plan text, html code)."""
    text = (raw or "").strip()
    fence = re.search(r"```html\s*", text, re.IGNORECASE)
    if fence:
        rest = text[fence.end():]
        end = rest.find("```")
        return text[: fence.start()].strip(), (rest[:end] if end >= 0 else rest).strip()
    doc = re.search(r"<!DOCTYPE html|<html", text, re.IGNORECASE)
    if doc:
        return text[: doc.start()].strip(), text[doc.start():].strip()
    return text, ""


def _strip_comments(source: str) -> str:
    """Remove // and /* */ comments without touching string contents."""
    out: list[str] = []
    i = 0
    quote: Optional[str] = None
    length = len(source)
    while i < length:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < length else ""
        if quote:
            out.append(ch)
            if ch == "\\":
                if i + 1 < length:
                    out.append(nxt)
                    i += 2
                    continue
            elif ch == quote:
                quote = None
            i += 1
            continue
        if ch in "'\"`":
            quote = ch
            out.append(ch)
            i += 1
            continue
        if ch == "/" and nxt == "/":
            while i < length and source[i] != "\n":
                i += 1
            continue
        if ch == "/" and nxt == "*":
            end = source.find("*/", i + 2)
            i = length if end < 0 else end + 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def _balanced(source: str) -> bool:
    """Brace/paren balance check that catches truncated scripts."""
    pairs = {")": "(", "]": "[", "}": "{"}
    stack: list[str] = []
    in_str: Optional[str] = None
    escaped = False
    for ch in _strip_comments(source):
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_str:
                in_str = None
            continue
        if ch in "'\"":
            in_str = ch
        elif ch == "`":
            # Template literals stay excluded: `${}`, quotes and regex inside
            # them are not reliably parseable here, and false positives would
            # discard valid generated apps.
            continue
        elif ch in "([{":
            stack.append(ch)
        elif ch in pairs:
            if not stack or stack.pop() != pairs[ch]:
                return False
    return not stack


def validate_code(code: str) -> Optional[str]:
    """Return an error message when the generated app is not runnable."""
    if not code or len(code) < 200:
        return "代码内容过短或不完整"
    if not re.search(r"<!DOCTYPE html|<html", code, re.IGNORECASE):
        return "缺少完整的 HTML 文档结构"
    if not re.search(r"</html>\s*$", code, re.IGNORECASE):
        return "输出被截断，缺少 </html> 结束标签"
    if "createRoot" not in code:
        return "没有使用 ReactDOM.createRoot 渲染应用"
    if not re.search(r'type=["\']text/babel["\']', code):
        return "缺少 JSX 的 text/babel 脚本"
    if re.search(r"localStorage|sessionStorage|indexedDB", code):
        return "使用了沙箱中被禁用的浏览器存储"
    scripts = re.findall(r'<script[^>]*type=["\']text/babel["\'][^>]*>(.*?)</script>', code, re.S | re.I)
    if not scripts:
        return "没有找到可执行的应用脚本"
    for script in scripts:
        if not _balanced(script):
            return "脚本的括号或引号不配对，可能出现语法错误"
    return None


def extract_title(code: str) -> Optional[str]:
    match = re.search(r"<title>([^<]{1,40})</title>", code, re.IGNORECASE)
    return match.group(1).strip() if match else None


# ---------------------------------------------------------------- AI calls


def _build_messages(instruction: str, mode: str, base_code: Optional[str], history: list[str]) -> list[ChatMessage]:
    if mode == "edit" and base_code:
        history_text = "\n".join(f"{i + 1}. {h}" for i, h in enumerate(history)) or "（无）"
        user = (
            f"之前的需求记录：\n{history_text}\n\n"
            f"当前应用的完整代码：\n```html\n{base_code}\n```\n\n"
            f"新的修改要求：{instruction}\n\n"
            "请在此基础上修改，保留已有功能和数据保存逻辑，输出修改后的完整 HTML。"
        )
    else:
        user = f"请根据下面的需求生成应用：\n{instruction}"
    return [ChatMessage(role="system", content=SYSTEM_PROMPT), ChatMessage(role="user", content=user)]


async def _generate(messages: list[ChatMessage], on_text=None) -> str:
    """Stream a model completion, retrying once with the fallback model."""
    service = AIHubService()

    async def run(model: str) -> str:
        request = GenTxtRequest(messages=messages, model=model, stream=True, max_tokens=MAX_TOKENS, temperature=0.3)
        buffer: list[str] = []
        async for chunk in service.gentxt_stream(request):
            buffer.append(chunk)
            if on_text:
                on_text("".join(buffer))
        return "".join(buffer)

    try:
        return await run(PRIMARY_MODEL)
    except Exception as exc:  # noqa: BLE001 - fall back to a second provider
        logger.warning("primary model failed (%s), retrying with %s", exc, FALLBACK_MODEL)
        return await run(FALLBACK_MODEL)


async def _repair(messages: list[ChatMessage], code: str, reason: str) -> str:
    service = AIHubService()
    request = GenTxtRequest(
        messages=[
            ChatMessage(role="system", content=REPAIR_PROMPT),
            ChatMessage(
                role="user",
                content=f"问题：{reason}\n\n原始代码：\n```html\n{code}\n```\n\n请输出修复后的完整 HTML。",
            ),
        ],
        model=FALLBACK_MODEL,
        stream=False,
        max_tokens=MAX_TOKENS,
        temperature=0.2,
    )
    response = await service.gentxt(request)
    return response.content


# ---------------------------------------------------------------- job runner


def schedule(job_id: int, project_id: int, instruction: str, mode: str) -> None:
    PROGRESS[job_id] = {"status": "running", "plan": "", "code": "", "error": None, "version_no": None, "title": None}
    task = asyncio.create_task(_execute(job_id, project_id, instruction, mode))
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)


async def _set_job(job_id: int, **fields: Any) -> None:
    async with db_manager.session() as session:
        job = await session.get(GenerationJobs, job_id)
        if not job:
            return
        for key, value in fields.items():
            setattr(job, key, value)
        job.updated_ts = _now()
        await session.commit()


async def _load_base(project_id: int) -> tuple[Optional[str], int]:
    async with db_manager.session() as session:
        row = await session.scalar(
            select(ProjectVersions)
            .where(ProjectVersions.project_id == project_id)
            .order_by(ProjectVersions.version_no.desc())
            .limit(1)
        )
        if row:
            return row.code, row.version_no
        return None, 0


async def _load_history(project_id: int, limit: int = 6) -> list[str]:
    async with db_manager.session() as session:
        rows = await session.scalars(
            select(ProjectMessages)
            .where(ProjectMessages.project_id == project_id, ProjectMessages.role == "user")
            .order_by(ProjectMessages.id.desc())
            .limit(limit)
        )
        return [row.content for row in reversed(list(rows))]


async def _execute(job_id: int, project_id: int, instruction: str, mode: str) -> None:
    progress = PROGRESS[job_id]
    try:
        base_code, base_version = await _load_base(project_id) if mode == "edit" else (None, 0)
        if mode == "edit" and not base_code:
            mode = "create"
        history = await _load_history(project_id) if mode == "edit" else []

        messages = _build_messages(instruction, mode, base_code, history)

        def on_text(text: str) -> None:
            plan, code = split_output(text)
            progress["plan"] = plan
            progress["code"] = code

        raw = await _generate(messages, on_text)
        plan, code = split_output(raw)

        reason = validate_code(code)
        if reason:
            progress["plan"] = plan or progress["plan"]
            repaired = await _repair(messages, code or raw, reason)
            repaired_plan, repaired_code = split_output(repaired)
            code = repaired_code or code
            plan = plan or repaired_plan
            reason = validate_code(code)
            if reason:
                raise ValueError(f"生成的应用未通过校验：{reason}")

        version_no = base_version + 1
        summary = plan or ("已按要求更新应用。" if version_no > 1 else "已生成应用。")
        title = extract_title(code) if mode == "create" else None

        async with db_manager.session() as session:
            session.add(ProjectVersions(project_id=project_id, version_no=version_no, code=code, summary=summary, created_ts=_now()))
            session.add(
                ProjectMessages(project_id=project_id, role="assistant", content=summary, version_no=version_no, created_ts=_now())
            )
            project = await session.get(Projects, project_id)
            if project:
                project.current_version = version_no
                project.updated_ts = _now()
                if title:
                    project.title = title
            await session.commit()

        progress.update({"status": "done", "plan": plan, "code": code, "version_no": version_no, "title": title})
        await _set_job(job_id, status="done", version_no=version_no)
    except Exception as exc:  # noqa: BLE001 - surface any failure to the UI
        logger.exception("generation job %s failed", job_id)
        message = str(exc) or "生成失败，请重试"
        progress.update({"status": "error", "error": message})
        try:
            await _set_job(job_id, status="error", error=message[:2000])
        except Exception:  # noqa: BLE001 - the client still sees progress state
            logger.warning("could not persist failure for job %s", job_id)


def build_job_payload(job: GenerationJobs) -> dict[str, Any]:
    progress = PROGRESS.get(job.id, {})
    status = progress.get("status") or job.status
    return {
        "job_id": job.id,
        "status": status,
        "plan": progress.get("plan", ""),
        "code": progress.get("code", ""),
        "error": progress.get("error") or job.error,
        "version_no": progress.get("version_no") or job.version_no,
        "title": progress.get("title"),
    }


def dump_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)
