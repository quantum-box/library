import { ArrowRight, ArrowUpRight } from 'lucide-react'
import { useState } from 'react'
import { DetailIntro } from './DetailIntro'
import { contactUrl } from './links'
import { estimateRequests, requestRate } from './request-cost'
import { type LpLanguage, pagePath } from './seo'

const copy = {
	ja: {
		title: '料金とお見積もり',
		description:
			'従量課金はベータ版です。リクエスト回数で計算するRCと、リソースの利用量で計算するRUがあります。',
		rc: 'リクエスト数で試算',
		ru: 'リソース別の料金',
		contact: '見積もりの相談',
		rcTitle: 'リクエスト数で計算する',
		rcNote:
			'検索やデータ取得など、月間のリクエスト数から試算できます。適用単価は利用規模に応じて変わります。',
		volume: '月間リクエスト数',
		presets: 'リクエスト数の例',
		invalid: '0以上の整数を入力してください。',
		tooLarge: '数値が大きすぎて試算できません。',
		estimate: 'RCの月額目安',
		formula: '月間リクエスト数 × 1 RCの単価',
		note: '下限と上限の単価で計算した概算です。RUの費用は含みません。実際の単価や請求条件はお見積もり時にご確認ください。',
		ruTitle: 'リソースごとに計算する',
		ruNote:
			'同じ回数のリクエストでも、扱うデータの大きさやAIの処理量で負荷が変わる場合に向いています。種類ごとの利用量と単価から見積もります。',
		quote: '個別見積もり',
		factors: [
			[
				'計算処理',
				'データの形式変換や集計を、どのくらいの頻度と規模で行うか。',
			],
			[
				'ストレージ',
				'文書や添付ファイルをどれだけ保存し、毎月どのくらい増えるか。',
			],
			[
				'AIの利用',
				'検索用の埋め込みを作る文書量や、AIに入出力するトークン数。',
			],
		],
		contactTitle: '見積もりに必要な情報',
		contactNote:
			'予定している使い方と、月間リクエスト数の目安をお知らせください。RUを検討中なら、わかる範囲でデータ量やAIの利用頻度もお伝えください。',
		contactLink: '料金を相談する',
		cases: '企業での活用を見る',
	},
	en: {
		title: 'Usage-based pricing',
		description:
			'Estimate costs by request count (RC) or by the resources a workload uses (RU). Usage-based billing is in beta.',
		rc: 'Request calculator',
		ru: 'Resource pricing',
		contact: 'Get a quote',
		rcTitle: 'Pay per request',
		rcNote:
			'Use this estimate if you can forecast monthly requests, such as searches or reads. Rates vary with volume.',
		volume: 'Requests per month',
		presets: 'Example request counts',
		invalid: 'Enter a whole number of zero or more.',
		tooLarge: 'This number is too large to estimate.',
		estimate: 'Estimated monthly RC cost',
		formula: 'Monthly requests × price per RC',
		note: 'This range uses the low and high RC rates. It excludes RU charges. Ask for a quote to confirm your rate and billing terms.',
		ruTitle: 'Pay by resource',
		ruNote:
			'The same number of requests can take different amounts of work depending on data size and AI use. Estimates account for the volume and rate of each resource.',
		quote: 'Custom quote',
		factors: [
			[
				'Compute',
				'How often you transform or aggregate data and the typical size of each job.',
			],
			[
				'Storage',
				'The size of saved documents and attachments and how much data you add per month.',
			],
			[
				'AI usage',
				'How much text you embed for search and how many input and output tokens your AI tools use.',
			],
		],
		contactTitle: 'Request a quote',
		contactNote:
			'Tell us what you plan to do and roughly how many requests you expect each month. For RU pricing, include any estimates for storage and AI usage.',
		contactLink: 'Contact us',
		cases: 'Explore use cases',
	},
}

export function Pricing({ lang }: { lang: LpLanguage }) {
	const t = copy[lang]
	const ja = lang === 'ja'
	const [input, setInput] = useState('1,000')
	const estimate = estimateRequests(input)
	const result = 'error' in estimate ? null : estimate
	const format = (n: number) => n.toLocaleString(ja ? 'ja-JP' : 'en-US')
	const range = (min: number, max: number) => {
		if (min === max) return ja ? `${format(min)}円` : `¥${format(min)}`
		return ja
			? `${format(min)}〜${format(max)}円`
			: `¥${format(min)} – ¥${format(max)}`
	}
	const rate = range(requestRate.min, requestRate.max)
	return (
		<div className='lp-detail' id='pricing'>
			<DetailIntro
				title={t.title}
				description={t.description}
				jumps={(['rc', 'ru', 'contact'] as const).map(id => ({
					id,
					label: t[id],
				}))}
			/>
			<div className='lp-wrap'>
				<section className='lp-rate' id='rc' aria-labelledby='rc-title'>
					<div>
						<p className='lp-kicker' lang='en'>
							RC · Request Count
						</p>
						<h2 id='rc-title'>{t.rcTitle}</h2>
						<p className='lp-rate-amount'>
							{ja ? `1 RCあたり ${rate}` : `${rate} per RC`}
						</p>
						<p>{t.rcNote}</p>
					</div>
					<div className='lp-calculator'>
						<label htmlFor='lp-count'>{t.volume}</label>
						<div className='lp-count'>
							<input
								id='lp-count'
								type='text'
								inputMode='numeric'
								autoComplete='off'
								value={input}
								aria-invalid={!result}
								aria-describedby={result ? 'lp-formula' : 'lp-count-error'}
								onChange={e => setInput(e.target.value)}
							/>
							<span>RC</span>
						</div>
						{estimate.error && (
							<p id='lp-count-error' role='alert'>
								{t[estimate.error]}
							</p>
						)}
						<fieldset className='lp-samples' aria-label={t.presets}>
							{[1000, 10000, 100000].map(n => (
								<button
									type='button'
									key={n}
									aria-pressed={result?.requests === n}
									onClick={() => setInput(format(n))}
								>
									{format(n)}
								</button>
							))}
						</fieldset>
						<div className='lp-amount'>
							<p>{t.estimate}</p>
							<output
								htmlFor='lp-count'
								aria-label={t.estimate}
								aria-live='polite'
								aria-atomic='true'
							>
								{result ? range(result.low, result.high) : '—'}
							</output>
							<p id='lp-formula'>
								{result
									? `${format(result.requests)} RC × ${rate} / RC`
									: t.formula}
							</p>
						</div>
						<p className='lp-fine-print'>{t.note}</p>
					</div>
				</section>
				<section className='lp-rate' id='ru' aria-labelledby='ru-title'>
					<div>
						<p className='lp-kicker' lang='en'>
							RU · Request Unit
						</p>
						<h2 id='ru-title'>{t.ruTitle}</h2>
						<p className='lp-rate-amount'>{t.quote}</p>
						<p>{t.ruNote}</p>
					</div>
					<dl className='lp-factors'>
						{t.factors.map(([label, detail]) => (
							<div key={label}>
								<dt>{label}</dt>
								<dd>{detail}</dd>
							</div>
						))}
					</dl>
				</section>
				<section className='lp-quote' id='contact'>
					<h2>{t.contactTitle}</h2>
					<p>{t.contactNote}</p>
					<div className='lp-cta-row'>
						<a className='lp-btn lp-open' href={contactUrl}>
							{t.contactLink}
							<ArrowUpRight size={18} aria-hidden />
						</a>
						<a className='lp-link' href={pagePath(lang, 'use-cases')}>
							{t.cases}
							<ArrowRight size={17} aria-hidden />
						</a>
					</div>
				</section>
			</div>
		</div>
	)
}
