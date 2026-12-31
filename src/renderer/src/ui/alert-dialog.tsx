// Adapted from shadcn/ui new-york-v4 (MIT); see docs/licenses/shadcn-ui.txt.
// A confirmation for actions that cannot be undone (0108: permanent deletion).
import { useId, useLayoutEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { AlertDialog as AlertDialogPrimitive, Portal } from 'radix-ui'
import { cn } from '@/ui/cn'
import { buttonVariants } from '@/ui/button'

const overlayLook =
  'fixed inset-0 z-50 bg-black/50 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0'
const boxLook =
  'fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border bg-background p-6 shadow-lg duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:max-w-lg'
const titleLook = 'text-lg font-semibold'
const descriptionLook = 'text-sm text-muted-foreground'

function AlertDialog({ ...props }: ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
}

function AlertDialogTrigger({ ...props }: ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  return <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
}

function AlertDialogPortal({ ...props }: ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  return <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
}

function AlertDialogOverlay({
  className,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  return (
    <AlertDialogPrimitive.Overlay
      data-slot="alert-dialog-overlay"
      className={cn(overlayLook, className)}
      {...props}
    />
  )
}

function AlertDialogContent({
  className,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Content>) {
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        className={cn(boxLook, className)}
        {...props}
      />
    </AlertDialogPortal>
  )
}

function AlertDialogHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn('flex flex-col gap-2 text-center sm:text-left', className)}
      {...props}
    />
  )
}

function AlertDialogFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  )
}

function AlertDialogTitle({
  className,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn(titleLook, className)}
      {...props}
    />
  )
}

function AlertDialogDescription({
  className,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn(descriptionLook, className)}
      {...props}
    />
  )
}

function AlertDialogAction({
  className,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Action>) {
  return <AlertDialogPrimitive.Action className={cn(buttonVariants(), className)} {...props} />
}

function AlertDialogCancel({
  className,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Cancel>) {
  return (
    <AlertDialogPrimitive.Cancel
      className={cn(buttonVariants({ variant: 'outline' }), className)}
      {...props}
    />
  )
}

// The same look over a page that is locked as a whole (an inert body): React puts whatever goes
// into the document element into the body, so this one has a place of its own beside the body.
function LockedPageAlert({
  title,
  description,
  children,
  ...props
}: Omit<ComponentProps<'div'>, 'title'> & { title: ReactNode; description: ReactNode }) {
  const id = useId()
  const [place] = useState(() => document.createElement('div'))
  useLayoutEffect(() => {
    document.documentElement.append(place)
    return () => place.remove()
  }, [place])
  return (
    <Portal.Root container={place} className="text-sm text-foreground">
      <div className={overlayLook} />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={id + 'title'}
        aria-describedby={id + 'description'}
        className={boxLook}
        {...props}
      >
        <h2 id={id + 'title'} role="status" className={titleLook}>
          {title}
        </h2>
        <p id={id + 'description'} className={descriptionLook}>
          {description}
        </p>
        <AlertDialogFooter>{children}</AlertDialogFooter>
      </div>
    </Portal.Root>
  )
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
  LockedPageAlert
}
