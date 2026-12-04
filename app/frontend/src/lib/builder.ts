import { client } from '@/lib/api';

export interface Project {
  id: number;
  visitor_id: string;
  title: string;
  prompt: string;
  current_version?: number | null;
  updated_ts?: string | null;
  created_at?: string | null;
}

export type MessageRole = 'user' | 'assistant' | 'system';

export interface ProjectMessage {
  id: number;
  project_id: number;
  role: MessageRole;
  content: string;
  version_no?: number | null;
  created_ts?: string | null;
}

export interface ProjectVersion {
  id: number;
  project_id: number;
  version_no: number;
  code: string;
  summary?: string | null;
  created_ts?: string | null;
}

export type JobStatus = 'running' | 'done' | 'error';

export interface GenerationJob {
  job_id: number;
  status: JobStatus | string;
  plan: string;
  code: string;
  error?: string | null;
  version_no?: number | null;
  title?: string | null;
}

interface QueryParams {
  query?: Record<string, unknown>;
  sort?: string;
  limit?: number;
  skip?: number;
}

interface EntityApi<T> {
  query(params: QueryParams): Promise<{ data: { items: T[] } }>;
  get(params: { id: string | number }): Promise<{ data: T }>;
  create(params: { data: Partial<T> }): Promise<{ data: T }>;
  update(params: { id: string | number; data: Partial<T> }): Promise<{ data: T }>;
  delete(params: { id: string | number }): Promise<unknown>;
}

const entities = client.entities as unknown as {
  projects: EntityApi<Project>;
  project_messages: EntityApi<ProjectMessage>;
  project_versions: EntityApi<ProjectVersion>;
};

const VISITOR_KEY = 'agent-builder-visitor-id';
const JOB_KEY = 'agent-builder-job-';

export const nowIso = () => new Date().toISOString();

/** Anonymous per-browser identity used instead of registration. */
export function getVisitorId(): string {
  let id = localStorage.getItem(VISITOR_KEY);
  if (!id) {
    id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(VISITOR_KEY, id);
  }
  return id;
}

export function getErrorDetail(error: unknown): string {
  const e = error as {
    data?: { detail?: string };
    response?: { data?: { detail?: string } };
    message?: string;
  };
  return e?.data?.detail || e?.response?.data?.detail || e?.message || '请求失败，请稍后重试';
}

// ---------- Projects ----------

export async function listProjects(): Promise<Project[]> {
  const res = await entities.projects.query({
    query: { visitor_id: getVisitorId() },
    sort: '-id',
    limit: 60,
  });
  return res.data.items ?? [];
}

export async function getProject(id: number): Promise<Project> {
  const res = await entities.projects.get({ id });
  return res.data;
}

export async function createProject(prompt: string): Promise<Project> {
  const title = prompt.replace(/\s+/g, ' ').trim().slice(0, 18) || '未命名应用';
  const res = await entities.projects.create({
    data: { visitor_id: getVisitorId(), title, prompt, updated_ts: nowIso() },
  });
  return res.data;
}

export async function updateProject(id: number, data: Partial<Project>): Promise<Project> {
  const res = await entities.projects.update({ id, data: { ...data, updated_ts: nowIso() } });
  return res.data;
}

export async function deleteProject(id: number): Promise<void> {
  const [messages, versions] = await Promise.all([listMessages(id), listVersions(id)]);
  await Promise.all([
    ...messages.map((m) => entities.project_messages.delete({ id: m.id })),
    ...versions.map((v) => entities.project_versions.delete({ id: v.id })),
  ]);
  await entities.projects.delete({ id });
}

// ---------- Messages ----------

export async function listMessages(projectId: number): Promise<ProjectMessage[]> {
  const res = await entities.project_messages.query({
    query: { project_id: projectId },
    sort: 'id',
    limit: 200,
  });
  return res.data.items ?? [];
}

export async function addMessage(
  projectId: number,
  role: MessageRole,
  content: string,
  versionNo?: number,
): Promise<ProjectMessage> {
  const res = await entities.project_messages.create({
    data: { project_id: projectId, role, content, version_no: versionNo ?? null, created_ts: nowIso() },
  });
  return res.data;
}

// ---------- Versions ----------

export async function listVersions(projectId: number): Promise<ProjectVersion[]> {
  const res = await entities.project_versions.query({
    query: { project_id: projectId },
    sort: 'version_no',
    limit: 200,
  });
  return res.data.items ?? [];
}

export async function getVersion(projectId: number, versionNo: number): Promise<ProjectVersion | null> {
  const res = await entities.project_versions.query({
    query: { project_id: projectId, version_no: versionNo },
    limit: 1,
  });
  return res.data.items?.[0] ?? null;
}

export async function addVersion(
  projectId: number,
  versionNo: number,
  code: string,
  summary: string,
): Promise<ProjectVersion> {
  const res = await entities.project_versions.create({
    data: { project_id: projectId, version_no: versionNo, code, summary, created_ts: nowIso() },
  });
  return res.data;
}

// ---------- Backend generation jobs ----------

/** Starts a generation job; the backend keeps running even if the tab closes. */
export async function startGeneration(
  projectId: number,
  instruction: string,
  mode: 'create' | 'edit',
): Promise<number> {
  const res = await client.apiCall.invoke({
    url: '/api/v1/app-builder/generations',
    method: 'POST',
    data: { project_id: projectId, instruction, mode },
    options: { timeout: 30_000 },
  });
  const jobId = (res.data as { job_id: number }).job_id;
  sessionStorage.setItem(`${JOB_KEY}${projectId}`, String(jobId));
  return jobId;
}

export async function getGeneration(jobId: number): Promise<GenerationJob> {
  const res = await client.apiCall.invoke({
    url: `/api/v1/app-builder/generations/${jobId}`,
    method: 'GET',
    options: { timeout: 30_000 },
  });
  return res.data as GenerationJob;
}

export async function getLatestGeneration(projectId: number): Promise<GenerationJob | null> {
  const res = await client.apiCall.invoke({
    url: `/api/v1/app-builder/generations/latest/${projectId}`,
    method: 'GET',
    options: { timeout: 30_000 },
  });
  const data = res.data as { job: GenerationJob | null };
  return data.job;
}

export function rememberJob(projectId: number, jobId: number | null) {
  if (jobId === null) sessionStorage.removeItem(`${JOB_KEY}${projectId}`);
  else sessionStorage.setItem(`${JOB_KEY}${projectId}`, String(jobId));
}

export function recallJob(projectId: number): number | null {
  const raw = sessionStorage.getItem(`${JOB_KEY}${projectId}`);
  return raw ? Number(raw) : null;
}

export function extractTitle(code: string): string | null {
  const match = code.match(/<title>([^<]{1,40})<\/title>/i);
  return match ? match[1].trim() : null;
}

export function downloadHtml(code: string, name: string) {
  const blob = new Blob([code], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name.replace(/[\\/:*?"<>|\s]+/g, '-') || 'app'}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function openInNewWindow(code: string) {
  const blob = new Blob([code], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Generated apps need scripts only — network stays same-origin, DOM stays isolated. */
export const IFRAME_SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups';
