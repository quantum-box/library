import { ArrowRight, ArrowUpRight } from 'lucide-react'
import { Capabilities } from './Capabilities'
import { DetailIntro } from './DetailIntro'
import { LIBRARY_MCP_GUIDE_URL, LIBRARY_USER_GUIDE_URL } from './links'
import { type LpLanguage, pagePath } from './seo'

const copy = {
	ja: {
		title: '企業での活用',
		description:
			'予算や規程が変わっても、当時の条件から判断の理由をたどれます。架空の会社を例に、5つの仕事で見てみましょう。',
		demo: '採用計画',
		takeaway: '採用を決めたら',
		decision:
			'たとえば、予算6,000万円で4月に8人が必要なら、条件を満たすのはD案です。承認時の予算、採用人数、4案の比較を一緒に残すと、翌年の担当者も6月にまとめて採用しなかった理由を説明できます。',
		studies: [
			{
				id: 'policy',
				label: '出張規程',
				heading: '3月の出張を4月に精算。どちらの上限を使う？',
				context:
					'この会社は宿泊日の規程を使います。4月1日の改訂で、宿泊費の上限が1泊12,000円から15,000円に。経理は規程の各版に適用開始日を記録し、申請には宿泊日と領収書を紐づけます。',
				outcome:
					'同じ14,000円の宿泊でも、3月31日なら2,000円超過、4月1日なら上限内。申請を受けた日にかかわらず、使った規程と差額を示せます。',
			},
			{
				id: 'product',
				label: '製品設計',
				heading: 'なぜ、書き出しの上限は1万件なのか？',
				context:
					'仕様書の上限値に、負荷試験の結果と当時の設計メモをつなぎます。上限を5万件に増やす要望が来たら、直近の計測値と当時の処理時間を比べます。',
				outcome:
					'試験環境や合格条件を確かめてから、上限を変える案を検証できます。採用した案と新しい測定結果を残せば、次の見直しも同じ手順で進められます。',
			},
			{
				id: 'onboarding',
				label: '入社手続き',
				heading: '来月入社する人には、どの手順を渡す？',
				context:
					'人事は社内Wikiの入社案内に、各部署の手順と端末の申請書を紐づけます。申請方法を変えるときは、新しい手順を使い始める日と、対象の部署を記録します。',
				outcome:
					'担当者は入社日と配属先をもとに必要な書類を案内できます。過去の問い合わせには、その人の入社当時の手順を開いて答えられます。',
			},
			{
				id: 'integrations',
				label: 'API・MCP連携',
				heading: 'AIが提案した採用案の根拠は？',
				context:
					'人事システムの予算をAPIで取り込み、MCPで接続したAIに、参照権限のある資料から候補を出してもらいます。各案の人件費と4月の人数は、同じ計算式で確かめます。',
				outcome:
					'担当者が元の資料、条件ごとの合否、費用を見て採用する案を決めます。シナリオの比較と承認はプレビュー機能です。',
			},
		],
		guide: '使い方を読む',
		mcp: 'MCPの接続手順',
		pricing: '料金を試算する',
	},
	en: {
		title: 'How teams use Library',
		description:
			'When budgets and policies change, teams can still explain a decision using the facts they had at the time. Follow five examples at a fictional company.',
		demo: 'Hiring',
		takeaway: 'Keeping the decision',
		decision:
			'With ¥60 million and a requirement for eight people in April, only plan D works. Save the budget, headcount rule and comparison with the approval. Next year’s team can explain why the company chose not to hire everyone in June.',
		studies: [
			{
				id: 'policy',
				label: 'Travel policy',
				heading: 'Which limit applies to a March stay claimed in April?',
				context:
					'This company uses the date of the stay. On April 1, its nightly hotel limit rose from ¥12,000 to ¥15,000. Finance records the effective date of each policy revision and links each claim to its receipt and stay date.',
				outcome:
					'A ¥14,000 room is ¥2,000 over the limit on March 31 and within it on April 1. Finance can show the applicable rule and the difference, even if both claims arrive on the same day.',
			},
			{
				id: 'product',
				label: 'Product design',
				heading: 'Why does the export stop at 10,000 rows?',
				context:
					'Engineering links the limit in the specification to its load test and design notes. When a customer asks for 50,000 rows, the team compares current export times with the original measurements.',
				outcome:
					'The team checks the test environment and acceptance criteria, then tests a higher limit. The chosen limit and new measurements give future reviewers a repeatable test.',
			},
			{
				id: 'onboarding',
				label: 'Onboarding',
				heading: 'Which checklist should next month’s hire get?',
				context:
					'HR links the onboarding wiki to each department’s checklist and equipment form. When a process changes, HR records the effective date and the departments it covers.',
				outcome:
					'A coordinator can match the forms to the hire’s start date and team. To answer a question about an earlier hire, they can open the instructions that applied on that date.',
			},
			{
				id: 'integrations',
				label: 'API and MCP',
				heading: 'What supports an AI hiring proposal?',
				context:
					'HR imports the budget via the API. An AI assistant connected through MCP can use records the user can read to suggest hiring plans. Library checks April headcount and payroll with the same formulas for every proposal.',
				outcome:
					'A person reviews the source records, checks and costs before choosing a plan. Scenario comparison and approval are in preview.',
			},
		],
		guide: 'User guide (JA)',
		mcp: 'Set up MCP (JA)',
		pricing: 'Estimate costs',
	},
}

export function UseCases({ lang }: { lang: LpLanguage }) {
	const t = copy[lang]
	return (
		<div className='lp-detail' id='use-cases'>
			<DetailIntro
				title={t.title}
				description={t.description}
				jumps={[{ id: 'capabilities', label: t.demo }, ...t.studies]}
			/>
			<Capabilities lang={lang} />
			<div className='lp-wrap'>
				<aside className='lp-takeaway'>
					<strong>{t.takeaway}</strong>
					<p>{t.decision}</p>
				</aside>
				{t.studies.map(({ id, label, heading, context, outcome }) => (
					<article key={id} id={id} className='lp-study'>
						<div>
							<p className='lp-kicker'>{label}</p>
							<h2>{heading}</h2>
						</div>
						<div>
							<p>{context}</p>
							<p>{outcome}</p>
							{id === 'integrations' && (
								<div className='lp-guides'>
									<a href={LIBRARY_USER_GUIDE_URL} className='lp-link'>
										{t.guide}
										<ArrowUpRight size={16} aria-hidden />
									</a>
									<a href={LIBRARY_MCP_GUIDE_URL} className='lp-link'>
										{t.mcp}
										<ArrowUpRight size={16} aria-hidden />
									</a>
								</div>
							)}
						</div>
					</article>
				))}
				<a className='lp-btn lp-open' href={pagePath(lang, 'pricing')}>
					{t.pricing}
					<ArrowRight size={18} aria-hidden />
				</a>
			</div>
		</div>
	)
}
