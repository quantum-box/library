import {
	ArrowRight,
	ArrowUpRight,
	ChevronLeft,
	ChevronRight,
	Columns3,
	Expand,
	FileText,
	GitBranch,
	Shrink,
	Table2,
	X,
	ZoomIn,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { LIBRARY_USER_GUIDE_URL } from './links'
import { type ProductView, productImage, productViews } from './product'
import { type LpLanguage, pagePath } from './seo'
import { extraSailing, planSearch } from './tour/model'

const screens = {
	table: {
		icon: Table2,
		ja: {
			label: 'テーブル',
			action: 'で整理する',
			next: 'ページを開く',
			description:
				'表には観測会の企画書と、準備に使う資料が並んでいます。「夏の星空観測会」を開いてみましょう。',
			alt: 'Libraryのテーブルに並ぶ観測会、定期船の時刻表、天文台の観測枠と、それぞれの担当者や日程',
		},
		en: {
			label: 'Table',
			action: 'Organize records',
			next: 'Open page',
			description:
				'The event plan sits alongside the ferry schedule and observatory sessions. Open the Summer stargazing row to read the plan.',
			alt: 'A Library table listing the event, ferry schedule and observatory sessions with their owners and dates',
		},
	},
	page: {
		icon: FileText,
		ja: {
			label: 'ページ',
			action: 'に書く',
			next: 'ボードで見る',
			description:
				'企画書には、7月24日の予定と定期船の時刻表へのリンク。残りの作業はチェックリストにまとめます。',
			alt: '夏の星空観測会のページ。担当者や日程の下に、当日の予定と関連ページへのリンク、チェックリストがある',
		},
		en: {
			label: 'Page',
			action: 'Write the plan',
			next: 'View board',
			description:
				'Write the schedule, link to the ferry timetable and observatory sessions, and keep a checklist of open decisions.',
			alt: 'The summer stargazing page with its owner, date, linked schedule and checklist of decisions',
		},
	},
	board: {
		icon: Columns3,
		ja: {
			label: 'ボード',
			action: 'で進める',
			next: '増便案を見る',
			description:
				'観測会の企画は進行中、参加案内は未着手。カードを移動すると表のステータスも変わります。',
			alt: 'ステータスごとに分かれたボード。夏の星空観測会は進行中、参加案内は未着手の列にある',
		},
		en: {
			label: 'Board',
			action: 'Track progress',
			next: 'See proposal',
			description:
				'Group the same records by status. The event is in progress and the visitor guide is still on the to-do list. Move a card to update its status.',
			alt: 'Library board with Summer stargazing in the In Progress column and Visitor guide under Todo',
		},
	},
	plan: {
		icon: GitBranch,
		ja: {
			label: 'シナリオ',
			action: 'を比べる',
			next: '別案を試す',
			description: (
				<>
					<span>7月6日に定員が1便24席に増え、</span>
					<span>予算8万円で60人を招ける増便案を採用。</span>
					<span>見送った案を残したまま、次の案を試せます。</span>
				</>
			),
			alt: 'シナリオの時間軸。定期船2便の案は7月6日の枝に残り、7月8日に採用した3便の計画から、予備の船を追加する案などが分岐している',
		},
		en: {
			label: 'Scenarios',
			action: 'Compare plans',
			next: 'Try another plan',
			description:
				'On July 6, capacity rose to 24 seats per sailing. The team chose three sailings to bring all 60 guests for ¥80,000. The earlier options stay visible as new plans branch from that decision.',
			alt: 'The two-sailing option stays on the July 6 branch. The team adopted three sailings on July 8, then considered adding a backup sailing or holding just one session.',
		},
	},
}

export function ProductShowcase({ lang }: { lang: LpLanguage }) {
	const ja = lang === 'ja'
	const [view, select] = useState<ProductView>('table')
	const current = screens[view][lang]
	const index = productViews.indexOf(view)
	const example = `${pagePath(lang, 'scenarios')}${planSearch(extraSailing)}#experience`
	const dialog = useRef<HTMLDialogElement>(null)
	const [fullSize, setFullSize] = useState(false)
	const frame = useRef<HTMLElement>(null)

	function step(delta: number) {
		select(
			productViews[(index + delta + productViews.length) % productViews.length],
		)
	}

	useEffect(() => {
		// When zoomed in, start at the relevant content rather than the app sidebar.
		const el = frame.current
		if (!el || !dialog.current?.open) return
		const start = { table: 240, page: 452, board: 832, plan: 528 }[view]
		el.scrollLeft = fullSize ? start : 0
		el.scrollTop = 0
	}, [view, fullSize])

	const next = (
		<span>
			{current.next} <ArrowRight size={16} aria-hidden />
		</span>
	)
	return (
		<section
			className='lp-product'
			id='product'
			aria-labelledby='product-heading'
		>
			<div className='lp-wrap'>
				<div className='lp-product-intro'>
					<p className='lp-kicker'>
						{ja ? '実際の製品画面' : 'Inside Library'}
					</p>
					<h2 id='product-heading'>
						{ja ? (
							<>
								目的に応じて、
								<br />
								見方を変える。
							</>
						) : (
							'One project, different views.'
						)}
					</h2>
					<p>
						{ja ? (
							<>
								<span>企画書や議事録はページに書き、</span>
								<span>進捗は表やボードで管理します。</span>
								<span>シナリオでは、過去に比べた案も、</span>
								<span>採用した案から分かれる次の選択肢も、</span>
								<span>ひとつの時間軸でたどれます。</span>
							</>
						) : (
							'Write briefs and meeting notes on pages. Track progress in a table or on a board. In Scenarios, follow one timeline from earlier options to the plan you chose and the possibilities it opened up.'
						)}
					</p>
				</div>
				<fieldset
					className='lp-product-views'
					aria-label={ja ? '製品画面の切り替え' : 'Choose a Library screen'}
				>
					{productViews.map(key => {
						const Icon = screens[key].icon
						const { label, action } = screens[key][lang]
						return (
							<button
								type='button'
								key={key}
								aria-pressed={view === key}
								aria-controls='product-preview'
								onClick={() => select(key)}
							>
								<Icon size={21} aria-hidden />
								<span>
									{label}
									<span className='lp-product-action'>
										{ja ? action : ` · ${action}`}
									</span>
								</span>
								<ArrowRight size={18} aria-hidden />
							</button>
						)
					})}
				</fieldset>
				<figure id='product-preview' className='lp-product-preview'>
					<div className='lp-product-photo'>
						<div className='lp-product-window'>
							{productViews.map(key => (
								<img
									key={key}
									data-view={key}
									src={productImage(lang, key)}
									alt={screens[key][lang].alt}
									aria-hidden={key !== view}
									width={1422}
									height={800}
									loading='lazy'
								/>
							))}
							{view === 'plan' ? (
								<a className='lp-product-focus' data-step={view} href={example}>
									{next}
								</a>
							) : (
								<button
									className='lp-product-focus'
									data-step={view}
									type='button'
									onClick={() => step(1)}
								>
									{next}
								</button>
							)}
						</div>
						<div className='lp-product-tools'>
							<span>
								{ja
									? '星見島の観測会 · サンプルデータ'
									: 'Hoshimi Island · Sample data'}
							</span>
							<button
								type='button'
								className='lp-product-open'
								aria-haspopup='dialog'
								aria-label={
									ja
										? `${current.label}の画面を拡大`
										: `Enlarge ${current.label} screenshot`
								}
								onClick={() => {
									dialog.current?.showModal()
									setFullSize(window.matchMedia('(max-width: 940px)').matches)
								}}
							>
								<ZoomIn size={17} aria-hidden />
								{ja ? '拡大する' : 'Enlarge'}
							</button>
						</div>
					</div>
					<figcaption aria-live='polite' aria-atomic='true'>
						{current.description}
					</figcaption>
				</figure>
				<div className='lp-product-links'>
					<a className='lp-link' href={LIBRARY_USER_GUIDE_URL}>
						{ja ? '使い方ガイド' : 'User guide (JA)'}{' '}
						<ArrowUpRight size={17} aria-hidden />
					</a>
					<a className='lp-link' href={example}>
						{ja ? '観測会を計画する' : 'Plan the event'}{' '}
						<ArrowRight size={17} aria-hidden />
					</a>
				</div>
			</div>
			<dialog
				className='lp-product-dialog'
				aria-labelledby='product-dialog-title'
				ref={dialog}
				onClose={() => setFullSize(false)}
				onClick={event => {
					if (event.target === event.currentTarget) dialog.current?.close()
				}}
				onKeyDown={event => {
					if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
						if (event.target === frame.current && fullSize) return
						event.preventDefault()
						step(event.key === 'ArrowLeft' ? -1 : 1)
					}
				}}
			>
				<div className='lp-product-bar'>
					<strong id='product-dialog-title' aria-live='polite'>
						{current.label}{' '}
						<span>
							{index + 1} / {productViews.length}
						</span>
					</strong>
					<button
						type='button'
						onClick={() => step(-1)}
						aria-label={ja ? '前の画面' : 'Previous screen'}
					>
						<ChevronLeft aria-hidden />
					</button>
					<button
						type='button'
						onClick={() => step(1)}
						aria-label={ja ? '次の画面' : 'Next screen'}
					>
						<ChevronRight aria-hidden />
					</button>
					<button
						type='button'
						onClick={() => setFullSize(!fullSize)}
						aria-label={
							fullSize
								? ja
									? '全体を表示'
									: 'Fit to screen'
								: ja
									? '原寸で表示'
									: 'Actual size'
						}
					>
						{fullSize ? (
							<Shrink size={20} aria-hidden />
						) : (
							<Expand size={20} aria-hidden />
						)}
					</button>
					<button
						type='button'
						onClick={() => dialog.current?.close()}
						aria-label={ja ? '閉じる' : 'Close'}
					>
						<X aria-hidden />
					</button>
				</div>
				<section
					className='lp-product-zoom'
					data-full={fullSize}
					ref={frame}
					aria-label={ja ? '製品画面' : 'Product screenshot'}
					tabIndex={fullSize ? 0 : undefined}
				>
					<img
						src={productImage(lang, view)}
						alt={current.alt}
						loading='lazy'
						width={1422}
						height={800}
					/>
				</section>
			</dialog>
		</section>
	)
}
