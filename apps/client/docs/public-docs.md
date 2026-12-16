# Public repository documentation reader

Tracking: PLT-4350

The existing `/public/:organization/:repository` route presents a read-only documentation index. `/public/:organization/:repository/:dataId` presents an article with repository navigation, a heading outline, and previous/next links. Existing public URLs keep working.

Repository section tabs expose "Open public docs" (new tab) and "Copy URL" only after an anonymous profile read confirms the repository is public. Clipboard failures are reported without claiming success.

Content comes from the Library API: the repository name and description form the index; Data names form navigation and cards. The existing `getBodyProperty` selection prefers RichText, then legacy Markdown and Html. `RecordBodyEditor` renders that property with `editable={false}`. No properties or copies of Data are created.

All profile, list, and detail requests explicitly use `anonymous: true`. A profile must be public before list or detail reads begin. The repository gate is keyed by organization/repository so navigation cannot reuse another repository's accepted profile. Direct links to unavailable articles display an explicit error state.

Navigation preserves the API's ordering. Search covers loaded article names, with a visible load-more control and scope hint when more pages exist. Pagination appends and deduplicates Data IDs. Previous/next links cover the loaded navigation only. The heading outline observes rendered body headings, including the editor's asynchronous document initialization.

In **Repository settings → Public page**, editors can choose a sidebar property. Select groups articles in option order. Multi-select includes an article in every assigned category. Articles without a valid option appear under **Other articles**. Parent page follows article parent links within the repository, with missing parents shown at the top level. The current article's branches open automatically. A configured sidebar reads all pages of navigation data so groups, parent relationships, and title search can span the whole repository. Clearing the setting restores the paginated article list.

PLT-4350 introduced the public reader UI without SSR, custom domains, article-level publishing, category/order properties, or full-repository search. Public-route response rendering added in PLT-4364 is described below. Public repos remain wholly public. The standalone design prototype lives under `prototypes/public-docs` and is not shipped in the client.

Validation:

- `npm run type-check`
- `npm test -- src/components/public/PublicDocsView.test.tsx src/components/public/PublicDataView.test.tsx src/components/public/PublicRepositoryView.test.tsx src/i18n/catalogs.test.ts`
- `npx eslint src/components/public/PublicDocsView.tsx src/components/public/PublicDocsView.test.tsx src/components/public/PublicShell.tsx`
- `npm run build`
- Local fixture API: anonymous article rendering, generated outline, `contenteditable=false`, 390px navigation and article switching. This is fixture verification, not production content or deployment verification.

## Public-page SEO and theme isolation (PLT-4364)

The public reader pins BlockNote to `light` and scopes both Library and Native
UI color tokens to the document. This prevents an OS-dark BlockNote container
or the signed-in app's dark background from leaving black strips around a
white article. Read-only bodies use their content height instead of the
editor's `55vh` canvas. The user's app theme preference is unchanged.

`npm run build:cloud` also builds a Pages advanced-mode `_worker.js/` module directory and
`_routes.json`. HTML routes invoke this worker; static assets such as `/assets/*` retain
normal Pages serving. The worker uses the same build-time
`VITE_LIBRARY_API_BASE_URL` as the client, including `build:preview` overrides.
It needs the default Pages `ASSETS` binding and no API credentials or extra
infrastructure bindings. Deploy the entire `dist` through a Pages Functions
capable deployment path, including `_worker.js/index.js`, `_worker.js/index_bg.wasm` and `_routes.json`.

For each public URL, the worker checks the repository anonymously before
reading the article or listing. The initial HTML includes title, description,
canonical URL, Open Graph/Twitter metadata, JSON-LD (`TechArticle` or
`CollectionPage`), and an escaped text fallback with index links in
`<noscript>`. Readers without JavaScript can read it immediately. With
JavaScript enabled, browsers skip the text fallback and show a loading
indicator until React mounts the public reader.
Repository HTML and scripts are never inserted into the parent response;
rich-text content and HTML artifacts contribute text only to this fallback.
SPA navigation updates the same metadata and clears server-owned tags when
leaving a public page.

`/public/:organization/:repository/sitemap.xml` is a sitemap index. Its
`?page=N` children list public article URLs in API pages of 100. It is linked
from each page's head and can be submitted to a search engine per repository.
There is no public inventory of all repositories. `robots.txt` permits only
`/public/` on `https://planetlibrary.txcloud.app`; previews are blocked and also
receive `noindex` response headers and metadata. Canonicals omit query strings
and fragments.

Public response data is never cached by this worker (`Cache-Control:
no-store`), so a repository becoming private is checked on the next request.
Missing/private repositories and missing articles return HTTP 404 with
`noindex`; upstream failures return 503 with `Retry-After`. Requests have an
8-second timeout and a 2 MiB JSON response bound. Sitemap indexes are bounded
to 10,000 pages and report an error rather than silently omitting later pages.
These limits affect the initial response; the normal reader retains its own
loading/error UI. Search engines control the timing of indexing/removal.

