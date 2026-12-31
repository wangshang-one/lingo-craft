// Presentation uses shadcn/ui's semantic theme; native content and disclosure stay intact.
import type { ComponentProps } from 'react'
import { CircleAlert, Info } from 'lucide-react'
import { cn } from '@/ui/cn'

export function Alert({
  className,
  variant = 'default',
  children,
  role = variant === 'destructive' ? 'alert' : 'status',
  ...props
}: ComponentProps<'div'> & { variant?: 'default' | 'destructive' }): React.JSX.Element {
  const Icon = variant === 'destructive' ? CircleAlert : Info
  return (
    <div
      data-slot="alert"
      data-variant={variant}
      role={role}
      className={cn(
        'flex items-start gap-3 rounded-lg border bg-card px-4 py-3 text-sm leading-6 text-card-foreground',
        variant === 'destructive' && 'border-destructive/50 text-destructive',
        className
      )}
      {...props}
    >
      <Icon className="mt-1 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 wrap-anywhere">{children}</div>
    </div>
  )
}
