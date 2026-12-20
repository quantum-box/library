import { expect, test } from '@playwright/test'

for (const width of [390, 1049, 1440]) {
	test(`rewinds both plans without changing the event at ${width}px`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: width === 1049 ? 1031 : 900 })
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await page.goto('/')
		await expect(page.getByRole('heading', { level: 1 })).toContainText(
			'あの日の記録から、いくつもの未来へ。',
		)
		await page.evaluate(() => document.fonts.ready)
		const demo = page.getByRole('region', { name: '60人を招くには？' })
		const before = demo.getByRole('button', { name: /7月3日時点/ })
		const after = demo.getByRole('button', { name: /7月6日時点/ })
		const plans = demo.locator('#time-plans')
		await expect(after).toHaveAttribute('aria-pressed', 'true')
		await expect(plans).toContainText('船72席・観測枠60人60人目標達成')
		await expect(plans).toContainText('船48席・観測枠90人48人12人不足')
		if (width >= 1049) await expect(plans).toBeInViewport({ ratio: 1 })
		await page.screenshot({ path: info.outputPath('home.png') })

		await page.getByRole('button', { name: '時間を戻して試す' }).click()
		await expect(before).toBeFocused()
		await expect(before).toHaveAttribute('aria-pressed', 'true')
		await expect(after).toHaveAttribute('aria-pressed', 'false')
		await expect(plans).toBeInViewport({ ratio: 1 })
		await expect(plans).toContainText('船54席・観測枠60人54人6人不足')
		await expect(plans).toContainText('船36席・観測枠90人36人24人不足')
		await expect(demo).toContainText('7月24日')
		const history = demo.getByRole('link', { name: '時刻表の履歴を見る' })
		await expect(history).toHaveAttribute(
			'href',
			'/history/?event=2026-07-24&asOf=2026-07-03#experience',
		)
		await demo.screenshot({ path: info.outputPath('earlier.png') })

		await after.press('Enter')
		await expect(plans).toContainText('60人目標達成')
		await expect(demo).toContainText('7月24日')
		await demo.screenshot({ path: info.outputPath('later.png') })
		await before.press('Space')
		await expect(plans).toContainText('54人6人不足')
		await page.getByRole('button', { name: '時間を進めて試す' }).click()
		await expect(after).toHaveAttribute('aria-pressed', 'true')
		await expect(plans).toContainText('60人目標達成')
		await expect(
			page.locator('#try').getByRole('combobox', { name: /夏の星空観測会/ }),
		).toHaveValue('24')
		await history.click()
		await expect(page).toHaveURL(
			/\/history\/\?event=2026-07-24&asOf=2026-07-06#experience$/,
		)
		await expect(
			page.getByRole('heading', { name: '変わった日と、わかった日。' }),
		).toBeVisible()
		const record = page.locator('.lp-archive-record')
		await expect(record).toContainText('7月24日の定員')
		await expect(record).toContainText('48人')
		const cutoff = page.getByRole('group', { name: 'この日までの承認を反映' })
		await cutoff.getByRole('button', { name: '7月3日' }).click()
		await expect(record).toContainText('36人')
		await expect(record).toContainText('第1版')
		await page.reload()
		await expect(record).toContainText('7月24日の定員')
		await expect(record).toContainText('36人')
		if (width === 1440) {
			await page.getByRole('link', { name: 'English' }).click()
			await expect(record).toContainText('Guest limit for Jul 24')
			await expect(record).toContainText('36 guests')
		}
	})
}

test('the English timeline works at phone width', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 720 })
	await page.goto('/en/')
	const demo = page.getByRole('region', { name: 'Can all 60 attend?' })
	await page.getByRole('button', { name: 'Rewind time' }).click()
	await expect(demo).toContainText('54 guests')
	await expect(demo).toContainText('36 guests')
	await demo.getByRole('button', { name: /As of Jul 6/ }).click()
	await expect(demo).toContainText('60 guests')
	await expect(demo).toContainText('48 guests')
	await expect(demo.getByRole('link')).toHaveAttribute(
		'href',
		'/en/history/?event=2026-07-24&asOf=2026-07-06#experience',
	)
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth),
	).toBeLessThanOrEqual(320)
})
