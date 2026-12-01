import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  RESET_POSITIONS_DIALOG_COPY,
  executeResetPositionsConfirmation,
} from '@/lib/resetPositionsDialog'

interface ResetPositionsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}

export function ResetPositionsDialog({
  open,
  onOpenChange,
  onConfirm,
}: ResetPositionsDialogProps): React.JSX.Element {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{RESET_POSITIONS_DIALOG_COPY.title}</AlertDialogTitle>
          <AlertDialogDescription>{RESET_POSITIONS_DIALOG_COPY.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{RESET_POSITIONS_DIALOG_COPY.cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              executeResetPositionsConfirmation(true, onConfirm)
            }}
          >
            {RESET_POSITIONS_DIALOG_COPY.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
