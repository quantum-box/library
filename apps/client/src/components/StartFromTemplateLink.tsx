import { Link } from '@tanstack/react-router'
import { Button } from '@tachyon-sdk/native-ui'
import { LayoutTemplate } from 'lucide-react'
import { useI18n } from '../i18n'

/** The second way out of an empty state, next to creating one repository. */
export function StartFromTemplateLink({ size }: { size?: 'sm' }) {
  const { t } = useI18n()
  return (
    <Button size={size} asChild>
      <Link to="/t" search={{}}>
        <LayoutTemplate aria-hidden="true" />
        {t('repoTemplates.startFrom')}
      </Link>
    </Button>
  )
}
