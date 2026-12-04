import { ArrowUp, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface PromptBoxProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  busy?: boolean;
  placeholder: string;
  size?: 'lg' | 'sm';
  hint?: string;
}

export default function PromptBox({
  value,
  onChange,
  onSubmit,
  disabled,
  busy,
  placeholder,
  size = 'lg',
  hint,
}: PromptBoxProps) {
  const canSubmit = value.trim().length > 0 && !disabled && !busy;
  const large = size === 'lg';

  return (
    <form
      className={cn(
        'border bg-card transition-shadow focus-within:shadow-lg focus-within:border-primary/50',
        large ? 'rounded-[20px] p-4 shadow-md' : 'rounded-2xl p-3 shadow-sm',
      )}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) onSubmit();
      }}
    >
      <label className="sr-only" htmlFor={`prompt-${size}`}>
        描述你想要的应用
      </label>
      <textarea
        id={`prompt-${size}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (canSubmit) onSubmit();
          }
        }}
        placeholder={placeholder}
        disabled={disabled}
        rows={large ? 3 : 2}
        className={cn(
          'w-full resize-none bg-transparent text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:outline-none',
          large ? 'text-base leading-7' : 'text-sm leading-6',
        )}
      />
      <div className="mt-2 flex items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">{hint ?? 'Ctrl / ⌘ + Enter 发送'}</span>
        <Button
          type="submit"
          size={large ? 'default' : 'sm'}
          disabled={!canSubmit}
          className="rounded-full gap-1.5"
          aria-label="发送"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
          {large ? '开始生成' : '发送'}
        </Button>
      </div>
    </form>
  );
}
