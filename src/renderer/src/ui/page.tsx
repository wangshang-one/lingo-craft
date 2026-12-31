// Shared application content inside sidebar-07's p-4/pt-0/gap-4 layout.
import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/ui/cn'
import { Label } from '@/ui/label'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle
} from '@/ui/empty'

export function Page({ className, ...props }: ComponentProps<'section'>): React.JSX.Element {
  return <section className={cn('flex min-w-0 flex-col gap-4 p-4 pt-0', className)} {...props} />
}

// The top bar's breadcrumb already says where the user is (2026-11-16, user
// request): the page title is kept for screen readers only. A page with its own
// buttons keeps them in a slim row on the right; otherwise nothing takes space.
export function PageHeader({
  title,
  actions,
  headingId
}: {
  title: string
  // Kept for the pages that pass one; the visible title (and its icon) is gone.
  icon?: ReactNode
  actions?: ReactNode
  headingId?: string
}): React.JSX.Element {
  return (
    <header
      className={actions ? 'flex flex-wrap items-center justify-end gap-4' : 'contents'}
      data-page-header
    >
      <h1 id={headingId} className="sr-only">
        {title}
      </h1>
      {actions && <div className="shrink-0">{actions}</div>}
    </header>
  )
}

// Built from shadcn/ui Empty (0092).
export function EmptyState({
  icon,
  title,
  children,
  actions,
  hint,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'title'> & {
  icon?: ReactNode
  title: ReactNode
  actions?: ReactNode
  hint?: ReactNode
}): React.JSX.Element {
  return (
    <Empty className={cn('min-h-64 gap-4', className)} {...props}>
      <EmptyHeader>
        {icon && <EmptyMedia className="text-muted-foreground [&_svg]:size-8">{icon}</EmptyMedia>}
        <EmptyTitle className="text-base">{title}</EmptyTitle>
        {children && <EmptyDescription className="max-w-md">{children}</EmptyDescription>}
      </EmptyHeader>
      {(actions || hint) && (
        <EmptyContent>
          {actions}
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </EmptyContent>
      )}
    </Empty>
  )
}

// A choice row for settings: a Label around a shadcn/ui RadioGroupItem (0092).
export function SettingOption({
  className,
  ...props
}: ComponentProps<typeof Label>): React.JSX.Element {
  return (
    <Label
      className={cn(
        'cursor-pointer gap-4 rounded-lg border p-4 font-normal transition-colors hover:bg-accent hover:text-accent-foreground has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-accent has-[[data-state=checked]]:text-accent-foreground has-[:focus-visible]:border-ring has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
        className
      )}
      {...props}
    />
  )
}
