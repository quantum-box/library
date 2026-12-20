import { ArrowUpRight, ChevronDown, Globe2, Menu, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { LIBRARY_APP_URL } from './links'
import { type LpLanguage, type PageName, pagePath } from './seo'
import { chapters, tourCopy } from './tour/chapters'

export function siteLinks(lang: LpLanguage) {
	const ja = lang === 'ja'
	return [
		{
			label: ja ? 'Libraryとは' : 'Product',
			href: `${pagePath(lang)}#timeline`,
		},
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

export function Header({
	lang,
	page,
	localeSuffix = '',
}: { lang: LpLanguage; page: PageName; localeSuffix?: string }) {
	const ja = lang === 'ja'
	const next = ja ? 'en' : 'ja'
	const [product, ...links] = siteLinks(lang)
	const toggle = useRef<HTMLButtonElement>(null)
	const [open, setOpen] = useState(false)
	const [showTour, setShowTour] = useState(false)
	const tourButton = useRef<HTMLButtonElement>(null)
	const close = () => {
		setOpen(false)
		setShowTour(false)
	}
	const header = useRef<HTMLElement>(null)
	useEffect(() => {
		if (!open && !showTour) return
		function closeOutside(event: Event) {
			if (
				event.target instanceof Node &&
				!header.current?.contains(event.target)
			) {
				setOpen(false)
				setShowTour(false)
			}
		}
		document.addEventListener('pointerdown', closeOutside)
		document.addEventListener('focusin', closeOutside)
		return () => {
			document.removeEventListener('pointerdown', closeOutside)
			document.removeEventListener('focusin', closeOutside)
		}
	}, [open, showTour])
	return (
		<header
			className='lp-header'
			onKeyDown={e => {
				if (e.key !== 'Escape') return
				if (showTour) {
					setShowTour(false)
					tourButton.current?.focus()
				} else if (open) {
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
						onClick={() => {
							setShowTour(false)
							setOpen(!open)
						}}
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
					<a href={product.href} onClick={close}>
						{product.label}
					</a>
					<div
						className='lp-tour-nav'
						onBlur={event => {
							if (
								event.relatedTarget &&
								!event.currentTarget.contains(event.relatedTarget)
							)
								setShowTour(false)
						}}
					>
						<button
							type='button'
							ref={tourButton}
							aria-expanded={showTour}
							aria-controls='lp-tour-menu'
							data-active={chapters.some(c => c === page)}
							onClick={() => setShowTour(!showTour)}
						>
							{ja ? '体験ツアー' : 'Guided tour'}
							<ChevronDown size={16} aria-hidden />
						</button>
						<div hidden={!showTour} id='lp-tour-menu'>
							<a
								href={`${pagePath(lang)}#tour`}
								className='lp-tour-index'
								onClick={close}
							>
								{ja ? '星見島の観測会' : 'Stargazing on Hoshimi Island'}
								<ArrowUpRight size={16} aria-hidden />
							</a>
							{chapters.map((stop, index) => (
								<a
									key={stop}
									href={pagePath(lang, stop)}
									aria-current={page === stop ? 'page' : undefined}
									onClick={close}
								>
									<span>0{index + 1}</span>
									{tourCopy[lang][stop].label}
								</a>
							))}
						</div>
					</div>
					{links.map(item => (
						<a
							key={item.href}
							href={item.href}
							aria-current={
								item.href === pagePath(lang, page) ? 'page' : undefined
							}
							onClick={close}
						>
							{item.label}
						</a>
					))}
					<a
						className='lp-locale'
						hrefLang={next}
						lang={next}
						aria-label={ja ? 'English' : '日本語'}
						href={pagePath(next, page) + localeSuffix}
					>
						<Globe2 size={17} aria-hidden />
						{ja ? 'EN' : '日本語'}
					</a>
				</nav>
			</div>
		</header>
	)
}
