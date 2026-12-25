import { DropdownMenuItem } from '@tachyon-sdk/native-ui'
import { BookOpen, Plug } from 'lucide-react'
import { useI18n } from '../i18n'
import { handleExternalLinkClick } from '../lib/desktop/openExternalUrl'
import { libraryMcpGuideUrl, libraryUserGuideUrl } from '../lib/libraryLinks'

const guideLinks = [
  { labelKey: 'sidebar.footer.userGuide', href: libraryUserGuideUrl, icon: BookOpen },
  { labelKey: 'sidebar.footer.mcpGuide', href: libraryMcpGuideUrl, icon: Plug },
] as const

export function SidebarGuideLinks() {
  const { t } = useI18n()

  return guideLinks.map(({ labelKey, href, icon: Icon }) => (
    <DropdownMenuItem asChild key={labelKey}>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={handleExternalLinkClick}
      >
        <Icon aria-hidden="true" />
        {t(labelKey)}
      </a>
    </DropdownMenuItem>
  ))
}
