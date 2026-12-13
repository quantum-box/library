import type { LpLanguage } from '../seo'
import type { Plan } from './model'

export function tourLabels(lang: LpLanguage) {
	const ja = lang === 'ja'
	return {
		guests: (n: number) => (ja ? `${n}人` : `${n} guests`),
		price: (n: number) =>
			ja ? `${n.toLocaleString('ja-JP')}円` : `¥${n.toLocaleString('en-US')}`,
		boats: (n: number) =>
			ja ? `${n}便` : n === 1 ? '1 sailing' : `${n} sailings`,
		shows: (n: number) =>
			ja ? `${n}回` : n === 1 ? '1 session' : `${n} sessions`,
		name: (i: number) =>
			ja
				? `${String.fromCharCode(65 + i)}案`
				: `Plan ${String.fromCharCode(65 + i)}`,
		plan: (p: Plan) =>
			ja
				? `船${p.boats}便・観測会${p.shows}回`
				: p.boats +
					(p.boats === 1 ? ' sailing, ' : ' sailings, ') +
					p.shows +
					(p.shows === 1 ? ' session' : ' sessions'),
		day: (iso: string) =>
			new Intl.DateTimeFormat(ja ? 'ja-JP' : 'en-US', {
				day: 'numeric',
				month: 'short',
				timeZone: 'UTC',
			}).format(new Date(`${iso}T00:00:00Z`)),
	}
}
