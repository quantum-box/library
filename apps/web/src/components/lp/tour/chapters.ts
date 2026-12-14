export const chapters = ['connections', 'history', 'scenarios', 'ai'] as const
export type Chapter = (typeof chapters)[number]
const scenes = {
	connections: 'day',
	history: 'sunset',
	scenarios: 'evening',
	ai: 'night',
}
export function chapterImage(name: Chapter) {
	return `/brand/hoshimi/${scenes[name]}.webp`
}

export const tourCopy = {
	ja: {
		connections: {
			label: '知識のつながり',
			question: '定員48人の根拠はどこにある？',
			title: ['ひとつの数字から、', '根拠をたどる。'],
			lead: '星見島の観測会は、なぜ48人まで？　島に渡る船と丘の上の天文台。絵の中のふたつの記録を開くと、定員の根拠が見えてきます。',
			action: '定員の計算を見る',
			alt: '青空の下、星見島の天文台へ向かう白い定期船',
			description:
				'Planet Libraryで関連する記録と計算の根拠をたどる体験です。星見島の定期船と天文台の記録から、観測会の定員が決まる仕組みを見てみましょう。',
		},
		history: {
			label: '変更履歴',
			question: '同じ日の定員が、なぜ変わる？',
			title: ['あの日の判断を、', '当時の記録で。'],
			lead: '7月3日の観測会。案内できるのは36人のはずでした。ところが、3日後に同じ日を調べると48人。何が変わったのでしょう。',
			action: '日付を変えて確かめる',
			alt: '夕日に照らされた星見島の港と天文台',
			description:
				'Planet Libraryの版管理を、定期船の定員改訂で体験。適用日と承認日を区別し、指定した日に何がわかっていたかを調べられます。',
		},
		scenarios: {
			label: '未来の試算',
			question: 'あと12人を招くには？',
			title: ['同じ今日から、', 'いくつもの明日へ。'],
			lead: '星見島の観測会に60人を招きたい。今の定員は48人。予算8万円で、船の便数と観測の回数をどう組み合わせますか。',
			action: '自分の案を試す',
			alt: '三日月が昇る星見島と明かりのついた船',
			description:
				'Planet Libraryで同じ版から複数の案を試算する仕組みを体験。星見島の観測会で船の便数と観測回数を変え、定員と予算を比較します。',
		},
		ai: {
			label: 'AIの提案を検証',
			question: 'あなたなら、どの案を選ぶ？',
			title: ['AIが提案し、', '人が決める。'],
			lead: '星見島の観測会に60人。予算は8万円。AIから3つの案が届いたとします。Libraryが同じ式で検証し、最後はあなたが理由を添えて判断します。',
			action: '3つの案を検証する',
			alt: '流星の下で星を観測する星見島の天文台',
			description:
				'AIが出した案をPlanet Libraryのルールで確かめ、人が採否を決めるデモです。条件ごとの合否や、MCPを使うAIと人の役割がわかります。',
		},
	},
	en: {
		connections: {
			label: 'Connected records',
			question: 'Where does the 48-person limit come from?',
			title: ['One number.', 'Follow it back.'],
			lead: 'The stargazing night on Hoshimi Island has 48 places. Select the ferry and the observatory in the illustration to see how their schedules set that limit.',
			action: 'Trace the calculation',
			alt: 'A white ferry approaches the hilltop observatory on Hoshimi Island.',
			description:
				'Trace a number back to its source records in Planet Library. See how the ferry and observatory schedules determine the number of visitors on Hoshimi Island.',
		},
		history: {
			label: 'Version history',
			question: 'Why did the limit for July 3 change?',
			title: ['See what people', 'knew that day.'],
			lead: 'On July 3, the island expected room for 36 guests. Three days later, the record for that same night shows 48. Why are both numbers here?',
			action: 'Explore the timeline',
			alt: 'The sun sets over the ferry port and observatory on Hoshimi Island.',
			description:
				'Explore effective dates and approval dates in Planet Library. Reconstruct what the island organizers knew on a given day and compare revisions.',
		},
		scenarios: {
			label: 'Scenarios',
			question: 'How could 12 more guests join?',
			title: ['One starting point.', 'Many futures.'],
			lead: 'Hoshimi Island can welcome 48 guests. Can you make room for 60 with a budget of ¥80,000? Try different numbers of sailings and stargazing sessions.',
			action: 'Test your plan',
			alt: 'A crescent moon rises over Hoshimi Island as lights come on aboard the ferry.',
			description:
				'Compare scenarios from one saved revision in Planet Library. Change ferry sailings and observatory sessions to test capacity and cost.',
		},
		ai: {
			label: 'Reviewing AI proposals',
			question: 'Which plan would you approve?',
			title: ['AI proposes.', 'You decide.'],
			lead: 'Imagine an AI assistant suggests three ways to bring 60 guests to Hoshimi Island for ¥80,000. Library checks each with the same rules. You make the call and explain why.',
			action: 'Review the three plans',
			alt: 'Shooting stars light up the sky above Hoshimi Observatory.',
			description:
				'Review sample AI proposals in Planet Library. Check costs and capacity, record a reason, and learn which decisions belong to people when using MCP.',
		},
	},
}
