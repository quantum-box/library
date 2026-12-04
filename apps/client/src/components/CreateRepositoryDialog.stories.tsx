import type { Meta, StoryObj } from '@storybook/react-vite'
import { Button } from '@tachyon-sdk/native-ui'
import { useState, type ComponentProps } from 'react'
import { expect, fn, userEvent, within } from 'storybook/test'
import { useI18n } from '../i18n'
import { ja } from '../i18n/messages/ja'
import { CreateRepositoryDialog } from './CreateRepositoryDialog'

type DialogProps = ComponentProps<typeof CreateRepositoryDialog>

function PreviewDialog(props: DialogProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(props.open)

  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        {t('sidebar.repositories.create')}
      </Button>
      <CreateRepositoryDialog
        {...props}
        open={open}
        onClose={() => {
          setOpen(false)
          props.onClose()
        }}
      />
    </>
  )
}

const meta = {
  title: 'Library/Repository backends/Create repository',
  component: CreateRepositoryDialog,
  render: (args) => <PreviewDialog {...args} />,
  globals: { locale: 'ja' },
  parameters: { layout: 'fullscreen', controls: { disable: true } },
  args: {
    open: true,
    organizations: [{ id: 'demo-org', label: 'demo', platformTenantId: 'demo-platform' }],
    defaultOrganizationId: 'demo-org',
    onClose: fn(),
    onCreate: fn<DialogProps['onCreate']>((organizationId, name, username) => ({
      id: `${organizationId}/${username}`,
      label: name,
      operatorId: organizationId,
      orgUsername: 'demo',
      repoUsername: username,
    })),
  },
} satisfies Meta<typeof CreateRepositoryDialog>

export default meta
type Story = StoryObj<typeof meta>

export const BackendChoices: Story = {
  name: 'バックエンドの選択',
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    const backend = await page.findByRole('combobox', { name: ja['repoBackend.label'] })
    await expect(backend).toHaveTextContent(ja['repoBackend.DATABASE'])
    await expect(page.getByRole('link', { name: ja['sidebar.footer.userGuide'] }))
      .toHaveAttribute('href', expect.stringMatching(/\/repository-backends$/))
  },
}

export const DataPlatformForm: Story = {
  name: 'Data Platform の作成フォーム',
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = await page.findByRole('dialog')
    const form = within(dialog)
    await userEvent.type(form.getByRole('textbox', { name: ja['createRepo.nameLabel'] }), 'Product Catalogue')
    await userEvent.click(form.getByRole('combobox', { name: ja['repoBackend.label'] }))
    await userEvent.click(await page.findByRole('option', { name: ja['repoBackend.DATA_PLATFORM'] }))
    const submit = form.getByRole('button', { name: ja['sidebar.repositories.create'] })
    await expect(submit).toBeDisabled()
    await userEvent.type(form.getByLabelText(ja['repoBackend.dataset'], { exact: true }), 'ds_products')
    await userEvent.type(form.getByLabelText(ja['repoBackend.version'], { exact: true }), 'dsv_20261203')
    await expect(submit).toBeEnabled()
  },
}
