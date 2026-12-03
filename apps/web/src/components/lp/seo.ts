export const landingOrigin = 'https://planet-library.txcloud.app'
export const landingLanguages = ['ja', 'en'] as const
export type LpLanguage = (typeof landingLanguages)[number]

export const landingPages = {
	ja: {
		path: '/',
		locale: 'ja_JP',
		title: 'Planet Library | 社内ナレッジ管理・ドキュメント共有',
		description:
			'Planet Libraryは、社内Wikiや業務マニュアルをチームで整理・共有できるナレッジ管理ツールです。ドキュメントに出典や関連情報を紐づけ、更新履歴を追いながら、APIやAIツールから再利用できます。',
		imageAlt: 'Planet Library — 社内ナレッジ管理・ドキュメント共有',
	},
	en: {
		path: '/en/',
		locale: 'en_US',
		title: 'Planet Library | Team Knowledge Base & Document Management',
		description:
			'Planet Library is a team knowledge base for sharing internal wikis and procedure guides. Link documents to their sources, track changes, and reuse knowledge through APIs and AI tools.',
		imageAlt: 'Planet Library — Team knowledge base and document management',
	},
} as const
