// Adapted from shadcn/ui new-york-v4 (MIT); see docs/licenses/shadcn-ui.txt.
import type { ComponentProps } from 'react'
import { cn } from '@/ui/cn'

export function Card({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="card"
      className={cn(
        'flex flex-col gap-6 rounded-xl border bg-card py-6 text-card-foreground shadow-sm',
        className
      )}
      {...props}
    />
  )
}

export function CardContent({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return <div data-slot="card-content" className={cn('px-6', className)} {...props} />
}
