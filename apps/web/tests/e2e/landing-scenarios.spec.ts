import { expect, test } from '@playwright/test'

test('the globe turns, pauses, accepts keyboard and mouse input and keeps its links usable', async ({
	page,
}, info) => {
	await page.setViewportSize({ width: 1049, height: 1031 })
	await page.goto('/')
	const globe = page.locator('.lp-orbit canvas')
	const pause = page.getByRole('button', { name: '地球儀の自動回転を一時停止' })
	await expect(pause).toBeVisible()
	// Sample the actual canvas pixels independently of CSS entry transitions.
	const snapshot = () =>
		globe.evaluate((el: HTMLCanvasElement) => el.toDataURL())
	const differentFrom = (image: string) =>
		expect.poll(async () => (await snapshot()) !== image).toBe(true)
	const first = await snapshot()
	await differentFrom(first)
	await pause.click()
	const play = page.getByRole('button', { name: '地球儀の自動回転を再生' })
	await expect(play).toBeVisible()
	await expect(play).toBeFocused()
	await expect(globe).toBeInViewport({ ratio: 0.9 })
	await page.keyboard.press('Home')
	await expect(globe).toBeInViewport({ ratio: 0.9 })
	await page
		.locator('.lp-orbit')
		.evaluate((el) =>
			Promise.all(el.getAnimations().map((animation) => animation.finished)),
		)
	const paused = await snapshot()
	await page.screenshot({ path: info.outputPath('globe.png') })
	expect((await snapshot()) === paused).toBe(true)
	await page.keyboard.press('ArrowLeft')
	await expect(globe).toBeInViewport({ ratio: 0.9 })
	await differentFrom(paused)
	const turned = await snapshot()
	const box = await globe.boundingBox()
	if (!box) throw new Error('Globe is not visible')
	await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5)
	await page.mouse.down()
	await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.6, {
		steps: 8,
	})
	await page.mouse.up()
	await differentFrom(turned)
	await play.click()
	await expect(pause).toBeVisible()
	await page.getByRole('button', { name: '未来の分岐', exact: true }).click()
	await expect(
		page.getByRole('button', { name: '未来を分岐させる' }),
	).toHaveAttribute('aria-pressed', 'true')
})

test('reduced motion starts still and can play on request at phone width', async ({
	page,
}, info) => {
	await page.setViewportSize({ width: 390, height: 844 })
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await page.goto('/en/')
	const play = page.getByRole('button', { name: 'Play globe rotation' })
	await expect(play).toBeVisible()
	await play.scrollIntoViewIfNeeded()
	const globe = page.locator('.lp-orbit canvas')
	const first = await globe.screenshot()
	await page.screenshot({ path: info.outputPath('globe-phone.png') })
	expect((await globe.screenshot()).equals(first)).toBe(true)
	const pause = page.getByRole('button', { name: 'Pause globe rotation' })
	await play.click()
	await expect(pause).toBeVisible()
	await pause.click()
	await expect(play).toBeVisible()

	// Wait for each setting to change playback. Chromium can coalesce media
	// query changes if both preferences are applied within the same frame.
	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await expect(pause).toBeVisible()
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await expect(play).toBeVisible()
})

for (const width of [390, 1280]) {
	test(`compares changes from the same base at ${width}px`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: 900 })
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await page.goto('/#product')
		await page
			.getByRole('button', { name: /シナリオ/ })
			.first()
			.click()
		const link = page.getByRole('link', { name: '別案を試す' })
		await expect(link).toBeVisible()
		await link.scrollIntoViewIfNeeded()
		await page
			.locator('#product-preview [data-view="plan"]')
			.evaluate((img: HTMLImageElement) => img.decode())
		await page.screenshot({ path: info.outputPath('scenario-link.png') })
		await link.click()
		await expect(page).toHaveURL(/scenarios\/\?boats=3&shows=2#experience$/)
		const options = page.getByRole('group', { name: '同じ条件で3案を比較' })
		const sailing = options.getByRole('button', { name: /船を1便増やす/ })
		await expect(sailing).toHaveAttribute('aria-pressed', 'true')
		await options.getByRole('button', { name: /観測会を1回増やす/ }).click()
		const result = page.locator('.lp-plan-output')
		await expect(result).toContainText('12人不足')
		await expect(result).toContainText('70,000円')
		await expect(page).toHaveURL(/boats=2&shows=3#experience$/)
		await sailing.click()
		await expect(result).toContainText('人数を確保')
		await expect(result).toContainText('80,000円')
		await expect(result.getByRole('link')).toHaveAttribute(
			'href',
			'/ai/?boats=3&shows=2#experience',
		)
		await page.screenshot({ path: info.outputPath('comparison.png') })
		await page.getByRole('button', { name: '4便', exact: true }).click()
		await expect(options.locator('[aria-pressed=true]')).toHaveCount(0)
		await expect(result).toContainText('20,000円超過')
		await page.getByRole('button', { name: '元の計画に戻す' }).click()
		await expect(result).toContainText('60,000円')
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBeLessThanOrEqual(width)
	})
}
