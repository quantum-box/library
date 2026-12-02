import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { PageTitle } from './PageTitle'

function WrappedTitleStory() {
  const [title, setTitle] = useState('公開に向けた準備と確認事項をまとめたデータの名前')

  return (
    <div className="w-full max-w-sm bg-background p-6 text-foreground">
      <PageTitle value={title} onCommit={setTitle} autoFocus />
    </div>
  )
}

const meta = {
  title: 'Library/PageTitle',
  component: WrappedTitleStory,
  globals: { locale: 'ja' },
} satisfies Meta<typeof WrappedTitleStory>

export default meta
type Story = StoryObj<typeof meta>

export const WrappedName: Story = {
  name: '折り返した名前の編集',
}
