import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import {
  Calculator,
  Gamepad2,
  LayoutGrid,
  ListTodo,
  Loader2,
  PiggyBank,
  RefreshCw,
  Sparkles,
  Timer,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import AppFrame from '@/components/builder/AppFrame';
import PromptBox from '@/components/builder/PromptBox';
import {
  addMessage,
  createProject,
  deleteProject,
  getErrorDetail,
  getVersion,
  listProjects,
  type Project,
} from '@/lib/builder';

const EXAMPLES = [
  {
    category: '游戏',
    color: 'bg-orange-100 text-orange-800',
    icon: Gamepad2,
    title: '贪吃蛇小游戏',
    prompt: '做一个贪吃蛇小游戏：方向键和屏幕按钮都能控制，有计分、最高分记录、暂停和重新开始，速度随分数逐渐加快。',
  },
  {
    category: '效率',
    color: 'bg-blue-100 text-blue-800',
    icon: ListTodo,
    title: '待办清单',
    prompt: '做一个待办清单应用：可以添加、勾选完成、编辑和删除任务，支持按“全部/进行中/已完成”筛选，数据保存在本地。',
  },
  {
    category: '生活',
    color: 'bg-pink-100 text-pink-800',
    icon: PiggyBank,
    title: '记账本',
    prompt: '做一个个人记账本：记录收入和支出（金额、分类、备注、日期），显示本月结余，并用简单的柱状图展示各分类支出。',
  },
  {
    category: '效率',
    color: 'bg-blue-100 text-blue-800',
    icon: Timer,
    title: '番茄钟',
    prompt: '做一个番茄钟：25 分钟专注 / 5 分钟休息自动切换，有环形进度条、开始/暂停/重置按钮，并统计今天完成的番茄数。',
  },
  {
    category: '工具',
    color: 'bg-emerald-100 text-emerald-800',
    icon: Calculator,
    title: 'BMI 计算器',
    prompt: '做一个 BMI 健康计算器：输入身高体重后计算 BMI，显示所属区间和颜色刻度条，并给出简短的健康建议。',
  },
  {
    category: '游戏',
    color: 'bg-orange-100 text-orange-800',
    icon: LayoutGrid,
    title: '记忆翻牌',
    prompt: '做一个记忆翻牌游戏：4x4 的 emoji 卡牌，翻开两张相同就消除，记录步数和用时，全部消除后显示胜利画面。',
  },
];

function ProjectCard({ project, onDelete }: { project: Project; onDelete: (p: Project) => void }) {
  const navigate = useNavigate();
  const [code, setCode] = useState<string | null>(null);
  const [thumbLoading, setThumbLoading] = useState(Boolean(project.current_version));

  useEffect(() => {
    if (!project.current_version) return;
    let alive = true;
    getVersion(project.id, project.current_version)
      .then((v) => alive && setCode(v?.code ?? null))
      .catch(() => undefined)
      .finally(() => alive && setThumbLoading(false));
    return () => {
      alive = false;
    };
  }, [project.id, project.current_version]);

  const updated = project.updated_ts || project.created_at;

  return (
    <article className="group relative overflow-hidden rounded-xl border bg-card shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:shadow-lg motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <button
        type="button"
        onClick={() => navigate(`/project/${project.id}`)}
        className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl"
        aria-label={`打开项目：${project.title}`}
      >
        <div className="aspect-[16/10] w-full overflow-hidden border-b bg-muted">
          {thumbLoading ? (
            <Skeleton className="h-full w-full rounded-none" />
          ) : code ? (
            <AppFrame code={code} title={project.title} projectId={project.id} thumbnail className="h-full w-full" />
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">尚未生成版本</div>
          )}
        </div>
        <div className="p-4 pr-12">
          <h3 className="line-clamp-1 font-bold text-foreground group-hover:text-primary transition-colors">
            {project.title}
          </h3>
          <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">{project.prompt}</p>
          <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <span className="rounded-full bg-secondary px-2 py-0.5 font-medium text-secondary-foreground">
              {project.current_version ? `v${project.current_version}` : '草稿'}
            </span>
            {updated && <span>{formatDistanceToNow(new Date(updated), { addSuffix: true, locale: zhCN })}更新</span>}
          </div>
        </div>
      </button>
      <Button
        variant="ghost"
        size="icon"
        className="absolute bottom-3 right-3 h-9 w-9 rounded-full text-muted-foreground hover:text-destructive"
        aria-label={`删除项目：${project.title}`}
        onClick={() => onDelete(project)}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </article>
  );
}

export default function Index() {
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState('');
  const [creating, setCreating] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setProjects(await listProjects());
    } catch (e) {
      setLoadError(getErrorDetail(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const start = async (text: string) => {
    const value = text.trim();
    if (!value || creating) return;
    setCreating(true);
    try {
      const project = await createProject(value);
      await addMessage(project.id, 'user', value);
      navigate(`/project/${project.id}?autostart=1`);
    } catch (e) {
      toast.error('创建项目失败', { description: getErrorDetail(e) });
      setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await deleteProject(pendingDelete.id);
      setProjects((list) => list.filter((p) => p.id !== pendingDelete.id));
      toast.success('项目已删除');
      setPendingDelete(null);
    } catch (e) {
      toast.error('删除失败', { description: getErrorDetail(e) });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1120px] items-center justify-between px-5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
              <Sparkles className="h-5 w-5" />
            </span>
            <span className="text-lg font-bold tracking-tight">灵构</span>
            <span className="hidden rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-secondary-foreground sm:inline">
              AI 智能体应用生成器
            </span>
          </div>
          <a href="#projects" className="rounded-full px-3 py-2 text-sm font-medium text-muted-foreground hover:text-primary">
            我的项目
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-[1120px] px-5">
        <section className="mx-auto max-w-3xl pb-10 pt-14 text-center sm:pt-20">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-foreground">
            <Sparkles className="h-3.5 w-3.5 text-primary" /> 描述需求 → 智能体规划 → 编写代码 → 实时预览
          </span>
          <h1 className="mt-5 text-[30px] font-bold leading-tight tracking-tight sm:text-[42px] sm:leading-[1.2]">
            把想法说出来，
            <br className="sm:hidden" />
            智能体帮你做成<span className="font-serif-accent italic text-primary">应用</span>
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-sm leading-6 text-muted-foreground sm:text-base">
            用一句话描述你想要的网页应用，几十秒后就能预览运行。之后可以继续对话修改，每个版本都会保存，随时回滚。
          </p>
          <div className="mt-8 text-left">
            <PromptBox
              value={prompt}
              onChange={setPrompt}
              onSubmit={() => start(prompt)}
              busy={creating}
              disabled={creating}
              placeholder="例如：做一个可以记录每日喝水量的小应用，带进度环和提醒文案……"
            />
          </div>
        </section>

        <section aria-labelledby="examples-title" className="pb-14">
          <h2 id="examples-title" className="text-xl font-bold">
            试试这些想法
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">点击卡片直接开始生成</p>
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {EXAMPLES.map((ex) => (
              <button
                key={ex.title}
                type="button"
                disabled={creating}
                onClick={() => start(ex.prompt)}
                className="group flex gap-3 rounded-xl border bg-card p-4 text-left shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:shadow-lg disabled:opacity-60 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
              >
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${ex.color}`}>
                  <ex.icon className="h-5 w-5" />
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="font-bold group-hover:text-primary transition-colors">{ex.title}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${ex.color}`}>{ex.category}</span>
                  </span>
                  <span className="mt-1 line-clamp-2 block text-xs leading-5 text-muted-foreground">{ex.prompt}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section id="projects" aria-labelledby="projects-title" className="scroll-mt-20 pb-20">
          <div className="flex items-end justify-between">
            <div>
              <h2 id="projects-title" className="text-xl font-bold">
                我的项目
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">项目保存在云端数据库，当前浏览器可随时继续编辑</p>
            </div>
            <Button variant="ghost" size="sm" className="rounded-full" onClick={load} aria-label="刷新项目列表">
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>

          {loading ? (
            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-64 rounded-xl" />
              ))}
            </div>
          ) : loadError ? (
            <div className="mt-5 rounded-xl border border-destructive/40 bg-destructive/5 p-6 text-sm">
              <p className="text-destructive">项目加载失败：{loadError}</p>
              <Button size="sm" variant="outline" className="mt-3 rounded-full" onClick={load}>
                重试
              </Button>
            </div>
          ) : projects.length === 0 ? (
            <div className="mt-5 rounded-xl border border-dashed bg-muted/50 p-10 text-center text-sm text-muted-foreground">
              还没有项目，在上方描述一个想法，生成你的第一个应用吧。
            </div>
          ) : (
            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {projects.map((p) => (
                <ProjectCard key={p.id} project={p} onDelete={setPendingDelete} />
              ))}
            </div>
          )}
        </section>
      </main>

      {creating && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 backdrop-blur-sm" role="status">
          <div className="flex items-center gap-3 rounded-2xl border bg-card px-5 py-4 shadow-xl">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            <span className="text-sm font-medium">正在创建项目…</span>
          </div>
        </div>
      )}

      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(open) => !open && !deleting && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除项目？</AlertDialogTitle>
            <AlertDialogDescription>
              “{pendingDelete?.title}”的全部对话和版本记录都会被删除，且无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                confirmDelete();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? '删除中…' : '删除'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

