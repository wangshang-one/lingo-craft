// Adapted from shadcn/ui new-york-v4 (MIT); see docs/licenses/shadcn-ui.txt.
import type { ComponentProps } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/ui/cn'

export function Breadcrumb(props: ComponentProps<'nav'>): React.JSX.Element {
  return <nav data-slot="breadcrumb" {...props} />
}

export function BreadcrumbList({ className, ...props }: ComponentProps<'ol'>): React.JSX.Element {
  return (
    <ol
      data-slot="breadcrumb-list"
      className={cn(
        'flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground sm:gap-2.5',
        className
      )}
      {...props}
    />
  )
}

export function BreadcrumbItem({ className, ...props }: ComponentProps<'li'>): React.JSX.Element {
  return (
    <li
      data-slot="breadcrumb-item"
      className={cn('inline-flex min-w-0 items-center gap-1.5', className)}
      {...props}
    />
  )
}

export function BreadcrumbPage({ className, ...props }: ComponentProps<'span'>): React.JSX.Element {
  return (
    <span
      data-slot="breadcrumb-page"
      aria-current="page"
      className={cn('truncate font-normal text-foreground', className)}
      {...props}
    />
  )
}

export function BreadcrumbSeparator(props: ComponentProps<'li'>): React.JSX.Element {
  return (
    <li data-slot="breadcrumb-separator" role="presentation" aria-hidden="true" {...props}>
      <ChevronRight className="size-3.5" />
    </li>
  )
}
