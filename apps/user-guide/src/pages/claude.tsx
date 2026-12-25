import { Callout, Code, CodeBlock, Prose, Section } from '@/components/primitives'
import { apiBaseUrl } from '@/lib/config'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

const mcpUrl = `${apiBaseUrl}/mcp`
const linkClass =
  'font-medium text-sky-700 hover:underline dark:text-sky-400'

const EXAMPLES: { prompt: string; result: string }[] = [
  {
    prompt: 'Library で自分が使える組織と、それぞれのリポジトリを一覧にして。',
    result:
      'サインインのときに選んだ会社の組織と、その中で読めるリポジトリが並びます。',
  },
  {
    prompt:
      'Library の acme/handbook にある「入社手続き」を読んで、やることを 5 つにまとめて。元のページの URL も付けて。',
    result: 'レコードの本文をもとにした要約と、Library で開ける URL が返ります。',
  },
  {
    prompt:
      'この会話の決定事項を、Library の acme/handbook に「12月の定例メモ」という名前で新しく保存して。',
    result:
      'リポジトリのプロパティを確かめてからレコードを作り、その URL を返します。書き込みの権限が必要です。',
  },
  {
    prompt:
      'いま作ったメモを、Library のアカウントがない人も読めるリンクにして。',
    result:
      '読み取り専用の共有リンクが返ります。URL を知っている人は誰でも読めるので、渡す相手に注意してください。',
  },
]

const PROBLEMS: { title: string; body: ReactNode }[] = [
  {
    title: '接続できない、サインインに進まない',
    body: (
      <>
        URL の末尾が <Code>/mcp</Code>{' '}
        になっているか確かめてください。合っているのに進まないときは、コネクタを削除して追加し直します。
      </>
    ),
  },
  {
    title: '使いたい組織が一覧に出ない',
    body: (
      <>
        Claude から使えるのは、サインインの同意画面で選んだ会社だけです。
        あとから会社を足すには、接続を解除してからもう一度接続し、その会社も選んでください。
      </>
    ),
  },
  {
    title: '「Forbidden」と表示される',
    body: (
      <>
        その会社を選んでいないか、Library での権限が足りません。
        会社を選んで接続し直しても変わらないときは、組織の管理者に権限を確かめてください。
      </>
    ),
  },
  {
    title: 'レコードが見つからない',
    body: (
      <>
        検索は名前の完全一致で、本文の検索ではありません。
        正確な名前が分からないときは「一覧から探して」と頼んでください。
      </>
    ),
  },
  {
    title: 'コネクタの名前を変えたい',
    body: (
      <>
        名前は追加するときに決まります。変えるには、コネクタを削除して、
        新しい名前で追加し直してください。
      </>
    ),
  },
]

