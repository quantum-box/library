import { Sidebar, SidebarFooter } from '@tachyon-sdk/native-ui'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { SidebarGuideLinks } from './SidebarGuideLinks'

const meta = {
  title: 'Navigation/Sidebar/Footer',
  component: SidebarGuideLinks,
} satisfies Meta<typeof SidebarGuideLinks>

export default meta
type Story = StoryObj<typeof meta>

export const Desktop: Story = {
  render: (args) => (
    <Sidebar className="p-1.5">
      <SidebarFooter className="pt-2">
        <SidebarGuideLinks {...args} />
      </SidebarFooter>
    </Sidebar>
  ),
}

export const Mobile: Story = {
  args: { mobile: true },
  render: (args) => (
    <div className="w-72 rounded-md border border-border bg-surface p-2">
      <SidebarGuideLinks {...args} />
    </div>
  ),
}