Validation additions:

- `npm run test:public-docs-worker` exercises the compiled Rust/Wasm renderer
  in workerd through Miniflare: initial HTML, escaping, anonymous-only reads, HTTP error
  semantics, pagination, previews, HEAD, malformed routes, redirects and bounds.
- `npm run type-check:public-docs` checks the response worker separately from
  the browser application using Cargo. Both commands are included in the existing Worker
  test/type-check scripts used by CI.
- Local UI with the production API (read-only): OS and app dark themes, normal
  desktop width, 390px mobile menu/navigation, and metadata after article
  switching. This does not constitute production deployment verification.

Screenshot: OS dark mode and app `data-theme=dark`, with the public reader
remaining light after the fix:

![Public reader with dark app and OS preferences](screenshots/public-docs-dark-fixed.png)

The response worker was migrated to Rust in PLT-4464. Build and persistence
notes for both Workers are in [workers/README.md](../workers/README.md).

## Metadata cleanup (title, description, previews)

The head is now described in one place for every route the client serves,
not only the public reader.

`index.html` carries the app's own defaults -- `og:title`, `og:type`,
`og:site_name`, `og:image`, `twitter:card` -- each marked `data-app-default`.
The Pages worker removes them before it appends a document's metadata, so a
public page is described once, by itself, and the app shell still has a card
when a route describes nothing. No default description sits there: it would
be one hard-coded English sentence for every locale, and the only routes
offered to a crawler are the public ones, which the worker describes in the
document's own words.

Titles name the thing on screen. A public article is `<data name> · <repository>`,
a shared document is `<data name> · Library`, and both record screens --
`DataEditorPage` for a Library repository and `DetailPanel` for All Data, a
local database and the workflow preview -- set the same window title through
`useDocumentTitle`, so a browser tab, a bookmark and the window switcher stop
reading "Library" for every open document.

Descriptions come from the body text and end on a word break with an ellipsis
rather than mid-word; Japanese and Chinese bodies have no break to find and
keep the hard 160-character limit. A page with nothing to summarise removes
the description, `og:description` and `twitter:description` tags instead of
publishing empty ones or leaving the previous document's behind. Link previews
use a 1200×630 card per page (`twitter:card` = `summary_large_image`):
library-api renders it at `/docs/{org}/{repo}[/{id}]/og.png` with the title,
the repository name and the Library mark, set in the Noto Sans JP Bold it
bundles. The worker has neither fonts nor a rasteriser, so `og:image` points
at the API origin; its `v` query is a hash of the text on the card, computed
the same way by the worker and the reader, so a renamed page gets a new image
past preview caches. Share links (`/s/`) keep the square
`/apple-touch-icon.png`, since their documents are not public. In production txcloud-proxy fronts the `*.pages.dev`
deployment, so the worker takes that origin from `X-Forwarded-Host`
(falling back to the request URL); otherwise canonical, `og:url` and
`og:image` would name the deployment host and the page would stay unindexed.

Structured data is only emitted for a page that is offered for indexing, so
preview deployments, `noindex` states and failed loads no longer ship a
`TechArticle` for a document that is not there.

These rules live twice, as they have since PLT-4464: in
`src/components/public/publicSeoMetadata.ts` for the reader that takes over
the head once React mounts, and in `workers/public-docs/src/lib.rs` for the
response the crawler actually receives. Changing one means changing the
other; `npm run test:public-docs-worker` checks the Rust side.

`/s/:token` share links name their document for the person who opened them
and ask not to be indexed: in the metadata, and -- for crawlers that never
run the app -- in an `X-Robots-Tag` response header the worker adds to every
HTML route outside `/public/`. That header repeats what `robots.txt` already
says, for a crawler that arrived from a pasted link rather than the site
root, and `_routes.json` lists `/s/*` so Pages actually routes those requests
through the worker instead of answering them from the asset bucket.

The worker does not read the share API or render share content, so an unfurl
of a `/s/` link shows the app's card rather than the document's. That is the
intended trade: a share token is handed to one person, and rendering a
private document's title and body into HTML for anything that receives the
URL is what the `noindex` on the same page exists to prevent.

Validation additions:

- `npm test -- src/components/public src/lib/ui/useDocumentTitle.test.tsx`
- `npm run test:public-docs-worker` (default-metadata removal, `og:image`,
  share-link and app-shell `X-Robots-Tag`, no structured data on previews)
- `npm run type-check`, `npm run type-check:public-docs`

## Public metadata on application URLs

The application routes `/:organization/:repository`,
`/repositories/:organization/:repository`, `/:organization/:repository/data`
and `/:organization/:repository/data/:dataId` also receive server-rendered
Open Graph and Twitter metadata after an anonymous public-profile check.
Repository cards use the repository name and description; article cards use
the article title and body summary. Their canonical URLs point to the public
reader. Application routes retain their app shell and `noindex` metadata.
Private or unavailable repositories receive the default app shell, and these
responses use `Cache-Control: no-store` so visibility changes are rechecked.
