import '@fontsource-variable/inter'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Map } from 'lucide-react'
import { toast } from 'sonner'
import { Sidebar } from '@/components/Sidebar'
import { CampaignView } from '@/components/CampaignView'
import { NowPlayingBar } from '@/components/NowPlayingBar'
import { EmptyState } from '@/components/EmptyState'
import { Soundboard } from '@/components/Soundboard'
import { useCampaignStore } from '@/store/campaignStore'
import { useRemoteSync } from '@/hooks/useRemoteSync'
import { useAmbientSync } from '@/hooks/useAmbientSync'
import {
  createNavigationRequest,
  isCampaignSearchShortcut,
  type CampaignSearchResult,
  type ClimateNavigationRequest,
  type SoundboardNavigationRequest,
} from '@/lib/campaignSearch'
import {
  checkCampaignMediaOnActivate,
  collectCampaignLocalAudioRefs,
  probeUnprobedCampaignMedia,
} from '@/lib/mediaAvailability'

function App(): React.JSX.Element {
  const { isLoaded, activeCampaignId, loadCampaigns, getActiveCampaign } = useCampaignStore()
  const activeCampaign = getActiveCampaign()

  // Scope climate selection and search navigation to the currently active
  // campaign so switching campaigns resets detail view cleanly without
  // synchronous setState inside effects.
  const [climateSelection, setClimateSelection] = useState<{
    campaignId: string | null
    climateId: string | null
    navigation: ClimateNavigationRequest | null
  }>({
    campaignId: activeCampaignId,
    climateId: null,
    navigation: null,
  })
  const [soundboardSelection, setSoundboardSelection] = useState<{
    campaignId: string | null
    navigation: SoundboardNavigationRequest | null
  }>({
    campaignId: activeCampaignId,
    navigation: null,
  })
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchFocusRequestId, setSearchFocusRequestId] = useState(0)
  const navRequestSeqRef = useRef(0)
  const activatedCampaignIdRef = useRef<string | null>(null)

  const selectedClimateId =
    climateSelection.campaignId === activeCampaignId ? climateSelection.climateId : null
  const climateNavigation =
    climateSelection.campaignId === activeCampaignId ? climateSelection.navigation : null
  const soundboardNavigation =
    soundboardSelection.campaignId === activeCampaignId ? soundboardSelection.navigation : null

  const localAudioSignature = useMemo(() => {
    if (!activeCampaign) return ''
    return collectCampaignLocalAudioRefs(activeCampaign)
      .map((ref) => `${ref.id}\0${ref.localFilePath}`)
      .join('\n')
  }, [activeCampaign])

  useEffect(() => {
    void loadCampaigns().then((result) => {
      if (result?.error) {
        toast.error(result.error)
      } else if (result?.warning) {
        toast.warning(result.warning)
      }
    })
  }, [loadCampaigns])

  // Warm the YouTube IFrame API in the background so the first YT track isn't
  // blocked on a cold 10s script download during play.
  useEffect(() => {
    void import('@/audio/youtube-api').then(({ loadYouTubeAPI }) => {
      void loadYouTubeAPI().catch(() => {
        // Offline / blocked — playback will retry and surface the error.
      })
    })
  }, [])

  // Ctrl+F (or Cmd+F on macOS) opens and focuses active-campaign search.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (!isCampaignSearchShortcut(event)) return
      if (!useCampaignStore.getState().activeCampaignId) return
      event.preventDefault()
      setSearchOpen(true)
      setSearchFocusRequestId((current) => current + 1)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  useRemoteSync()
  useAmbientSync()

  // Unified, non-blocking campaign audio check lifecycle:
  // - On initial load / campaign switch: runs one deduplicated pass covering
  //   both unprobed local assets and previously unavailable assets (Task 008-C-R1).
  // - On local asset additions/relinks/relocations in the same campaign: probes
  //   only newly unprobed assets without re-probing already-healthy files.
  useEffect(() => {
    if (!isLoaded || !activeCampaignId) {
      activatedCampaignIdRef.current = null
      return
    }

    const controller = new AbortController()
    const needsActivationCheck = activatedCampaignIdRef.current !== activeCampaignId

    if (needsActivationCheck) {
      void checkCampaignMediaOnActivate(activeCampaignId, { signal: controller.signal }).then(
        (result) => {
          if (!controller.signal.aborted && !result.cancelled && !result.superseded) {
            activatedCampaignIdRef.current = activeCampaignId
          }
        },
      )
    } else {
      void probeUnprobedCampaignMedia(activeCampaignId, { signal: controller.signal })
    }

    return () => {
      controller.abort()
    }
  }, [isLoaded, activeCampaignId, localAudioSignature])

  function handleSelectClimate(climateId: string | null): void {
    setClimateSelection({
      campaignId: activeCampaignId,
      climateId,
      navigation: null,
    })
  }

  function handleSelectSearchResult(result: CampaignSearchResult): void {
    if (!activeCampaignId) return
    const nextRequestId = ++navRequestSeqRef.current
    const navigation = createNavigationRequest(nextRequestId, result)
    if (navigation.kind === 'climate') {
      setClimateSelection({
        campaignId: activeCampaignId,
        climateId: navigation.request.climateId,
        navigation: navigation.request,
      })
      return
    }
    setSoundboardSelection({
      campaignId: activeCampaignId,
      navigation: navigation.request,
    })
  }

  if (!isLoaded) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background">
        <Loader2 className="size-8 animate-spin text-text-tertiary" />
      </div>
    )
  }

  return (
    <div className="flex h-screen bg-background">
      <Sidebar
        searchOpen={searchOpen}
        onSearchOpenChange={setSearchOpen}
        searchFocusRequestId={searchFocusRequestId}
        onSelectSearchResult={handleSelectSearchResult}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <main className="flex min-h-0 flex-1 overflow-y-auto">
          {activeCampaign ? (
            <CampaignView
              campaign={activeCampaign}
              selectedClimateId={selectedClimateId}
              onSelectClimate={handleSelectClimate}
              climateNavigation={climateNavigation}
            />
          ) : (
            <EmptyState
              icon={Map}
              title="No campaign selected"
              description="Select a campaign from the sidebar or create a new one."
            />
          )}
        </main>
        {activeCampaign && (
          <Soundboard campaign={activeCampaign} navigationRequest={soundboardNavigation} />
        )}
        <NowPlayingBar />
      </div>
    </div>
  )
}

export default App
