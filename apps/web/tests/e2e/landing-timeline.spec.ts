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
		await expect(page.locator('.lp-next a')).toHaveAttribute(
			'href',
			'/scenarios/?boats=2&shows=2&asOf=2026-07-03',
		)
		if (width === 1440) {
			await page.getByRole('link', { name: 'English' }).click()
			await expect(record).toContainText('Guest limit for Jul 24')
			await expect(record).toContainText('36 guests')
			await page.locator('.lp-next a').click()
			await expect(page.locator('.lp-plan-output')).toContainText('36 guests')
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
	await expect(
		demo.getByRole('link', { name: 'Explore the schedule history' }),
	).toHaveAttribute(
		'href',
		'/en/history/?event=2026-07-24&asOf=2026-07-06#experience',
	)
	await demo.getByRole('link', { name: /Add one session/ }).click()
	await expect(page.locator('.lp-plan-output')).toContainText('48 guests')
	await expect(page).toHaveURL(
		/\/en\/scenarios\/\?boats=2&shows=3&asOf=2026-07-06#experience$/,
	)
	await page.getByRole('button', { name: /As of Jul 3/ }).click()
	await expect(page.locator('.lp-plan-output')).toContainText('36 guests')
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth),
	).toBeLessThanOrEqual(320)
})

test('a dated branch uses the same schedule for edits and every AI proposal', async ({
	page,
}, info) => {
	await page.setViewportSize({ width: 1049, height: 1031 })
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await page.goto('/')
	await page.getByRole('button', { name: '時間を戻して試す' }).click()
	const branch = page
		.locator('#timeline')
		.getByRole('link', { name: /船を1便増やす/ })
	await branch.click()
	await expect(page).toHaveURL(
		/\/scenarios\/\?boats=3&shows=2&asOf=2026-07-03#experience$/,
	)
	const output = page.locator('.lp-plan-output')
	await expect(output).toContainText('54人')
	await expect(output).toContainText('6人不足')
	await expect(output).toContainText('100,000円')
	await page.screenshot({ path: info.outputPath('earlier-branch.png') })
	await page.goBack()
	await expect(
		page.getByRole('button', { name: /7月3日時点/ }),
	).toHaveAttribute('aria-pressed', 'true')
	await expect(branch).toContainText('54人')
	await branch.click()
	await page.getByRole('button', { name: '4便', exact: true }).click()
	await expect(output).toContainText('20,000円超過')
	await page.getByRole('button', { name: /船を1便増やす/ }).click()
	await expect(output).toContainText('54人')
	await output.getByRole('link').click()
	await expect(page).toHaveURL(
		/\/ai\/\?boats=3&shows=2&asOf=2026-07-03#experience$/,
	)
	await expect(page.locator('.lp-trip-heading')).toContainText('1便18席')
	const panel = page.locator('#lp-review-pane')
	await expect(panel).toContainText('54人')
	await expect(page.locator('.lp-proposals [data-ok=true]')).toHaveCount(0)
	await page.getByRole('button', { name: /B案/ }).click()
	await panel.getByRole('textbox').fill('増便を検討')
	await expect(panel.getByRole('button', { name: '採用を試す' })).toBeDisabled()
	await page.getByRole('link', { name: 'この案を調整する' }).click()
	await expect(output).toContainText('54人')
	await page.getByRole('button', { name: /7月6日時点/ }).click()
	await expect(output).toContainText('60人')
	await expect(output).toContainText('80,000円')
	await output.getByRole('link').click()
	await expect(panel).toContainText('両方の条件を満たしています')
	await expect(page.locator('.lp-trip-heading')).toContainText('1便24席')
	await panel.getByRole('textbox').fill('同じ増便案で予算内に収まる')
	await expect(panel.getByRole('button', { name: '採用を試す' })).toBeEnabled()
})
