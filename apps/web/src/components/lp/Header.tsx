import { ArrowUpRight, Globe2, Menu, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { LIBRARY_APP_URL } from './links'
import { type LpLanguage, type PageName, pagePath } from './seo'

export function siteLinks(lang: LpLanguage) {
	const ja = lang === 'ja'
	return [
		{
			label: ja ? '世界モデル' : 'World model',
			href: `${pagePath(lang)}#features`,
		},
		{
			label: ja ? '人とAI' : 'People & AI',
			href: `${pagePath(lang)}#challenges`,
		},
		{
			label: ja ? '企業での活用' : 'Use cases',
			href: pagePath(lang, 'use-cases'),
		},
		{ label: ja ? '料金' : 'Pricing', href: pagePath(lang, 'pricing') },
	]
}

export function Brand({ lang }: { lang: LpLanguage }) {
	return (
		<a className='lp-brand' href={pagePath(lang)}>
			<img
				src='/brand/planet-library-logo-header.png'
				alt='Planet Library'
				width='348'
				height='84'
			/>
		</a>
	)
}

export function OpenLibrary({ lang }: { lang: LpLanguage }) {
	return (
		<a className='lp-btn lp-open' href={LIBRARY_APP_URL}>
			{lang === 'ja' ? 'Libraryを開く' : 'Open Library'}
			<ArrowUpRight size={18} aria-hidden />
		</a>
	)
}

export function Header({ lang, page }: { lang: LpLanguage; page: PageName }) {
	const ja = lang === 'ja'
	const next = ja ? 'en' : 'ja'
	const toggle = useRef<HTMLButtonElement>(null)
	const [open, setOpen] = useState(false)
	const header = useRef<HTMLElement>(null)
	useEffect(() => {
		if (!open) return
		function closeOutside(event: Event) {
			if (
				event.target instanceof Node &&
				!header.current?.contains(event.target)
			)
				setOpen(false)
		}
		document.addEventListener('pointerdown', closeOutside)
		document.addEventListener('focusin', closeOutside)
		return () => {
			document.removeEventListener('pointerdown', closeOutside)
			document.removeEventListener('focusin', closeOutside)
		}
	}, [open])
	return (
		<header
			className='lp-header'
			onKeyDown={e => {
				if (e.key === 'Escape' && open) {
					setOpen(false)
					toggle.current?.focus()
				}
			}}
			ref={header}
		>
			<div className='lp-wrap'>
				<a href='#top' className='lp-skip'>
					{ja ? '本文へ移動' : 'Skip to content'}
				</a>
				<Brand lang={lang} />
				<div className='lp-actions'>
					<OpenLibrary lang={lang} />
					<button
						ref={toggle}
						className='lp-menu-toggle'
						type='button'
						aria-expanded={open}
						aria-controls='lp-menu'
						aria-label={ja ? 'メニュー' : 'Menu'}
						onClick={() => setOpen(!open)}
					>
						{open ? <X aria-hidden /> : <Menu aria-hidden />}
					</button>
				</div>
				<nav
					id='lp-menu'
					className='lp-nav'
					aria-label={ja ? 'メインメニュー' : 'Main menu'}
					data-open={open}
				>
					{siteLinks(lang).map(item => (
						<a
							key={item.href}
							href={item.href}
							aria-current={
								item.href === pagePath(lang, page) ? 'page' : undefined
							}
							onClick={() => setOpen(false)}
						>
							{item.label}
						</a>
					))}
					<a
						className='lp-locale'
						hrefLang={next}
						lang={next}
						aria-label={ja ? 'English' : '日本語'}
						href={pagePath(next, page)}
					>
						<Globe2 size={17} aria-hidden />
						{ja ? 'EN' : '日本語'}
					</a>
				</nav>
			</div>
		</header>
	)
}
