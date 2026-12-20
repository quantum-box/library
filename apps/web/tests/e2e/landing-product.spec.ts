import { expect, test } from '@playwright/test'

for (const width of [390, 1049, 1440]) {
	test(`a page and its table row share values at ${width}px`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: width === 1049 ? 1031 : 900 })
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await page.goto('/')
		await expect(page.getByRole('heading', { level: 1 })).toContainText(
			'文書と表が',
		)
		await page.evaluate(() => document.fonts.ready)
		await page.screenshot({ path: info.outputPath('home.png') })
		await page.getByRole('link', { name: 'デモを試す' }).click()
		await expect(page).toHaveURL(/#try$/)
		const demo = page.locator('#try')
		const note = demo.getByRole('article')
		const table = demo.getByRole('table')
		const event = table.getByRole('row', { name: /夏の星空観測会/ })
		const ferry = table.getByRole('row', { name: /定期船の時刻表/ })
		const reset = demo.getByRole('button', { name: 'リセット' })
		await expect(reset).toBeDisabled()
		await expect(note).toHaveAccessibleName('夏の星空観測会')
		await expect(event.getByRole('combobox')).toHaveValue('24')
		await page.screenshot({ path: info.outputPath('demo.png') })
		await note.getByRole('button', { name: '日程を1日遅らせる' }).click()
		await expect(event.getByRole('combobox')).toHaveValue('25')
		await expect(demo.getByRole('status')).toContainText('7月24日 → 7月25日')
		await page.screenshot({ path: info.outputPath('changed.png') })
		await note
			.getByRole('combobox', { name: '担当者' })
			.selectOption({ label: '森 凛' })
		await expect(event).toContainText('森 凛')
		await note.getByRole('button', { name: '定期船の時刻表' }).click()
		await expect(note).toHaveAccessibleName('定期船の時刻表')
		await expect(note).toContainText('48人')
		await expect(
			note.getByRole('link', { name: '船を1便増やす案を試す' }),
		).toHaveAttribute('href', '/scenarios/?boats=3&shows=2#experience')
		await expect(ferry.getByRole('button')).toHaveAttribute(
			'aria-pressed',
			'true',
		)
		await ferry.getByRole('combobox').selectOption('1')
		await expect(
			note.getByRole('button', { name: '日程を1日早める' }),
		).toBeDisabled()
		await event.getByRole('button').click()
		await expect(note).toContainText('7月25日')
		await expect(note.getByRole('combobox')).toHaveValue('2')
		await ferry.getByRole('combobox').selectOption('31')
		await expect(note).toHaveAccessibleName('定期船の時刻表')
		await expect(
			note.getByRole('button', { name: '日程を1日遅らせる' }),
		).toBeDisabled()
		await reset.click()
		await expect(note).toHaveAccessibleName('夏の星空観測会')
		await expect(note).toContainText('7月24日')
		await expect(event).toContainText('青木 葵')
		await expect(ferry.getByRole('combobox')).toHaveValue('5')
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBeLessThanOrEqual(width)
		await demo.getByRole('link', { name: '実際の製品画面を見る' }).click()
		await expect(page).toHaveURL(/#product$/)
		await expect(
			page
				.getByRole('group', { name: '製品画面の切り替え' })
				.getByRole('button', { name: /^テーブル/ }),
		).toBeInViewport()
		await page
			.locator('#product-preview [data-view="table"]')
			.evaluate((img: HTMLImageElement) => img.decode())
		await page.screenshot({ path: info.outputPath('screens.png') })
	})
}

test('the tracker and the page agree after returning from a scenario', async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await page.goto('/#try')
	const demo = page.locator('#try')
	const note = demo.getByRole('article')
	await note.getByRole('button', { name: '日程を1日遅らせる' }).click()
	await expect(note).toContainText('7月25日')
	await note.getByRole('button', { name: '定期船の時刻表' }).click()
	await note.getByRole('link', { name: '船を1便増やす案を試す' }).click()
	await expect(page.locator('.lp-plan-output')).toContainText('80,000円')
	await page.goBack()
	await expect(demo).toBeVisible()
	// The browser can resume the whole document or load it from scratch.
	// It must not restore only the selects from the last page we opened.
	const row = demo
		.getByRole('row')
		.filter({ has: page.getByRole('button', { pressed: true }) })
	await expect(note).toHaveAccessibleName(
		await row.getByRole('button').innerText(),
	)
	await expect(note).toContainText(
		await row.locator('option:checked').innerText(),
	)
	await expect(row).toContainText(
		await note.locator('option:checked').innerText(),
	)
})

test('the English demo handles narrow screens, keyboard control and a fresh visit', async ({
	page,
}, info) => {
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await page.setViewportSize({ width: 320, height: 780 })
	await page.goto('/en/#try')
	const demo = page.locator('#try')
	const date = demo.getByRole('combobox', { name: 'Summer stargazing · Date' })
	await expect(date).toHaveValue('24')
	await demo
		.getByRole('button', { name: 'Move one day earlier' })
		.press('Enter')
	await expect(date).toHaveValue('23')
	await demo
		.getByRole('button', { name: 'Observatory sessions' })
		.press('Space')
	await expect(demo.getByRole('article')).toHaveAccessibleName(
		'Observatory sessions',
	)
	await page.reload()
	await expect(date).toHaveValue('24')
	for (const width of [320, 768, 941, 1152, 1366]) {
		await page.setViewportSize({ width, height: 900 })
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBeLessThanOrEqual(width)
		await demo.screenshot({ path: info.outputPath(`en-${width}.png`) })
	}
})
