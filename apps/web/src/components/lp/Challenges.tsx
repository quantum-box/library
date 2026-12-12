import type { LpLanguage } from '@/app/lp'
import { SectionHeader } from './SectionHeader'

const copy = {
	ja: {
		eyebrow: '人とAIの役割',
		title: 'AIが提案し、Library が検証し、人が決める。',
		lead: '案を出す人やAIが変わっても、同じ版と入力には同じ判定を返します。',
		steps: [
			[
				'人',
				'目標を決める',
				'採用人数や予算、守るべき条件を登録します。条件の変更には理由と承認が必要です。',
			],
			[
				'AI',
				'選択肢を探す',
				'MCP で承認済みの版を参照し、変更を許された変数を動かして別案を提出できます。',
			],
			[
				'Library',
				'すべての条件を検証する',
				'保存された計算式と条件で再計算します。予算超過や計算エラーのある計画は確定できません。',
			],
			[
				'人',
				'採用する案を選ぶ',
				'差分と根拠を確認し、判断の理由を残します。採用した計画と実際の記録は区別して扱えます。',
			],
		],
	},
	en: {
		eyebrow: 'People & AI',
		title: 'AI proposes. Library checks. People decide.',
		lead: 'People and AI get the same verdict for the same version and inputs.',
		steps: [
			[
				'People',
				'Set the goals',
				'Define the budget, hiring target and requirements. A change to the rules needs a reason and approval.',
			],
			[
				'AI',
				'Explore alternatives',
				'An MCP client can read the approved version, adjust permitted variables and submit a plan for review.',
			],
			[
				'Library',
				'Check every constraint',
				'Library runs the saved calculations again. An over-budget plan or a failed calculation blocks approval.',
			],
			[
				'People',
				'Choose a plan',
				'Review the changes and evidence. Record why you made the decision and keep the approved plan distinct from actual outcomes.',
			],
		],
	},
}

export function Challenges({ lang }: { lang: LpLanguage }) {
	const t = copy[lang]
	return (
		<section
			id='challenges'
			className='scroll-mt-24 border-t border-slate-200 py-16 sm:py-20'
		>
			<SectionHeader
				chapter='03'
				eyebrow={t.eyebrow}
				title={t.title}
				lead={t.lead}
			/>
			<ol className='mt-10 divide-y divide-slate-200 border-y border-slate-200'>
				{t.steps.map(([actor, title, body], index) => (
					<li
						className='grid gap-2 py-5 sm:grid-cols-[1fr_2fr_3fr] sm:gap-5'
						key={title}
					>
						<span className='flex items-baseline gap-4 font-mono text-sm text-blue-700'>
							<span className='text-slate-500'>0{index + 1}</span>
							{actor}
						</span>
						<h3 className='font-semibold text-slate-900'>{title}</h3>
						<p className='text-sm leading-6 text-slate-600'>{body}</p>
					</li>
				))}
			</ol>
		</section>
	)
}
