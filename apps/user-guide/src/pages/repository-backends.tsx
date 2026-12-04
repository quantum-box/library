import { Callout, Code, Prose, Section } from '@/components/primitives'
import gitEditor from '@/assets/git-markdown-editor.jpg'
import backendPicker from '@/assets/repository-backend-picker.jpg'
import { clientUrl } from '@/lib/config'
import { Link } from 'react-router-dom'

const backends = [
  {
    id: 'database',
    name: 'Library データベース',
    detail:
      'ページの本文とステータス、日付などの項目をまとめて編集したいとき。',
  },
  {
    id: 'git',
    name: 'Library Git Server (Beta)',
    detail:
      '手順書や README を Markdown ファイルとして管理し、変更を Git の履歴で追いたいとき。',
  },
  {
    id: 'data-platform',
    name: 'Tachyon Data Platform (Beta)',
    detail: '公開済みデータセットの特定の版を、Library で閲覧したいとき。',
  },
]

const guideLink =
  'font-medium text-sky-700 underline underline-offset-2 dark:text-sky-400'
const steps = 'list-decimal space-y-2 pl-6'
const screenshot =
  'w-full rounded-lg border border-slate-200 dark:border-slate-700'

export function RepositoryBackends() {
  return (
    <>
      <div className='space-y-3'>
        <h1 className='text-3xl font-bold tracking-tight'>
          リポジトリのバックエンド
        </h1>
        <Prose>
          <p>
            バックエンドは、リポジトリに入れるものに合わせて作成時に選びます。
            どのバックエンドでも、サイドバーでリポジトリを選ぶと概要が開きます。
            <strong>データを開く</strong>、または上部の
            <strong>データ</strong>タブから内容を表示できます。
          </p>
          <p>
            <a href={clientUrl} className={guideLink}>
              Library を開く
            </a>
          </p>
        </Prose>
      </div>

      <Section id='choose' title='バックエンドを選んで作成する'>
        <Prose>
          <dl className='space-y-3'>
            {backends.map(backend => (
              <div key={backend.id}>
                <dt>
                  <a href={`#${backend.id}`} className={guideLink}>
                    {backend.name}
                  </a>
                </dt>
                <dd>{backend.detail}</dd>
              </div>
            ))}
          </dl>
          <ol className={steps}>
            <li>
              サイドバーで組織を選び、<strong>すべてのリポジトリ</strong>から
              <strong>新しいリポジトリ</strong>を開きます。
            </li>
            <li>リポジトリ名を入力し、URL に使うスラッグを確認します。</li>
            <li>
              <strong>バックエンド</strong>で用途に合うものを選びます。Data
              Platform を選ぶと、データセットと版の入力欄が表示されます。
            </li>
            <li>
              公開範囲を選び、<strong>リポジトリを作成</strong>を押します。
            </li>
          </ol>
        </Prose>
        <figure className='max-w-lg'>
          <img
            src={backendPicker}
            width={552}
            height={730}
            alt='リポジトリの作成ダイアログで選べる3つのバックエンド'
            className={screenshot}
            loading='lazy'
          />
        </figure>
      </Section>

      <Section id='database' title='Library データベースでページを編集する'>
        <Prose>
          <ol className={steps}>
            <li>
              <strong>データ</strong>で既存の行を選ぶか、
              <strong>新しいデータ</strong>を押します。
            </li>
            <li>
              ページを開き、タイトル、プロパティ、本文を編集します。変更は自動保存されます。
            </li>
            <li>
              別のページを探すときは、データ一覧の<strong>データを検索</strong>
              を使います。
            </li>
          </ol>
        </Prose>
      </Section>

      <Section
        id='git'
        title='Library Git Server (Beta) で Markdown を編集する'
      >
        <Prose>
          <p>
            Library が作成した Git リポジトリに、Markdown
            ファイルを保存できます。
          </p>
          <ol className={steps}>
            <li>
              <strong>データ</strong>
              でファイルを選びます。よく開くファイルは、サイドバーの
              リポジトリを展開して選べます。
            </li>
            <li>
              新規ファイルは<strong>Markdown ファイルを作成</strong>を押し、
              <Code>README.md</Code> や <Code>docs/guide.md</Code> のように
              リポジトリ内の相対パスを入力します。
            </li>
            <li>
              DB のページと同じエディターで本文を編集します。画面上部に
              <strong>Git コミットとして保存しました。</strong>
              と出れば保存完了です。
            </li>
          </ol>
          <ul className='list-disc space-y-1 pl-6'>
            <li>
              編集中に別のファイルを探すときは、画面上部のフォルダーアイコン
              <strong>Markdown ファイル</strong>を開きます。
            </li>
            <li>
              保存された変更は、隣にある<strong>コミット履歴</strong>
              で確認できます。
            </li>
            <li>
              開いているファイルの URL
              をコピーすると、閲覧権限のある人は同じファイルを直接開けます。
            </li>
          </ul>
        </Prose>
        <figure className='space-y-2'>
          <img
            src={gitEditor}
            width={1422}
            height={800}
            alt='README.md を編集する画面。ヘッダーにファイル検索、コミット履歴、Git の保存結果が並ぶ'
            className={screenshot}
            loading='lazy'
          />
          <figcaption className='text-sm text-slate-600 dark:text-slate-400'>
            ヘッダーからファイル検索とコミット履歴を開けます。
          </figcaption>
        </figure>
        <Callout tone='warning' title='他の変更と重なって保存できなかったとき'>
          <strong>下書きをコピー</strong>してから<strong>再読み込み</strong>
          を押します。
          最新のファイルを確認し、コピーした変更を反映してください。
        </Callout>
      </Section>

      <Section
        id='data-platform'
        title='Tachyon Data Platform (Beta) の固定版をプレビューする'
      >
        <Prose>
          <ol className={steps}>
            <li>
              Data Platform で、利用する公開済みのデータセットと版の ID
              を確認します。
            </li>
            <li>
              リポジトリの作成時に<strong>データセット ID</strong>と
              <strong>データセットの版 ID</strong>を入力します。
            </li>
            <li>
              <strong>データ</strong>を開き、表示された版 ID
              とプレビューの行を確認します。<strong>プロパティ</strong>
              で列名と型を表示できます。
            </li>
          </ol>
          <p>
            プレビューは読み取り専用です。作成時に指定した版を表示します。
            別の版を見るときは、その版 ID を指定してリポジトリを作成します。
          </p>
          <p>
            版を開けないときは、指定した版がデータセットに属していることと、
            Data Platform で公開済みであることを確認してください。
          </p>
        </Prose>
      </Section>

      <Section id='api' title='API を使う'>
        <Prose>
          <p>
            リポジトリの<strong>API</strong>
            タブを開くと、選んだバックエンドに対応する
            エンドポイントと呼び出し例が表示されます。Git では Markdown
            の取得・保存と 履歴の取得、Data Platform
            では版の情報と行プレビューを利用できます。 詳しくは
            <Link to='/rest' className={guideLink}>
              {' '}
              REST API
            </Link>
            を確認してください。
          </p>
        </Prose>
      </Section>
    </>
  )
}
