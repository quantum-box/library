export const landingOrigin = 'https://planet-library.txcloud.app'
export const landingLanguages = ['ja', 'en'] as const
export type LpLanguage = (typeof landingLanguages)[number]

export const landingPages = {
	ja: {
		path: '/',
		locale: 'ja_JP',
		title: 'Planet Library | 人とAIが知識をつなぎ、未来を試す',
		description:
			'Planet Library は、人とAIが同じ根拠で考えるためのナレッジ基盤です。文書や数値のつながりをたどり、過去のある時点から複数の案を試して、決めた理由まで残せます。',
		imageAlt: 'Planet Library — 社内ナレッジ管理・ドキュメント共有',
	},
	en: {
		path: '/en/',
		locale: 'en_US',
		title: 'Planet Library | A shared knowledge base for people and AI',
		description:
			'Planet Library gives people and AI the same evidence to work from. Connect documents and numbers, revisit a moment in time, and compare plans against the rules that applied then.',
		imageAlt: 'Planet Library — Team knowledge base and document management',
	},
} as const
