import { useCallback, useSyncExternalStore } from 'react'
import { useI18n } from '../../i18n'

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

export function VideoPlaybackSpeed({ video }: { video: HTMLVideoElement }) {
  const { t, formatCount } = useI18n()
  const subscribe = useCallback((notify: () => void) => {
    video.addEventListener('ratechange', notify)
    return () => video.removeEventListener('ratechange', notify)
  }, [video])
  const playbackRate = useSyncExternalStore(subscribe, () => video.playbackRate)
  const rates = PLAYBACK_RATES.includes(playbackRate)
    ? PLAYBACK_RATES
    : [...PLAYBACK_RATES, playbackRate].sort((a, b) => a - b)
  const label = t('editor.videoPlaybackSpeed')

  return (
    <div className="library-video-speed" role="group" aria-label={label}>
      <span aria-hidden="true">{label}</span>
      <div className="library-video-speed-options">
        {rates.map((rate) => (
          <button
            key={rate}
            type="button"
            aria-pressed={rate === playbackRate}
            onClick={() => {
              video.defaultPlaybackRate = rate
              video.playbackRate = rate
            }}
          >
            {t('editor.videoPlaybackRate', { rate: formatCount(rate) })}
          </button>
        ))}
      </div>
    </div>
  )
}
