"""Agent generation and generated-app data endpoints."""

import json
import logging
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from core.database import db_manager
from models.app_states import AppStates
from models.generation_jobs import GenerationJobs
from models.project_messages import ProjectMessages
from models.projects import Projects
from services.generation import build_job_payload, dump_json, schedule

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/app-builder", tags=["app-builder"])


class StartGenerationRequest(BaseModel):
    project_id: int
    instruction: str = Field(min_length=1, max_length=4000)
    mode: str = Field(default="create", pattern="^(create|edit)$")


@router.post("/generations")
async def start_generation(data: StartGenerationRequest):
    """Queue an agent generation job and return immediately."""
    async with db_manager.session() as session:
        project = await session.get(Projects, data.project_id)
        if not project:
            raise HTTPException(status_code=404, detail="项目不存在")
        job = GenerationJobs(
            project_id=data.project_id,
            status="running",
            instruction=data.instruction,
            mode=data.mode,
        )
        session.add(job)
        await session.commit()
        job_id = job.id

    schedule(job_id, data.project_id, data.instruction, data.mode)
    return {"job_id": job_id, "status": "running"}


@router.get("/generations/latest/{project_id}")
async def latest_generation(project_id: int):
    """Latest job for a project, so a reopened tab can resume progress."""
    async with db_manager.session() as session:
        job = await session.scalar(
            select(GenerationJobs)
            .where(GenerationJobs.project_id == project_id)
            .order_by(GenerationJobs.id.desc())
            .limit(1)
        )
        if not job:
            return {"job": None}
        return {"job": build_job_payload(job)}


@router.get("/generations/{job_id}")
async def get_generation(job_id: int):
    """Poll live progress of a generation job."""
    async with db_manager.session() as session:
        job = await session.get(GenerationJobs, job_id)
        if not job:
            raise HTTPException(status_code=404, detail="任务不存在")
        return build_job_payload(job)


@router.get("/projects/{project_id}/context")
async def project_context(project_id: int):
    """Conversation history used to rebuild the workspace view."""
    async with db_manager.session() as session:
        project = await session.get(Projects, project_id)
        if not project:
            raise HTTPException(status_code=404, detail="项目不存在")
        messages = (
            await session.scalars(
                select(ProjectMessages).where(ProjectMessages.project_id == project_id).order_by(ProjectMessages.id)
            )
        ).all()
        return {
            "project": {
                "id": project.id,
                "title": project.title,
                "prompt": project.prompt,
                "current_version": project.current_version,
                "updated_ts": project.updated_ts,
            },
            "messages": [
                {
                    "id": m.id,
                    "role": m.role,
                    "content": m.content,
                    "version_no": m.version_no,
                    "created_ts": m.created_ts,
                }
                for m in messages
            ],
        }


# ------------------------------------------------- generated app storage
# Generated apps run inside a sandboxed iframe (opaque origin), so these two
# endpoints are anonymous and answer with permissive CORS headers.

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
}


class SaveStateRequest(BaseModel):
    data: str


async def _get_state(session, project_id: int) -> Optional[AppStates]:
    return await session.scalar(select(AppStates).where(AppStates.project_id == project_id).limit(1))


def _read_store(row: Optional[AppStates]) -> dict[str, str]:
    if not row or not row.data:
        return {}
    try:
        parsed = json.loads(row.data)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


@router.options("/state/{project_id}")
async def state_preflight(project_id: int):
    return JSONResponse(content={}, headers=CORS_HEADERS)


@router.get("/state/{project_id}")
async def load_state(project_id: int, key: str = "main"):
    async with db_manager.session() as session:
        store = _read_store(await _get_state(session, project_id))
    return JSONResponse(content={"data": store.get(key)}, headers=CORS_HEADERS)


@router.post("/state/{project_id}")
async def save_state(project_id: int, payload: SaveStateRequest, key: str = "main"):
    try:
        json.loads(payload.data)
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="data 必须是合法的 JSON 字符串")

    async with db_manager.session() as session:
        project = await session.get(Projects, project_id)
        if not project:
            raise HTTPException(status_code=404, detail="项目不存在")
        row = await _get_state(session, project_id)
        store = _read_store(row)
        store[key] = payload.data
        if row:
            row.data = dump_json(store)
            row.updated_ts = datetime.now(timezone.utc).isoformat()
        else:
            session.add(AppStates(project_id=project_id, data=dump_json(store), updated_ts=datetime.now(timezone.utc).isoformat()))
        await session.commit()

    return JSONResponse(content={"ok": True}, headers=CORS_HEADERS)
