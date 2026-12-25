import { AuthLayout } from '@/components/auth-layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslation } from '@/lib/i18n/useTranslation'
import { useState, type FormEvent } from 'react'

/** The authenticator app step that follows an accepted password. */
export function MfaForm({
	onSubmit,
	onBack,
}: {
	onSubmit: (code: string) => Promise<void>
	onBack: () => void
}) {
	const { t } = useTranslation()
	const [code, setCode] = useState('')
	const [submitting, setSubmitting] = useState(false)

	const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (code.length !== 6) return

		setSubmitting(true)
		await onSubmit(code)
		setSubmitting(false)
	}

	return (
		<AuthLayout
			title={t.auth.signIn.mfa.title}
			description={t.auth.signIn.mfa.description}
		>
			<form
				onSubmit={(event) => void handleSubmit(event)}
				className='space-y-6 w-full max-w-[350px]'
			>
				<div className='space-y-2'>
					<Label htmlFor='mfa-code' className='text-foreground'>
						{t.auth.signIn.mfa.codeLabel}
					</Label>
					<Input
						id='mfa-code'
						autoComplete='one-time-code'
						inputMode='numeric'
						autoFocus
						value={code}
						onChange={(event) =>
							setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
						}
						disabled={submitting}
						className='bg-background border-input'
					/>
				</div>
				<div className='space-y-2'>
					<Button
						type='submit'
						className='w-full'
						disabled={submitting || code.length !== 6}
					>
						{submitting
							? t.auth.signIn.mfa.submitting
							: t.auth.signIn.mfa.submit}
					</Button>
					<Button
						type='button'
						variant='ghost'
						className='w-full'
						disabled={submitting}
						onClick={onBack}
					>
						{t.auth.signIn.mfa.back}
					</Button>
				</div>
			</form>
		</AuthLayout>
	)
}