export function Claude() {
  return (
    <>
      <div className='space-y-3'>
        <h1 className='text-3xl font-bold tracking-tight'>Claude から使う</h1>
        <p className='text-[15px] leading-7 text-slate-600 dark:text-slate-400'>
          Claude に Library をつなぐと、Library の文書やデータを会話の中で探し、
          読み、作り、更新できます。Claude ができるのは、あなたが Library
          で許可されている操作だけです。
        </p>
      </div>

      <Section title='1. コネクタを追加する'>
        <Prose>
          <p>
            Library のアカウントを用意し、Claude のコネクタの画面で次のように追加します。
          </p>
          <ol className='list-decimal space-y-1 pl-6'>
            <li>
              <strong>Add</strong> から <strong>Add custom connector</strong>{' '}
              を選びます。
            </li>
            <li>次の URL を入力し、Continue を押します。</li>
          </ol>
        </Prose>
        <CodeBlock code={mcpUrl} />
        <Prose>
          <ol className='list-decimal space-y-1 pl-6' start={3}>
            <li>
              名前を <Code>Library</Code> にします。URL から付いた別の名前が入っていたら書き換えてください。
            </li>
            <li>
              サインインの方法は <strong>OAuth</strong> を選び、
              <strong>Add</strong> を押します。
            </li>
            <li>
              <strong>Connect</strong>{' '}
              を押して Library にサインインし、Claude に使わせる会社を選びます。
            </li>
          </ol>
        </Prose>
        <Callout title='Team / Enterprise プランの場合'>
          先に組織のオーナーが、組織の設定のコネクタの画面で同じ URL を追加します。
          そのあと、使う人がそれぞれ Connect を押して、自分の Library
          アカウントでサインインします。
        </Callout>
      </Section>

      <Section title='2. 頼んでみる'>
        <Prose>
          <p>
            会話の入力欄の「+」から Library を有効にして、次のように頼みます。
            <Code>acme/handbook</Code>{' '}
            は、自分の組織名とリポジトリ名に置き換えてください。
          </p>
        </Prose>
        <ul className='space-y-3'>
          {EXAMPLES.map(example => (
            <li
              key={example.prompt}
              className='rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-800'
            >
              <p className='text-[15px] leading-7 text-slate-900 dark:text-slate-100'>
                「{example.prompt}」
              </p>
              <p className='mt-1 text-sm leading-6 text-slate-600 dark:text-slate-400'>
                {example.result}
              </p>
            </li>
          ))}
        </ul>
      </Section>

      <Section title='Claude Code で使う'>
        <Prose>
          <p>端末で次のコマンドを実行します。</p>
        </Prose>
        <CodeBlock
          language='bash'
          code={`claude mcp add --transport http library ${mcpUrl}`}
        />
        <Prose>
          <p>
            そのあと Claude Code の中で <Code>/mcp</Code>{' '}
            を開き、library を選んでブラウザでサインインします。
          </p>
        </Prose>
      </Section>

      <Section title='できることと注意'>
        <Prose>
          <ul className='list-disc space-y-1 pl-6'>
            <li>
              読む: 組織、リポジトリ、レコードとその変更案、プロパティ、ソース、共有リンクの一覧
            </li>
            <li>
              書く: レコード・リポジトリ・プロパティ・ソースの作成、更新、削除、組織の更新、画像とメディアのアップロード、共有リンクの発行と失効、レコードの変更案の作成とレビュー
            </li>
          </ul>
          <p>新しい組織は Library の画面で作ります。作った組織を Claude から使うには、接続し直してその組織を選びます。</p>
        </Prose>
        <Callout tone='warning' title='更新と削除は、対象を確かめてから許可する'>
          書き込みは Library にそのまま反映されます。Claude
          が確認を求めたら、組織・リポジトリ・レコードの名前を見てから許可してください。
          使わせたくないツールは、Claude のコネクタの設定でツールごとに止められます。
        </Callout>
      </Section>

      <Section title='接続をやめる'>
        <Prose>
          <p>
            Claude のコネクタの画面で Library のメニューを開き、
            <strong>Remove</strong> を選びます。Library
            に保存した文書やデータは消えません。
          </p>
        </Prose>
      </Section>

      <Section title='うまくいかないとき'>
        <dl className='space-y-4'>
          {PROBLEMS.map(problem => (
            <div key={problem.title}>
              <dt className='text-[15px] font-semibold text-slate-900 dark:text-slate-100'>
                {problem.title}
              </dt>
              <dd className='mt-1 text-[15px] leading-7 text-slate-700 dark:text-slate-300'>
                {problem.body}
              </dd>
            </div>
          ))}
        </dl>
        <Prose>
          <p>
            解決しないときは{' '}
            <a
              href='https://quantum-box.com/contact'
              target='_blank'
              rel='noopener noreferrer'
              className={linkClass}
            >
              お問い合わせ
            </a>{' '}
            からご連絡ください。
          </p>
        </Prose>
      </Section>

      <Section title='データの取り扱い'>
        <Prose>
          <p>
            Claude に頼んだ操作に必要な情報と結果は、Anthropic に送られます。詳しくは{' '}
            <a
              href='https://quantum-box.com/privacy'
              target='_blank'
              rel='noopener noreferrer'
              className={linkClass}
            >
              プライバシーポリシー
            </a>{' '}
            と{' '}
            <a
              href='https://quantum-box.com/terms'
              target='_blank'
              rel='noopener noreferrer'
              className={linkClass}
            >
              利用規約
            </a>{' '}
            を参照してください。端末やスクリプトから使う方法は{' '}
            <Link to='/cli' className={linkClass}>
              CLI
            </Link>{' '}
            にあります。
          </p>
        </Prose>
      </Section>
    </>
  )
}
