import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  History,
  Loader2,
  Monitor,
  RotateCcw,
  RotateCw,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import AppFrame from '@/components/builder/AppFrame';
import PromptBox from '@/components/builder/PromptBox';
import {
  addMessage,
  addVersion,
  downloadHtml,
  getErrorDetail,
  getGeneration,
  getLatestGeneration,
  getProject,
  listMessages,
  listVersions,
  openInNewWindow,
  recallJob,
  rememberJob,
  startGeneration,
  updateProject,
  type GenerationJob,
  type Project,
  type ProjectMessage,
  type ProjectVersion,
} from '@/lib/builder';

type Stage = 'idle' | 'understand' | 'plan' | 'code' | 'done' | 'error';
type RightTab = 'preview' | 'code' | 'versions';

const STEPS: { key: Exclude<Stage, 'idle' | 'error'>; label: string }[] = [
  { key: 'understand', label: '理解需求' },
  { key: 'plan', label: '规划方案' },
  { key: 'code', label: '编写代码' },
  { key: 'done', label: '保存版本并运行' },
];

const POLL_MS = 1500;

function AgentSteps({ stage, planText, codeLines }: { stage: Stage; planText: string; codeLines: number }) {
  const activeIndex = STEPS.findIndex((s) => s.key === stage);
  return (
    <div className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2 text-sm font-medium">
        <Bot className="h-4 w-4 text-primary" /> 智能体正在工作（任务在后台运行）
      </div>
      <ol className="space-y-2.5">
        {STEPS.map((step, i) => {
          const done = activeIndex > i;
          const active = activeIndex === i;
          return (
            <li key={step.key} className="flex items-start gap-2.5 text-sm">
              <span
                className={cn(
                  'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px]',
                  done && 'border-primary bg-primary text-primary-foreground',
                  active && 'border-primary text-primary',
                  !done && !active && 'text-muted-foreground',
                )}
              >
                {done ? <Check className="h-3 w-3" /> : active ? <Loader2 className="h-3 w-3 animate-spin" /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <span className={cn(active ? 'font-medium text-foreground' : done ? 'text-foreground' : 'text-muted-foreground')}>
                  {step.label}
                  {step.key === 'code' && codeLines > 0 && (
                    <span className="ml-2 text-xs text-muted-foreground">已写 {codeLines} 行</span>
                  )}
                </span>
                {step.key === 'plan' && planText && (
                  <p className={cn('mt-1 whitespace-pre-wrap text-xs leading-5 text-muted-foreground', active && 'streaming-caret')}>
                    {planText}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function SegButton({
  active,
  onClick,
  children,
  label,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition-colors',
        active ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

export default function Workspace() {
  const { id } = useParams();
  const projectId = Number(id);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [project, setProject] = useState<Project | null>(null);
  const [messages, setMessages] = useState<ProjectMessage[]>([]);
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState<Stage>('idle');
  const [plan, setPlan] = useState('');
  const [streamCode, setStreamCode] = useState('');
  const [agentError, setAgentError] = useState('');
  const [lastInstruction, setLastInstruction] = useState('');

  const [viewVersion, setViewVersion] = useState<number | null>(null);
  const [rightTab, setRightTab] = useState<RightTab>('preview');
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [frameKey, setFrameKey] = useState(0);
  const [mobilePane, setMobilePane] = useState<'chat' | 'canvas'>('chat');
  const [copied, setCopied] = useState(false);

  const autoStarted = useRef(false);
  const switchedToCode = useRef(false);
  const pollTimer = useRef<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const codeEndRef = useRef<HTMLDivElement>(null);

  const latest = versions[versions.length - 1];
  const shownVersion = versions.find((v) => v.version_no === viewVersion) ?? latest;
  const streamingLines = streamCode ? streamCode.split('\n').length : 0;

  const stopPolling = useCallback(() => {
    if (pollTimer.current !== null) {
      window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  /** Refreshes conversation and versions from the database. */
  const refreshData = useCallback(async () => {
    const [ms, vs, p] = await Promise.all([listMessages(projectId), listVersions(projectId), getProject(projectId)]);
    setMessages(ms);
    setVersions(vs);
    setProject(p);
  }, [projectId]);

  const poll = useCallback(
    async (jobId: number) => {
      try {
        const job: GenerationJob = await getGeneration(jobId);
        setPlan(job.plan || '');
        setStreamCode(job.code || '');
        if (job.status === 'running') {
          setStage(job.code ? 'code' : job.plan ? 'plan' : 'understand');
          if (job.code && !switchedToCode.current) {
            switchedToCode.current = true;
            setRightTab('code');
          }
          pollTimer.current = window.setTimeout(() => poll(jobId), POLL_MS);
          return;
        }

        setRunning(false);
        setStreamCode('');
        rememberJob(projectId, null);

        if (job.status === 'error') {
          setStage('error');
          setAgentError(job.error || '生成失败，请重试');
          return;
        }

        await refreshData();
        setStage('done');
        setViewVersion(null);
        setRightTab('preview');
        setMobilePane('canvas');
        setFrameKey((k) => k + 1);
        toast.success(job.version_no ? `v${job.version_no} 已生成` : '生成完成');
      } catch (e) {
        setRunning(false);
        setStage('error');
        setAgentError(getErrorDetail(e));
      }
    },
    [projectId, refreshData],
  );

  const begin = useCallback(
    async (instruction: string, addUser: boolean) => {
      setRunning(true);
      setStage('understand');
      setAgentError('');
      setPlan('');
      setStreamCode('');
      setLastInstruction(instruction);
      switchedToCode.current = false;
      try {
        if (addUser) {
          const saved = await addMessage(projectId, 'user', instruction);
          setMessages((prev) => [...prev, saved]);
        }
        const mode = latest ? 'edit' : 'create';
        const jobId = await startGeneration(projectId, instruction, mode);
        poll(jobId);
      } catch (e) {
        setRunning(false);
        setStage('error');
        setAgentError(getErrorDetail(e));
      }
    },
    [projectId, latest, poll],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [p, ms, vs] = await Promise.all([getProject(projectId), listMessages(projectId), listVersions(projectId)]);
      setProject(p);
      setMessages(ms);
      setVersions(vs);

      // Resume a job that was still running when the tab closed.
      const remembered = recallJob(projectId);
      const runningJob = remembered
        ? await getGeneration(remembered).catch(() => null)
        : await getLatestGeneration(projectId).catch(() => null);

      if (runningJob && runningJob.status === 'running') {
        setRunning(true);
        setStage(runningJob.code ? 'code' : runningJob.plan ? 'plan' : 'understand');
        setPlan(runningJob.plan || '');
        setStreamCode(runningJob.code || '');
        poll(runningJob.job_id);
        return;
      }

      if (searchParams.get('autostart') && vs.length === 0 && !autoStarted.current) {
        autoStarted.current = true;
        setSearchParams({}, { replace: true });
        begin(p.prompt, false);
      }
    } catch (e) {
      setLoadError(getErrorDetail(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (Number.isFinite(projectId)) load();
    return stopPolling;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, stage, plan]);

  useEffect(() => {
    if (running && rightTab === 'code') codeEndRef.current?.scrollIntoView({ block: 'end' });
  }, [streamCode, running, rightTab]);

  const send = () => {
    const text = input.trim();
    if (!text || running) return;
    setInput('');
    begin(text, true);
  };

  const rollback = async (target: ProjectVersion) => {
    if (running || !latest) return;
    try {
      const versionNo = latest.version_no + 1;
      const summary = `已回滚到 v${target.version_no} 的代码，并保存为新版本 v${versionNo}。`;
      await addVersion(projectId, versionNo, target.code, summary);
      await addMessage(projectId, 'assistant', summary, versionNo);
      await updateProject(projectId, { current_version: versionNo });
      await refreshData();
      setViewVersion(null);
      setRightTab('preview');
      setFrameKey((k) => k + 1);
      toast.success(`已回滚到 v${target.version_no}`);
    } catch (e) {
      toast.error('回滚失败', { description: getErrorDetail(e) });
    }
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('复制失败，请手动选择代码复制');
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin text-primary" /> 正在加载项目…
      </div>
    );
  }

  if (loadError || !project) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 p-6 text-center">
        <AlertCircle className="h-8 w-8 text-destructive" />
        <p className="text-sm">项目加载失败：{loadError || '项目不存在'}</p>
        <div className="flex gap-2">
          <Button variant="outline" className="rounded-full" onClick={load}>
            重试
          </Button>
          <Button className="rounded-full" onClick={() => navigate('/')}>
            返回首页
          </Button>
        </div>
      </div>
    );
  }

  const streamingCode = running ? streamCode : '';
  const codeToShow = streamingCode || shownVersion?.code || '';

  const chatPanel = (
    <section aria-label="对话" className="flex h-full min-h-0 flex-col bg-muted/40">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm leading-6 text-primary-foreground shadow-sm">
                {m.content}
              </div>
            </div>
          ) : (
            <div key={m.id} className="flex gap-2.5">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-primary">
                <Bot className="h-4 w-4" />
              </span>
              <div className="min-w-0 max-w-[88%] rounded-2xl rounded-tl-md border bg-card px-4 py-3 text-sm leading-6 shadow-sm">
                <p className="whitespace-pre-wrap">{m.content}</p>
                {m.version_no ? (
                  <button
                    type="button"
                    onClick={() => {
                      setViewVersion(m.version_no ?? null);
                      setRightTab('preview');
                      setMobilePane('canvas');
                    }}
                    className={cn(
                      'mt-2 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                      shownVersion?.version_no === m.version_no
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-secondary text-secondary-foreground hover:bg-accent',
                    )}
                  >
                    <Eye className="h-3 w-3" /> 查看 v{m.version_no}
                  </button>
                ) : null}
              </div>
            </div>
          ),
        )}

        {running && <AgentSteps stage={stage} planText={plan} codeLines={streamingLines} />}

        {stage === 'error' && agentError && !running && (
          <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm" role="alert">
            <p className="flex items-center gap-2 font-medium text-destructive">
              <AlertCircle className="h-4 w-4" /> 生成失败
            </p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{agentError}</p>
            <Button size="sm" className="mt-3 rounded-full" onClick={() => begin(lastInstruction, false)}>
              <RotateCw className="mr-1 h-3.5 w-3.5" /> 重试
            </Button>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>
      <div className="border-t bg-background p-3">
        <PromptBox
          size="sm"
          value={input}
          onChange={setInput}
          onSubmit={send}
          busy={running}
          disabled={running}
          placeholder={latest ? '继续描述要修改的地方，例如：把主色换成绿色，再加一个排行榜' : '描述你想要的应用'}
          hint="生成在后台运行，关闭页面也不会丢失"
        />
      </div>
    </section>
  );

  const canvasPanel = (
    <section aria-label="预览与代码" className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-background px-3 py-2">
        <div className="flex rounded-full bg-muted p-1">
          <SegButton active={rightTab === 'preview'} onClick={() => setRightTab('preview')} label="预览">
            <Eye className="h-4 w-4" /> 预览
          </SegButton>
          <SegButton active={rightTab === 'code'} onClick={() => setRightTab('code')} label="代码">
            <Code2 className="h-4 w-4" /> 代码
          </SegButton>
          <SegButton active={rightTab === 'versions'} onClick={() => setRightTab('versions')} label="版本历史">
            <History className="h-4 w-4" /> 版本
            <span className="rounded-full bg-secondary px-1.5 text-[11px] text-secondary-foreground">{versions.length}</span>
          </SegButton>
        </div>
        {shownVersion && rightTab !== 'versions' && (
          <div className="flex items-center gap-1">
            {viewVersion && viewVersion !== latest?.version_no && (
              <span className="mr-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
                正在查看历史版本 v{viewVersion}
              </span>
            )}
            {rightTab === 'preview' ? (
              <>
                <div className="hidden rounded-full bg-muted p-1 sm:flex">
                  <SegButton active={device === 'desktop'} onClick={() => setDevice('desktop')} label="桌面尺寸">
                    <Monitor className="h-4 w-4" />
                  </SegButton>
                  <SegButton active={device === 'mobile'} onClick={() => setDevice('mobile')} label="手机尺寸">
                    <Smartphone className="h-4 w-4" />
                  </SegButton>
                </div>
                <Button variant="ghost" size="icon" className="h-9 w-9 rounded-full" aria-label="刷新预览" onClick={() => setFrameKey((k) => k + 1)}>
                  <RotateCw className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon" className="h-9 w-9 rounded-full" aria-label="在新窗口打开" onClick={() => openInNewWindow(shownVersion.code)}>
                  <ExternalLink className="h-4 w-4" />
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" size="sm" className="rounded-full" onClick={() => copyCode(codeToShow)} disabled={!codeToShow}>
                  {copied ? <Check className="mr-1 h-4 w-4" /> : <Copy className="mr-1 h-4 w-4" />}
                  {copied ? '已复制' : '复制'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-full"
                  onClick={() => downloadHtml(shownVersion.code, `${project.title}-v${shownVersion.version_no}`)}
                >
                  <Download className="mr-1 h-4 w-4" /> 下载
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 bg-muted">
        {rightTab === 'preview' &&
          (shownVersion ? (
            <div className={cn('flex h-full justify-center', device === 'mobile' && 'p-4 sm:p-6')}>
              <div
                className={cn(
                  'h-full overflow-hidden bg-white',
                  device === 'mobile' ? 'w-[390px] max-w-full rounded-[28px] border-[6px] border-foreground/80 shadow-xl' : 'w-full',
                )}
              >
                <AppFrame
                  key={`${shownVersion.version_no}-${frameKey}`}
                  code={shownVersion.code}
                  title={`${project.title} 预览`}
                  projectId={project.id}
                />
              </div>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
              {running ? (
                <>
                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                  智能体正在构建你的应用，完成后会自动显示在这里…
                </>
              ) : (
                <>
                  <Sparkles className="h-7 w-7 text-primary" />
                  在左侧描述需求，生成第一个版本
                </>
              )}
            </div>
          ))}

        {rightTab === 'code' &&
          (codeToShow ? (
            <div className="h-full overflow-auto bg-[#0f172a] p-4">
              <pre className={cn('code-font whitespace-pre-wrap break-all text-xs leading-5 text-slate-200', streamingCode && 'streaming-caret')}>
                {codeToShow}
              </pre>
              <div ref={codeEndRef} />
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {running ? '智能体正在思考，马上开始写代码…' : '暂无代码'}
            </div>
          ))}

        {rightTab === 'versions' && (
          <div className="h-full overflow-y-auto p-4">
            {versions.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">还没有版本</p>
            ) : (
              <ol className="mx-auto max-w-2xl space-y-3">
                {[...versions].reverse().map((v) => {
                  const isLatest = v.version_no === latest?.version_no;
                  const isShown = v.version_no === shownVersion?.version_no;
                  return (
                    <li key={v.id} className={cn('rounded-xl border bg-card p-4 shadow-sm', isShown && 'border-primary/60')}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold text-primary-foreground">v{v.version_no}</span>
                        {isLatest && (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">当前版本</span>
                        )}
                        {v.created_ts && (
                          <span className="text-xs text-muted-foreground">{format(new Date(v.created_ts), 'MM-dd HH:mm')}</span>
                        )}
                        <span className="text-xs text-muted-foreground">· {v.code.split('\n').length} 行</span>
                      </div>
                      <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-xs leading-5 text-muted-foreground">{v.summary}</p>
                      <div className="mt-3 flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="rounded-full"
                          onClick={() => {
                            setViewVersion(v.version_no);
                            setRightTab('preview');
                          }}
                        >
                          <Eye className="mr-1 h-3.5 w-3.5" /> 预览
                        </Button>
                        {!isLatest && (
                          <Button size="sm" variant="secondary" className="rounded-full" disabled={running} onClick={() => rollback(v)}>
                            <RotateCcw className="mr-1 h-3.5 w-3.5" /> 回滚到此版本
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </div>
    </section>
  );

  return (
    <div className="flex h-screen flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b px-3">
        <Button asChild variant="ghost" size="icon" className="h-9 w-9 rounded-full" aria-label="返回首页">
          <Link to="/">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Sparkles className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-bold">{project.title}</h1>
          <p className="text-xs text-muted-foreground">
            {running ? '智能体在后台生成中…' : latest ? `最新版本 v${latest.version_no} · 共 ${versions.length} 个版本` : '尚未生成'}
          </p>
        </div>
        <div className="flex rounded-full bg-muted p-1 lg:hidden">
          <SegButton active={mobilePane === 'chat'} onClick={() => setMobilePane('chat')} label="对话">
            对话
          </SegButton>
          <SegButton active={mobilePane === 'canvas'} onClick={() => setMobilePane('canvas')} label="预览">
            预览
          </SegButton>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className={cn('min-h-0 w-full border-r lg:block lg:w-[400px] lg:shrink-0', mobilePane === 'chat' ? 'block' : 'hidden')}>
          {chatPanel}
        </div>
        <div className={cn('min-h-0 flex-1 lg:block', mobilePane === 'canvas' ? 'block' : 'hidden')}>{canvasPanel}</div>
      </div>
    </div>
  );
}
