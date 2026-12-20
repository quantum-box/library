import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@tachyon-sdk/native-ui'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { t } from '../i18n'
import { SidebarGuideLinks } from './SidebarGuideLinks'

const meta = {
  title: 'Navigation/Sidebar/Account menu',
  component: SidebarGuideLinks,
} satisfies Meta<typeof SidebarGuideLinks>

export default meta
type Story = StoryObj<typeof meta>

export const Guides: Story = {
  render: () => (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>{t('account.openMenu')}</DropdownMenuTrigger>
      <DropdownMenuContent className="w-56">
        <SidebarGuideLinks />
      </DropdownMenuContent>
    </DropdownMenu>
  ),
}
