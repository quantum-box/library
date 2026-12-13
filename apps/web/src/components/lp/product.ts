import type { LpLanguage } from './seo'

// Library client components rendered with the fictional Hoshimi Island records.
export const productViews = ['table', 'page', 'board', 'plan'] as const
export type ProductView = (typeof productViews)[number]

export function productImage(lang: LpLanguage, view: ProductView) {
	return `/brand/product/${view}-${lang}.jpg`
}
