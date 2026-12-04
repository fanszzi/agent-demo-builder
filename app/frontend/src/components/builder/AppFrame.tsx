import { IFRAME_SANDBOX } from '@/lib/builder';
import { buildFrameDocument } from '@/lib/app-runtime';
import { cn } from '@/lib/utils';

interface AppFrameProps {
  code: string;
  title: string;
  projectId: number;
  className?: string;
  thumbnail?: boolean;
}

/**
 * Runs generated code in an isolated iframe with the real React 18 runtime and
 * a persistent `useAppState` hook backed by the project database.
 */
export default function AppFrame({ code, title, projectId, className, thumbnail }: AppFrameProps) {
  const srcDoc = buildFrameDocument({ code, projectId, persist: !thumbnail });

  if (thumbnail) {
    return (
      <div className={cn('relative overflow-hidden bg-white', className)} aria-hidden="true">
        <iframe
          title={title}
          srcDoc={srcDoc}
          sandbox={IFRAME_SANDBOX}
          tabIndex={-1}
          loading="lazy"
          className="pointer-events-none absolute left-0 top-0 h-[400%] w-[400%] origin-top-left scale-[0.25] border-0"
        />
      </div>
    );
  }
  return (
    <iframe
      title={title}
      srcDoc={srcDoc}
      sandbox={IFRAME_SANDBOX}
      className={cn('h-full w-full border-0 bg-white', className)}
    />
  );
}
