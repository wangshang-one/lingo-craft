import { useRef, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from './alert-dialog'
import { buttonVariants } from './button'

type Question = {
  trigger: HTMLButtonElement
  title: string
  description: string
  action: string
  confirm(): void
}

// One dialog per list, even for a history with hundreds of rows.
export function useDeleteConfirmation(cancel: string) {
  const [question, ask] = useState<Question | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const dialog = (
    <AlertDialog
      open={!!question}
      onOpenChange={(open) => {
        if (!open) ask(null)
      }}
    >
      {question && (
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const button = question.trigger
            if (button.isConnected && !button.disabled) button.focus()
            else heading.current?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="max-h-40 overflow-y-auto break-words">
              {question.title}
            </AlertDialogTitle>
            <AlertDialogDescription>{question.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-delete-cancel>{cancel}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={question.confirm}
              data-delete-confirm
            >
              {question.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  )
  return { ask, heading, dialog }
}
