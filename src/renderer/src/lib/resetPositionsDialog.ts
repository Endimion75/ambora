export const RESET_POSITIONS_DIALOG_COPY = {
  title: 'Reset saved positions?',
  description:
    'This resets saved playback positions and play-once history so climates start fresh on their next activation or resume. Currently playing audio will not be interrupted.',
  cancelLabel: 'Cancel',
  confirmLabel: 'Reset positions',
} as const

/**
 * Resolves a Reset saved positions confirmation outcome. Canceling performs no
 * action; confirming runs the provided reset callback once.
 */
export function executeResetPositionsConfirmation(
  confirmed: boolean,
  onConfirm: () => void,
): boolean {
  if (!confirmed) return false
  onConfirm()
  return true
}
