import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { ja } from '../../i18n/messages/ja'
import type { NotebookContents } from '../../lib/notebook'
import { hasCellChanges, initialCells } from '../notebook/draft'
import LocalFilePreview from './LocalFilePreview'

const notebook: NotebookContents = {
  language: 'python',
  cells: [
    { cell_type: 'markdown', source: [
      '# 計算結果を予想する',
      '先に答えを予想してから、計算結果と比べてみましょう。',
      '<details>\n<summary>進め方と、結果が予想と違ったときの確認方法</summary>',
      '- 最初は入力を変えずに実行します。\n- 次に `values` の要素をひとつ変えて再実行します。',
      '<details><summary>ヒント</summary>値の**合計**に注目しましょう。</details>',
      '</details>',
    ].join('\n\n') },
    { cell_type: 'code', source: 'values = [3, 5, 8]\nsum(values)', execution_count: 1,
      outputs: { outputs: [{ kind: 'text', value: '16' }], failed: false, truncated: false, unsupported: false } },
  ],
}

function LocalNotebook() {
  const [cells, update] = useState(() => initialCells(notebook))
  return (
    <LocalFilePreview preview={null}
      note={{ path: 'lesson.ipynb', revision: '1', root: 'files', handle: 'example', notebook }}
      editor={{ cells, update, dirty: hasCellChanges(cells, notebook.cells.length),
        locked: false, saving: false, error: null, save: async () => false }} />
  )
}

const meta = {
  title: 'Library/Local/Notebook',
  component: LocalNotebook,
  globals: { locale: 'ja' },
} satisfies Meta<typeof LocalNotebook>
export default meta

export const NestedDetails: StoryObj<typeof meta> = {
  name: 'ノートブックの折りたたみ',
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    // LocalizedStory remounts the reader when the Japanese catalog loads.
    await page.findByRole('button', { name: ja['common.saved'] }, { timeout: 15000 })
    await expect(page.getByText('ヒント')).not.toBeVisible()
    await userEvent.click(page.getByText(/進め方と、結果/))
    await expect(page.getByText('ヒント')).toBeVisible()
    await userEvent.click(page.getByText('ヒント'))
    await expect(page.getByText('合計')).toBeVisible()
    await userEvent.dblClick(page.getByText('ヒント'))
    await expect(page.queryByRole('textbox')).toBeNull()
    await expect(page.getByRole('button', { name: ja['common.saved'] })).toBeDisabled()
    await expect(page.getByText('16')).toBeVisible()
  },
}
