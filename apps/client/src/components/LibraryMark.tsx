import libraryAppIconDark from '../assets/brand/library-logo/app-icon-dark.svg'
import libraryAppIcon from '../assets/brand/library-logo/app-icon.svg'

/** The compact Library mark; the navy planet of the light version vanishes on dark surfaces. */
export function LibraryMark({ alt = '', className = '' }: { alt?: string; className?: string }) {
  return (
    <>
      <img src={libraryAppIcon} alt={alt} className={`${className} dark:hidden`} />
      <img src={libraryAppIconDark} alt={alt} className={`${className} hidden dark:block`} />
    </>
  )
}
