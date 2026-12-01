import { useRef, useState } from 'react'
import { RotateCcw, Volume1, Volume2, VolumeX } from 'lucide-react'
import { getOutputMeterAnalysers } from '@/audio/audioContext'
import { AudioLevelMeter } from '@/components/AudioLevelMeter'
import { Button } from '@/components/ui/button'
import { WheelSlider } from '@/components/WheelSlider'
import { DEFAULTS } from '@/lib/constants'
import { useAudioStore } from '@/store/audioStore'
import { SidebarSection } from './SidebarSection'

interface MixerRowProps {
  label: string
  value: number
  ducking?: boolean
  onChange: (value: number) => void
}

function MixerRow({ label, value, ducking = false, onChange }: MixerRowProps): React.JSX.Element {
  return (
    <div className="grid grid-cols-[72px_1fr_34px] items-center gap-2">
      <span className="flex items-center gap-1.5 text-[12px] text-text-secondary">
        <span>{label}</span>
        {ducking && (
          <span
            className="flex size-3.5 shrink-0 items-center justify-center rounded bg-amber-400/15 text-[9px] font-bold text-amber-300"
            aria-label={`${label} ducking active`}
            title="Background ducking active"
          >
            D
          </span>
        )}
      </span>
      <WheelSlider
        value={[value]}
        min={0}
        max={100}
        step={1}
        onValueChange={([next]) => onChange(next)}
        aria-label={`${label} volume`}
      />
      <span className="text-right text-[11px] tabular-nums text-text-tertiary">{value}%</span>
    </div>
  )
}

/**
 * Global four-channel audio mixer (Master, Music, Ambient, SFX) with live
 * stereo output peak meters. Adjusts live output without modifying campaign defaults.
 * Adapted from Elettrico's general-controls-and-mixer contribution.
 */
export function AudioMixer(): React.JSX.Element {
  const [open, setOpen] = useState(() => localStorage.getItem('ambora:mixer-open') !== 'false')
  const {
    volume,
    musicVolume,
    ambientVolume,
    sfxVolume,
    isMusicDucking,
    isAmbientDucking,
    setVolume,
    setMusicVolume,
    setAmbientVolume,
    setSfxVolume,
    resetMixerVolumes,
  } = useAudioStore()
  const previousMaster = useRef<number>(DEFAULTS.volume)
  const VolumeIcon = volume === 0 ? VolumeX : volume <= 50 ? Volume1 : Volume2
  const hasBusTrim = musicVolume !== 100 || ambientVolume !== 100 || sfxVolume !== 100

  function toggle(): void {
    setOpen((current) => {
      localStorage.setItem('ambora:mixer-open', String(!current))
      return !current
    })
  }

  function toggleMasterMute(): void {
    if (volume > 0) {
      previousMaster.current = volume
      setVolume(0)
    } else {
      setVolume(previousMaster.current || DEFAULTS.volume)
    }
  }

  return (
    <SidebarSection
      title="Mixer"
      open={open}
      onToggle={toggle}
      className="border-t border-border-subtle"
      contentClassName="gap-3 px-5 pb-4"
    >
      <div className="grid grid-cols-[72px_1fr_34px] items-center gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={toggleMasterMute}
            aria-label={volume === 0 ? 'Unmute master' : 'Mute master'}
          >
            <VolumeIcon className="size-3.5 text-text-secondary" />
          </Button>
          <span className="text-[12px] text-text-primary">Master</span>
        </div>
        <WheelSlider
          value={[volume]}
          min={0}
          max={100}
          step={1}
          onValueChange={([next]) => setVolume(next)}
          aria-label="Master volume"
        />
        <span className="text-right text-[11px] tabular-nums text-text-tertiary">{volume}%</span>
      </div>
      <div className="grid grid-cols-[72px_1fr_34px] items-center gap-2">
        <span className="text-[12px] text-text-secondary">Output</span>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <span className="w-2 text-[10px] font-medium text-text-tertiary">L</span>
            <AudioLevelMeter label="Master left" analyser={() => getOutputMeterAnalysers().left} />
          </div>
          <div className="flex items-center gap-2">
            <span className="w-2 text-[10px] font-medium text-text-tertiary">R</span>
            <AudioLevelMeter
              label="Master right"
              analyser={() => getOutputMeterAnalysers().right}
            />
          </div>
        </div>
      </div>
      <MixerRow
        label="Music"
        value={musicVolume}
        ducking={isMusicDucking}
        onChange={setMusicVolume}
      />
      <MixerRow
        label="Ambient"
        value={ambientVolume}
        ducking={isAmbientDucking}
        onChange={setAmbientVolume}
      />
      <MixerRow label="SFX" value={sfxVolume} onChange={setSfxVolume} />
      {hasBusTrim && (
        <Button
          variant="ghost"
          size="xs"
          className="h-7 justify-start gap-1.5 px-1 text-[11px] text-text-tertiary hover:text-text-secondary"
          onClick={resetMixerVolumes}
          title="Reset Music, Ambient, and SFX bus sliders to 100%"
        >
          <RotateCcw className="size-3" />
          Reset bus levels
        </Button>
      )}
    </SidebarSection>
  )
}
