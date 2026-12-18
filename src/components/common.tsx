import type { ComponentProps, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type Tone = 'online' | 'pending' | 'offline' | 'idle';

const DOT: Record<Tone, string> = {
  online: 'bg-status-online',
  pending: 'bg-status-pending',
  offline: 'bg-status-offline',
  idle: 'bg-subtle-foreground',
};

/** A small status light. `pulse` adds a soft halo for states that are still changing. */
export function StatusDot({ tone, pulse = false, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return (
    <span className={cn('relative inline-flex size-2 shrink-0', className)} aria-hidden="true">
      {pulse && <span className={cn('absolute inset-0 animate-ping rounded-full opacity-60', DOT[tone])} />}
      <span className={cn('relative inline-flex size-2 rounded-full', DOT[tone])} />
    </span>
  );
}

/** Small uppercase label that heads a section without the weight of a heading. */
export function SectionLabel({ children, id, action }: { children: ReactNode; id?: string; action?: ReactNode }) {
  return (
    <div className="flex min-h-6 items-center justify-between gap-2">
      <h2 id={id} className="text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
        {children}
      </h2>
      {action}
    </div>
  );
}

/** Header row of a main panel (Files, Chat). */
export function PanelHeader({ title, id, children, className }: { title: string; id: string; children?: ReactNode; className?: string }) {
  return (
    <header className={cn('flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4 lg:px-5', className)}>
      <h2 id={id} className="text-sm font-semibold">
        {title}
      </h2>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </header>
  );
}

/** Icon-only button with a tooltip and an accessible name. */
export function IconAction({
  label,
  icon: Icon,
  className,
  ...props
}: { label: string; icon: LucideIcon } & Omit<ComponentProps<typeof Button>, 'children'>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} className={cn('text-muted-foreground', className)} {...props}>
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function EmptyState({ icon: Icon, title, children, className }: { icon: LucideIcon; title: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-10 text-center', className)}>
      <span className="mb-1 grid size-10 place-items-center rounded-full border bg-elevated text-muted-foreground">
        <Icon className="size-[18px]" />
      </span>
      <p className="text-sm font-medium">{title}</p>
      {children && <div className="max-w-xs text-[13px] leading-relaxed text-muted-foreground">{children}</div>}
    </div>
  );
}
