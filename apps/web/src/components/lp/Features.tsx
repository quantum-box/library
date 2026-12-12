import type { LpLanguage } from '@/app/lp'
import { GitBranch, History, Network } from 'lucide-react'
import { SectionHeader } from './SectionHeader'

const copy = {
	ja: {
		eyebrow: '特徴',
		title: '人とAIが共有する、構造化された世界モデル',
		lead: '一つの数字にも、出典と有効な期間があります。Library では、事実のつながりと時間の流れを一緒に記録します。',
		items: [
			{
				icon: Network,
				title: '横にたどる',
				body: '採用予算から月額費用の出典へ。数字を変えると、どの計算や条件に影響するかをたどれます。',
			},
			{
				icon: History,
				title: '時間をさかのぼる',
				body: '出張規程と関連する申請書を一つの版にまとめます。改訂後も、出張した日に有効だった版を開けます。',
			},
			{
				icon: GitBranch,
				title: '未来を分岐させる',
				body: '同じ版から「もし入社を2か月遅らせたら」を試算。元のデータを保ったまま、別の案と結果を比べられます。',
			},
		],
	},
	en: {
		eyebrow: 'Features',
		title: 'A shared model of the world for people and AI',
		lead: 'Every number has a source and a period when it applies. Library keeps those connections and their history together.',
		items: [
			{
				icon: Network,
				title: 'Follow the connections',
				body: 'Trace a hiring budget to the source of a monthly cost. See which calculations and checks depend on that figure.',
			},
			{
				icon: History,
				title: 'Go back in time',
				body: 'Save a travel policy and its claim form in one revision. After an update, open the version that applied on the day of the trip.',
			},
			{
				icon: GitBranch,
				title: 'Try another future',
				body: 'What if the new hires start two months later? Compare alternatives from the same version while keeping the original records intact.',
			},
		],
	},
}

export function Features({ lang }: { lang: LpLanguage }) {
	const t = copy[lang]
	return (
		<section
			id='features'
			className='scroll-mt-24 border-t border-slate-200 py-16 sm:py-20'
		>
			<SectionHeader
				chapter='01'
				eyebrow={t.eyebrow}
				title={t.title}
				lead={t.lead}
			/>
			<div className='mt-10 grid gap-y-8 sm:grid-cols-3 sm:divide-x sm:divide-slate-200'>
				{t.items.map(({ icon: Icon, title, body }) => (
					<div key={title} className='sm:px-7 sm:first:pl-0 sm:last:pr-0'>
						<Icon
							className='h-6 w-6 text-blue-700'
							strokeWidth={1.6}
							aria-hidden
						/>
						<h3 className='mt-4 font-semibold text-slate-900'>{title}</h3>
						<p className='mt-2 text-sm leading-7 text-slate-600'>{body}</p>
					</div>
				))}
			</div>
		</section>
	)
}
