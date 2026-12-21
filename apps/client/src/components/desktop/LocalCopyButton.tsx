import { Button } from '@tachyon-sdk/native-ui'
import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'

export function LocalCopyButton({ value, path }: { value: string; path?: boolean }) {
  const { t } = useI18n()
  const [status, setStatus] = useState<'copied' | 'failed'>()
  useEffect(() => {
    if (!status) return
    const id = window.setTimeout(() => setStatus(undefined), 2200)
    return () => window.clearTimeout(id)
  }, [status])
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }
  return (
    <Button type="button" variant="ghost" size="sm" className="shrink-0 text-xs text-muted-foreground" onClick={copy}>
      {status === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      <span aria-live="polite">{t(status === 'copied' ? 'common.copied' : status === 'failed' ? 'local.copyFailed' : path ? 'local.copyPath' : 'common.copy')}</span>
    </Button>
  )
}
