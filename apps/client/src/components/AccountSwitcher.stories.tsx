import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, Button } from '@tachyon-sdk/native-ui'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import type { AuthAccount } from '../lib/auth'
import { AccountSwitchItems, AddAccountDialog } from './AccountSwitcher'

const accounts: AuthAccount[] = [
  { userId: 'us_work', email: 'yuki@company.example', username: 'yuki', active: true },
  { userId: 'us_personal', email: 'yuki@personal.example', username: 'yuki-home', active: false },
]

function AccountMenuStory({ onSwitch, onAdd }: { onSwitch: (userId: string) => void; onAdd: () => void }) {
  return (
    <div className="flex min-h-80 items-start bg-background p-6 text-foreground">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary">yuki@company.example</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <AccountSwitchItems accounts={accounts} onSwitch={onSwitch} onAdd={onAdd} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const meta = {
  title: 'Library/AccountSwitcher',
  component: AccountMenuStory,
  globals: { locale: 'ja' },
  args: { onSwitch: fn(), onAdd: fn() },
} satisfies Meta<typeof AccountMenuStory>

export default meta
type Story = StoryObj<typeof meta>

export const AccountMenu: Story = {
  name: 'アカウントの切り替え',
}

export const AddAccount: Story = {
  name: 'アカウントを追加',
  render: () => (
    <AddAccountDialog open onOpenChange={() => undefined} onSignedIn={() => undefined} />
  ),
}
