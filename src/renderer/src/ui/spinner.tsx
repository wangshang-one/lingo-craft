// Adapted from shadcn/ui new-york-v4 (MIT); see docs/licenses/shadcn-ui.txt.
// Unlike the original, it is hidden from screen readers unless given a label:
// it usually sits inside a button or message that already says what is loading.
import type { ComponentProps } from 'react'
import { Loader2Icon } from 'lucide-react'
import { cn } from '@/ui/cn'

function Spinner({ className, 'aria-label': label, ...props }: ComponentProps<'svg'>) {
  return (
    <Loader2Icon
      {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}
      className={cn('size-4 animate-spin', className)}
      {...props}
    />
  )
}

export { Spinner }
