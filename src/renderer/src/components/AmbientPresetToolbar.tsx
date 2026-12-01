import { useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Save, Trash2 } from 'lucide-react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { toast } from 'sonner'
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
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  applyClimatePresetSelection,
  deleteClimatePresetAndReset,
  saveCurrentClimatePreset,
} from '@/lib/applyAmbientPreset'
import { cn } from '@/lib/utils'
import { useAmbientPresetStore } from '@/store/ambientPresetStore'
import type { AmbientPreset, Climate } from '@/lib/types'
import { CAMPAIGN_LIMITS } from '../../../shared/campaignValidation'
import {
  DEFAULT_AMBIENT_PRESET_NAME,
  hasUnsavedPresetChanges,
  validateAmbientPresetName,
} from '../../../shared/ambientPresets'

interface PresetOption {
  id: string | null
  name: string
  isDefault: boolean
}

interface AmbientPresetToolbarProps {
  campaignId: string
  climate: Climate
  highlighted?: boolean
}

export function AmbientPresetToolbar({
  campaignId,
  climate,
  highlighted = false,
}: AmbientPresetToolbarProps): React.JSX.Element {
  const presets = useMemo(() => climate.ambientPresets ?? [], [climate.ambientPresets])
  const session = useAmbientPresetStore((s) => s.sessions[climate.id])

  const selectedPreset = session?.selectedPresetId
    ? (presets.find((preset) => preset.id === session.selectedPresetId) ?? null)
    : null
  const selectedPresetId = selectedPreset?.id ?? null
  const selectedPresetName = selectedPreset?.name ?? DEFAULT_AMBIENT_PRESET_NAME
  const isModified = hasUnsavedPresetChanges(climate, selectedPresetId, session?.draftLayers)

  const [typedInput, setTypedInput] = useState<{
    climateId: string
    selectedPresetId: string | null
    selectedPresetName: string
    value: string
  } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const [confirmOverwrite, setConfirmOverwrite] = useState<AmbientPreset | null>(null)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [pendingSwitch, setPendingSwitch] = useState<PresetOption | null>(null)

  const inputRef = useRef<HTMLInputElement>(null)
  const listboxId = useId()

  const inputValue =
    typedInput &&
    typedInput.climateId === climate.id &&
    typedInput.selectedPresetId === selectedPresetId &&
    typedInput.selectedPresetName === selectedPresetName
      ? typedInput.value
      : selectedPresetName

  function setInputValue(value: string): void {
    setTypedInput({
      climateId: climate.id,
      selectedPresetId,
      selectedPresetName,
      value,
    })
  }

  function clearTypedInput(): void {
    setTypedInput(null)
  }

  const options = useMemo<PresetOption[]>(
    () => [
      { id: null, name: DEFAULT_AMBIENT_PRESET_NAME, isDefault: true },
      ...presets.map((preset) => ({ id: preset.id, name: preset.name, isDefault: false })),
    ],
    [presets],
  )

  const nameValidation = useMemo(
    () => validateAmbientPresetName(inputValue, presets, CAMPAIGN_LIMITS.maxNameLength),
    [inputValue, presets],
  )

  const isSameUnmodifiedPreset =
    nameValidation.status === 'existing' &&
    nameValidation.existing.id === selectedPresetId &&
    !isModified

  const canSave =
    (nameValidation.status === 'new' ||
      (nameValidation.status === 'existing' && !isSameUnmodifiedPreset)) &&
    !(
      nameValidation.status === 'new' &&
      presets.length >= CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate
    )

  const inlineError = useMemo(() => {
    if (nameValidation.status === 'case-conflict' || nameValidation.status === 'too-long') {
      return nameValidation.error
    }
    if (
      nameValidation.status === 'reserved' &&
      (selectedPresetId !== null || inputValue.trim() !== DEFAULT_AMBIENT_PRESET_NAME)
    ) {
      return nameValidation.error
    }
    if (
      nameValidation.status === 'new' &&
      presets.length >= CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate
    ) {
      return `A climate can have at most ${String(CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate)} presets`
    }
    return null
  }, [nameValidation, selectedPresetId, inputValue, presets.length])

  function requestSelectOption(option: PresetOption): void {
    setMenuOpen(false)
    setHighlightedIndex(-1)

    if (option.id === selectedPresetId) {
      clearTypedInput()
      return
    }

    if (isModified && selectedPreset) {
      setPendingSwitch(option)
      return
    }

    applyClimatePresetSelection(climate, option.id)
    clearTypedInput()
  }

  function handleSaveClick(): void {
    if (nameValidation.status === 'empty') {
      toast.error(nameValidation.error)
      return
    }
    if (
      nameValidation.status === 'reserved' ||
      nameValidation.status === 'too-long' ||
      nameValidation.status === 'case-conflict'
    ) {
      toast.error(nameValidation.error)
      return
    }
    if (isSameUnmodifiedPreset) return

    if (nameValidation.status === 'existing') {
      setConfirmOverwrite(nameValidation.existing)
      return
    }

    const result = saveCurrentClimatePreset(campaignId, climate, nameValidation.name)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    clearTypedInput()
    setMenuOpen(false)
    toast.success(`Preset "${result.preset.name}" saved`)
  }

  function handleConfirmOverwrite(): void {
    if (!confirmOverwrite) return
    const targetName = confirmOverwrite.name
    setConfirmOverwrite(null)

    const result = saveCurrentClimatePreset(campaignId, climate, targetName, {
      allowOverwrite: true,
    })
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    clearTypedInput()
    toast.success(`Preset "${result.preset.name}" updated`)
  }

  function handleConfirmDelete(): void {
    if (!selectedPreset) return
    const deletedName = selectedPreset.name
    setConfirmDeleteOpen(false)
    deleteClimatePresetAndReset(campaignId, climate, selectedPreset.id)
    clearTypedInput()
    toast.success(`Preset "${deletedName}" deleted`)
  }

  function handleDiscardAndSwitch(): void {
    if (!pendingSwitch) return
    const target = pendingSwitch
    setPendingSwitch(null)
    applyClimatePresetSelection(climate, target.id)
    clearTypedInput()
  }

  function handleSaveAndSwitch(): void {
    if (!pendingSwitch || !selectedPreset) return
    const target = pendingSwitch
    setPendingSwitch(null)

    const saved = saveCurrentClimatePreset(campaignId, climate, selectedPreset.name, {
      allowOverwrite: true,
    })
    if (!saved.ok) {
      toast.error(saved.error)
      return
    }
    applyClimatePresetSelection(climate, target.id)
    clearTypedInput()
    toast.success(`Preset "${saved.preset.name}" updated`)
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setMenuOpen(true)
      setHighlightedIndex((prev) => (prev + 1) % options.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setMenuOpen(true)
      setHighlightedIndex((prev) => (prev <= 0 ? options.length - 1 : prev - 1))
      return
    }
    if (event.key === 'Escape') {
      setMenuOpen(false)
      setHighlightedIndex(-1)
      clearTypedInput()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (menuOpen && highlightedIndex >= 0 && highlightedIndex < options.length) {
        requestSelectOption(options[highlightedIndex])
      } else {
        handleSaveClick()
      }
    }
  }

  const saveTitle =
    nameValidation.status === 'reserved'
      ? selectedPresetId === null && inputValue.trim() === DEFAULT_AMBIENT_PRESET_NAME
        ? 'Type a new preset name to save'
        : nameValidation.error
      : nameValidation.status === 'empty' ||
          nameValidation.status === 'case-conflict' ||
          nameValidation.status === 'too-long'
        ? nameValidation.error
        : isSameUnmodifiedPreset
          ? 'No unsaved changes'
          : nameValidation.status === 'existing'
            ? `Update "${nameValidation.existing.name}"`
            : `Save as "${nameValidation.name}"`

  return (
    <div className="mb-3" data-ambient-preset-toolbar>
      <div
        className={cn(
          'flex flex-wrap items-center gap-2 rounded-md border border-border-subtle bg-surface-1 px-3 py-2 transition-shadow',
          highlighted && 'ring-1 ring-accent',
        )}
      >
        <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
          Preset
        </span>

        <PopoverPrimitive.Root
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open)
            if (!open) setHighlightedIndex(-1)
          }}
        >
          <PopoverPrimitive.Anchor asChild>
            <div className="relative flex min-w-[200px] max-w-[300px] flex-1 items-center">
              <Input
                ref={inputRef}
                role="combobox"
                aria-label="Ambience preset"
                aria-expanded={menuOpen}
                aria-controls={listboxId}
                aria-autocomplete="list"
                value={inputValue}
                placeholder="Default or new preset name"
                onChange={(event) => setInputValue(event.target.value)}
                onKeyDown={handleInputKeyDown}
                className="h-8 pr-8 text-[13px]"
              />
              <button
                type="button"
                tabIndex={-1}
                aria-label={menuOpen ? 'Close preset list' : 'Open preset list'}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setMenuOpen((open) => !open)
                  inputRef.current?.focus()
                }}
                className="absolute right-1 flex size-6 items-center justify-center rounded text-text-tertiary transition-colors hover:bg-surface-3 hover:text-text-primary"
              >
                <ChevronDown
                  className={cn('size-3.5 transition-transform', menuOpen && 'rotate-180')}
                />
              </button>
            </div>
          </PopoverPrimitive.Anchor>

          <PopoverPrimitive.Portal>
            <PopoverPrimitive.Content
              align="start"
              sideOffset={4}
              onOpenAutoFocus={(event) => event.preventDefault()}
              className="z-50 w-[var(--radix-popover-trigger-width)] min-w-[200px] max-h-60 overflow-y-auto rounded-md border border-border bg-surface-2 p-1 shadow-lg outline-none"
            >
              <div id={listboxId} role="listbox" aria-label="Ambience presets">
                {options.map((option, index) => {
                  const isSelected = option.id === selectedPresetId
                  const isHighlighted = index === highlightedIndex
                  return (
                    <div key={option.id ?? 'default'}>
                      {index === 1 && <div className="my-1 h-px bg-border-subtle" />}
                      <button
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setHighlightedIndex(index)}
                        onClick={() => requestSelectOption(option)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] transition-colors',
                          isHighlighted || isSelected
                            ? 'bg-surface-3 text-text-primary'
                            : 'text-text-secondary hover:bg-surface-3 hover:text-text-primary',
                        )}
                      >
                        <Check
                          className={cn(
                            'size-3.5 shrink-0',
                            isSelected ? 'text-accent opacity-100' : 'opacity-0',
                          )}
                        />
                        <span className="min-w-0 flex-1 truncate">{option.name}</span>
                        {option.isDefault && (
                          <span className="shrink-0 text-[10px] uppercase tracking-[0.04em] text-text-tertiary">
                            Base
                          </span>
                        )}
                      </button>
                    </div>
                  )
                })}
              </div>
            </PopoverPrimitive.Content>
          </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>

        {isModified && selectedPreset && (
          <span
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning"
            title={`Unsaved edits to "${selectedPreset.name}"`}
          >
            <span className="size-1.5 rounded-full bg-warning" />
            Modified
          </span>
        )}

        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canSave}
          title={saveTitle}
          onClick={handleSaveClick}
        >
          <Save className="size-3.5" />
          Save
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!selectedPreset}
          title={
            selectedPreset ? `Delete preset "${selectedPreset.name}"` : 'Default cannot be deleted'
          }
          className="text-text-secondary hover:text-danger"
          onClick={() => setConfirmDeleteOpen(true)}
        >
          <Trash2 className="size-3.5" />
          Delete
        </Button>
      </div>

      {inlineError && <p className="mt-1 px-1 text-[11px] text-danger">{inlineError}</p>}

      {/* Confirm overwriting an existing preset */}
      <AlertDialog
        open={confirmOverwrite !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmOverwrite(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Update preset &ldquo;{confirmOverwrite?.name}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will overwrite the saved settings for &ldquo;{confirmOverwrite?.name}&rdquo; with
              the current ambient configuration.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmOverwrite}>Update Preset</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirm deleting the selected preset */}
      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete preset &ldquo;{selectedPreset?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the saved preset and returns this climate to Default. Ambient layers and
              audio files will not be deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleConfirmDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Protect unsaved preset edits when switching */}
      <AlertDialog
        open={pendingSwitch !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSwitch(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Unsaved changes in &ldquo;{selectedPreset?.name}&rdquo;
            </AlertDialogTitle>
            <AlertDialogDescription>
              Switching to &ldquo;{pendingSwitch?.name}&rdquo; will discard your unsaved edits to
              &ldquo;{selectedPreset?.name}&rdquo;.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleDiscardAndSwitch}>
              Discard Changes
            </AlertDialogAction>
            <AlertDialogAction onClick={handleSaveAndSwitch}>Save &amp; Switch</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
