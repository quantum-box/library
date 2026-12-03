import { LIBRARY_APP_URL } from './links'
import type { LpLanguage } from './seo'

const guide = `${LIBRARY_APP_URL}public/library/userguide`

const copy = {
	ja: {
		title: 'チームで使うナレッジ管理の例',
		intro: '情報を探して、根拠を確かめ、別の仕事でも使えるようにします。',
		cases: [
			{
				title: '社内Wiki・業務マニュアル',
				body: '入社時の手順、日々の業務フロー、よくある質問をまとめ、部署やテーマ別に整理します。内容が変わったときは、更新履歴をたどって変更の経緯を確認できます。',
			},
			{
				title: '製品仕様・設計判断の共有',
				body: '仕様書に設計の議論や参照資料を紐づけます。別のチームが仕様を見直すときにも、なぜその判断に至ったのかを元の資料から確認できます。',
			},
			{
				title: 'API・MCPでナレッジを活用',
				body: '構造化した情報はAPIで取得できます。MCPを使えば、対応するAIツールから参照権限のあるドキュメントを探せます。',
			},
		],
		guide: 'Libraryの使い方を読む',
		mcp: 'MCPの接続手順を読む',
	},
	en: {
		title: 'How teams use Planet Library',
		intro:
			'Make it easier to find information, check its sources, and reuse it in other tools.',
		cases: [
			{
				title: 'Internal wikis and procedure guides',
				body: 'Group onboarding instructions, recurring procedures, and common questions by team or topic. Use the edit history to see what changed when a procedure is updated.',
			},
			{
				title: 'Product specs and design decisions',
				body: 'Link specs to the discussions and reference material behind them. When another team revisits a decision, they can follow the links to understand why it was made.',
			},
			{
				title: 'Knowledge access through APIs and MCP',
				body: 'Retrieve structured information through the API. With MCP, a compatible AI tool can look up documents you have permission to read.',
			},
		],
		guide: 'Read the Library guide (Japanese)',
		mcp: 'Read the MCP setup guide (Japanese)',
	},
} satisfies Record<
	LpLanguage,
	{
		title: string
		intro: string
		cases: { title: string; body: string }[]
		guide: string
		mcp: string
	}
>

export function UseCases({ lang }: { lang: LpLanguage }) {
	const content = copy[lang]

	return (
		<section
			id='use-cases'
			aria-labelledby='use-cases-title'
			className='scroll-mt-20 border-t border-slate-200 py-16 sm:py-20'
		>
			<h2
				id='use-cases-title'
				className='font-display text-3xl text-slate-900 sm:text-4xl'
			>
				{content.title}
			</h2>
			<p className='mt-4 max-w-2xl leading-relaxed text-slate-600'>
				{content.intro}
			</p>
			<div className='mt-8 grid gap-6 md:grid-cols-3'>
				{content.cases.map(({ title, body }) => (
					<article
						key={title}
						className='rounded-lg border border-slate-200 p-6'
					>
						<h3 className='text-lg font-semibold'>{title}</h3>
						<p className='mt-3 text-sm leading-relaxed text-slate-600'>
							{body}
						</p>
					</article>
				))}
			</div>
			<div className='mt-6 flex flex-wrap gap-x-6 gap-y-3'>
				<a
					className='text-sm font-medium text-blue-700 underline'
					href={`${guide}/data_01m8y9kdh4ap946svf38fvc27x`}
				>
					{content.guide}
				</a>
				<a
					className='text-sm font-medium text-blue-700 underline'
					href={`${guide}/data_01m8y9k4nkcajx2vde6zr6vda4`}
				>
					{content.mcp}
				</a>
			</div>
		</section>
	)
}
