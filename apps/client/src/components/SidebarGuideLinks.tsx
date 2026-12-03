import { SidebarItem, SidebarItemLabel } from '@tachyon-sdk/native-ui'
import { BookOpen, Plug } from 'lucide-react'
import { useI18n } from '../i18n'
import { handleExternalLinkClick } from '../lib/desktop/openExternalUrl'
import { libraryMcpGuideUrl, libraryUserGuideUrl } from '../lib/libraryLinks'

const guideLinks = [
  { labelKey: 'sidebar.footer.userGuide', href: libraryUserGuideUrl, icon: BookOpen },
  { labelKey: 'sidebar.footer.mcpGuide', href: libraryMcpGuideUrl, icon: Plug },
] as const

export function SidebarGuideLinks({ mobile = false }: { mobile?: boolean }) {
  const { t } = useI18n()

  return (
    <div className="flex flex-col gap-0.5">
      {guideLinks.map(({ labelKey, href, icon: Icon }) => {
        const label = t(labelKey)
        return (
          <SidebarItem asChild key={labelKey} className={mobile ? 'h-10' : 'h-7 px-1.5 text-xs [&_svg]:size-3.5'}>
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={label}
              onClick={handleExternalLinkClick}
            >
              <Icon aria-hidden="true" />
              <SidebarItemLabel>{label}</SidebarItemLabel>
            </a>
          </SidebarItem>
        )
      })}
    </div>
  )
}
