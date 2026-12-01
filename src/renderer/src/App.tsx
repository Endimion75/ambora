import '@fontsource-variable/inter'
import { useEffect } from 'react'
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
import { revalidateUnavailableCampaignMedia } from '@/lib/mediaAvailability'

function App(): React.JSX.Element {
  const { isLoaded, activeCampaignId, loadCampaigns, getActiveCampaign } = useCampaignStore()
  const activeCampaign = getActiveCampaign()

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

  useRemoteSync()
  useAmbientSync()

  // Revalidate previously unavailable local audio assets when switching to a
  // campaign so restored folders or reconnected drives clear stale warnings
  // without re-probing already-healthy assets or interrupting live playback.
  useEffect(() => {
    if (!isLoaded || !activeCampaignId) return
    void revalidateUnavailableCampaignMedia(activeCampaignId)
  }, [isLoaded, activeCampaignId])

  if (!isLoaded) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background">
        <Loader2 className="size-8 animate-spin text-text-tertiary" />
      </div>
    )
  }

  return (
    <div className="flex h-screen bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <main className="flex min-h-0 flex-1 overflow-y-auto">
          {activeCampaign ? (
            <CampaignView campaign={activeCampaign} />
          ) : (
            <EmptyState
              icon={Map}
              title="No campaign selected"
              description="Select a campaign from the sidebar or create a new one."
            />
          )}
        </main>
        {activeCampaign && <Soundboard campaign={activeCampaign} />}
        <NowPlayingBar />
      </div>
    </div>
  )
}

export default App
