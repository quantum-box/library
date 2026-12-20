import { ArrowRight, Check, CircleMinus, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { type LpLanguage, pagePath } from '../seo'
import { ChapterLayout } from './ChapterLayout'
import { PlanCheck } from './PlanCheck'
import { tourLabels } from './labels'
import {
	type Decision,
	type Plan,
	canDecide,
	evaluate,
	planSearch,
	proposals,
	recordDates,
	seatsOn,
} from './model'

export function Review({
	lang,
	personal,
}: { lang: LpLanguage; personal: Plan | null }) {
	const ja = lang === 'ja'
	const t = tourLabels(lang)
	const [selection, setSelection] = useState(0)
	const [reason, setReason] = useState('')
	const [decision, setDecision] = useState<Decision | null>(null)

	const knownOn = personal?.asOf ?? recordDates[1]
	const seats = seatsOn(knownOn)
	const options: { label: string; plan: Plan }[] = proposals.map((plan, i) => ({
		label: t.name(i),
		plan: { ...plan, asOf: personal?.asOf },
	}))
	if (personal)
		options.unshift({ label: ja ? 'あなたの案' : 'Your plan', plan: personal })
	const selected = options[selection]
	const result = evaluate(selected.plan)
	const review = (value: Decision) => {
		if (canDecide(selected.plan, value, reason)) setDecision(value)
	}
	const verdict = result.passes
		? ja
			? '両方の条件を満たしています。採用するかどうかは、あなたが決めます。'
			: 'Both checks pass. You decide whether this plan should go ahead.'
		: ja
			? '条件を満たさない案は採用できません。理由を残して見送ることはできます。'
			: 'This plan fails a check. You can decline it with a reason, but you cannot accept it.'
	return (
		<ChapterLayout
			name='ai'
			lang={lang}
			action={
				personal
					? ja
						? '自分の案も検証する'
						: 'Review your plan too'
					: undefined
			}
			visual={
				<figcaption className='lp-scene-note'>
					<span>{ja ? '観測会の条件' : 'Event requirements'}</span>
					<strong>
						{ja ? '60人以上　予算8万円' : 'At least 60 guests · ¥80,000 budget'}
					</strong>
				</figcaption>
			}
			instructions={
				<>
					<p>
						{ja
							? 'MCPで接続したAIは、権限の範囲で版を読み、許された変数を変え、試算した案を提案できます。ルールの変更と、提案の承認・却下は人が行います。'
							: 'An AI assistant connected through MCP can read permitted revisions, vary allowed inputs and submit a proposal. People change the rules and approve or decline proposals.'}
					</p>
					<p>
						{ja
							? '承認時にLibraryがサーバーで再計算します。制約違反、計算エラー、基準の版の更新があると承認できません。出典の正しさや条件に漏れがないかは人が確かめます。'
							: 'Library recalculates on the server at approval time. Failed checks, calculation errors or an outdated revision block approval. People verify the sources and decide which conditions matter.'}
					</p>
					<p>
						{ja
							? '承認するとモデルの版が進みます。船の予約や招待状の送信は、別途行います。'
							: 'Approval creates a new model revision. Organizers still handle bookings and invitations separately.'}
					</p>
				</>
			}
		>
			<header className='lp-trip-heading'>
				<h2 id='experience-heading'>
					{ja ? 'どの案なら、採用できる？' : 'Which plans can you approve?'}
				</h2>
				<p>
					{ja
						? `${t.day(knownOn)}時点の時刻表で全案を検証します。船は1便${seats}席で2万円、観測会は1回30人で1万円。条件は定員60人以上、予算8万円以内です。`
						: `All plans use the schedule as of ${t.day(knownOn)}. Each sailing carries ${seats} for ¥20,000. Each session fits 30 for ¥10,000. The goal is 60 guests for ¥80,000 or less.`}
				</p>
			</header>
			<div className='lp-verdict'>
				<div>
					<fieldset className='lp-proposals'>
						<legend>
							{personal
								? ja
									? 'あなたの案とAIの提案例'
									: 'Your plan and sample AI proposals'
								: ja
									? 'AIの提案例'
									: 'Sample AI proposals'}
						</legend>
						{options.map(({ label, plan }, i) => {
							const { passes: pass, capacity, cost } = evaluate(plan)
							return (
								<button
									type='button'
									key={label}
									aria-pressed={i === selection}
									aria-controls='lp-review-pane'
									onClick={() => {
										if (selection !== i) {
											setSelection(i)
											setReason('')
											setDecision(null)
										}
									}}
								>
									<span>
										<strong>{label}</strong>
										<small>{t.plan(plan)}</small>
									</span>
									<span className='lp-proposal-summary'>
										<span data-ok={pass}>
											{pass ? (
												<Check size={17} aria-hidden />
											) : (
												<CircleMinus size={17} aria-hidden />
											)}
											{pass
												? ja
													? '条件を満たす'
													: 'Passes'
												: ja
													? '条件未達'
													: 'Fails'}
										</span>
										<small>
											{t.guests(capacity)} / {t.price(cost)}
										</small>
									</span>
								</button>
							)
						})}
					</fieldset>
					<a
						className='lp-link'
						href={`${pagePath(lang, 'scenarios')}${planSearch(selected.plan)}#experience`}
					>
						{ja ? 'この案を調整する' : 'Adjust this plan'}
						<ArrowRight size={17} aria-hidden />
					</a>
				</div>
				<div className='lp-review-pane' id='lp-review-pane'>
					<div aria-live='polite' aria-atomic='true'>
						<div className='lp-review-title'>
							<strong>{selected.label}</strong>
							<span>{t.plan(selected.plan)}</span>
						</div>
						<PlanCheck lang={lang} plan={selected.plan} />
						{decision ? (
							<div className='lp-receipt'>
								<h3>
									{decision === 'accept'
										? ja
											? 'この案を採用しました。'
											: 'Plan accepted.'
										: ja
											? 'この案を見送りました。'
											: 'Plan declined.'}
								</h3>
								<p>{reason.trim()}</p>
							</div>
						) : (
							<p className='lp-plan-message'>{verdict}</p>
						)}
					</div>
					{decision ? (
						<button
							type='button'
							className='lp-reset-plan'
							onClick={() => {
								setDecision(null)
								setReason('')
							}}
						>
							<RotateCcw size={16} aria-hidden />
							{ja ? '判断をやり直す' : 'Review again'}
						</button>
					) : (
						<>
							<label htmlFor='lp-reason'>
								{ja
									? '判断の理由（必須）'
									: 'Reason for your decision (required)'}
							</label>
							<textarea
								key={selected.label}
								id='lp-reason'
								rows={2}
								maxLength={240}
								autoComplete='off'
								required
								value={reason}
								aria-describedby='lp-local-only'
								onChange={e => setReason(e.target.value)}
								placeholder={
									result.passes
										? ja
											? '例　予算内で60人を招けるため'
											: 'For example, all 60 guests fit within budget'
										: ja
											? '例　人数か予算の条件を満たせないため'
											: 'For example, a requirement is unmet'
								}
							/>
							<div className='lp-review-buttons'>
								<button
									type='button'
									className='lp-btn lp-open'
									disabled={!canDecide(selected.plan, 'accept', reason)}
									onClick={() => review('accept')}
								>
									{ja ? '採用を試す' : 'Accept plan'}
								</button>
								<button
									type='button'
									className='lp-btn lp-secondary'
									disabled={!canDecide(selected.plan, 'decline', reason)}
									onClick={() => review('decline')}
								>
									{ja ? '見送る' : 'Decline'}
								</button>
							</div>
						</>
					)}
					<p className='lp-demo-footnote' id='lp-local-only'>
						{ja
							? 'この画面だけのデモです。判断と理由は保存・送信されません。'
							: 'Demo only. Your decision and text stay on this screen and are never submitted.'}
					</p>
				</div>
			</div>
		</ChapterLayout>
	)
}
