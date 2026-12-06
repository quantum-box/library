import { Callout, Code, CodeBlock, Prose, Section } from '@/components/primitives'
import { sampleOrg, sampleRepo } from '@/lib/config'
import { Link } from 'react-router-dom'

const repoArg = `${sampleOrg}/${sampleRepo}`

const COMMAND_GROUPS: [string, string, string][] = [
  ['auth', 'login status logout', 'サインインとサインアウト'],
  ['org', 'get create update', '組織'],
  ['repo', 'list search get create update rename delete', 'リポジトリ'],
  ['data', 'list search get create update upsert delete', 'データ（レコード）'],
  ['property', 'list get create update delete', 'プロパティ（列）'],
  ['source', 'list get create update delete', 'ソース'],
  ['api-key', 'create list revoke', 'API キー'],
  ['mcp', 'info tools call config serve', 'MCP サーバーの呼び出しと設定'],
]

const SET_FLAGS: [string, string][] = [
  ['--set <名前>=<値>', 'ただの文字列'],
  ['--set-markdown <名前>=<値>', 'Markdown'],
  ['--set-html <名前>=<値>', 'HTML。HTML 型のプロパティに入れるとページとして表示されます'],
  ['--set-json <名前>=<JSON>', '数値・真偽値・配列・リレーションなど、JSON でしか書けない値'],
]

const VALUE_SOURCES: [string, string][] = [
  ['--set body=hello', '文字列 hello'],
  ['--set-markdown body=@notes.md', 'ファイル notes.md の中身'],
  ['--set body=@-', '標準入力'],
  ['--set body=@@literal', '@ で始まる文字列 @literal'],
]

function SimpleTable({
  head,
  rows,
  codeColumns = [0],
}: {
  head: string[]
  rows: string[][]
  codeColumns?: number[]
}) {
  return (
    <div className='overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800'>
      <table className='w-full text-sm'>
        <thead className='bg-slate-50 text-left dark:bg-slate-900'>
          <tr>
            {head.map(label => (
              <th key={label} className='px-4 py-2 font-medium'>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className='divide-y divide-slate-200 dark:divide-slate-800'>
          {rows.map(row => (
            <tr key={row[0]}>
              {row.map((cell, index) => (
                <td key={`${row[0]}-${index}`} className='px-4 py-2 align-top'>
                  {codeColumns.includes(index) ? <Code>{cell}</Code> : cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Cli() {
  return (
    <>
      <div className='space-y-3'>
        <h1 className='text-3xl font-bold tracking-tight'>CLI</h1>
        <p className='text-[15px] leading-7 text-slate-600 dark:text-slate-400'>
          Library CLI を使うと、組織・リポジトリ・データ・プロパティを端末から読み書きできます。
          コマンド名は <Code>library</Code> で、短い別名の <Code>ly</Code>{' '}
          でも同じコマンドが使えます。
        </p>
        <p className='text-[15px] leading-7 text-slate-600 dark:text-slate-400'>
          手で打つのにも、CI やコーディングエージェントから呼ぶのにも向いています。
          結果は <Code>--json</Code> で機械が読める形にでき、確認が必要な操作は
          答える人がいない環境では勝手に進まずに止まります。
        </p>
      </div>

      <Section title='1. インストールする'>
        <Prose>
          <p>
            Rust のツールチェーン（<Code>cargo</Code>）が必要です。次のコマンドで{' '}
            <Code>library</Code> と <Code>ly</Code> の両方が入ります。
          </p>
        </Prose>
        <CodeBlock
          language='bash'
          code='cargo install --git https://github.com/quantum-box/library library-cli --locked'
        />
        <CodeBlock language='bash' code='library --help' />
      </Section>

      <Section title='2. サインインする'>
        <Prose>
          <p>手元で使うときは、ブラウザでサインインします。</p>
        </Prose>
        <CodeBlock
          language='bash'
          code={`library auth login     # ブラウザが開きます
library auth status    # 誰としてサインインしているか
library auth logout`}
        />
        <Prose>
          <p>
            ブラウザでのサインインで使えるのは MCP 経由の操作です。
            REST / GraphQL を使うコマンドや CI からの実行には API キーを使ってください。
          </p>
        </Prose>
        <CodeBlock language='bash' code='library auth login --api-key pk_xxxxxxxxxxxxxxxx' />
        <Prose>
          <p>
            キーは保存する前に API に問い合わせて確かめます。<Code>auth status</Code>{' '}
            はキーの先頭だけを表示し、値全体は表示しません。キーの発行方法は{' '}
            <Link
              to='/api-keys'
              className='font-medium text-sky-700 hover:underline dark:text-sky-400'
            >
              API キーの発行と失効
            </Link>{' '}
            を参照してください。
          </p>
        </Prose>
        <Callout title='CI やエージェントでは環境変数だけで動かす'>
          保存済みのサインイン情報に頼らず、<Code>LIBRARY_API_KEY</Code>{' '}
          を渡して実行してください。マシンが変わっても同じように動きます。
        </Callout>
        <CodeBlock
          language='bash'
          code={`export LIBRARY_API_KEY=pk_xxxxxxxxxxxxxxxx
library --json repo list ${sampleOrg}`}
        />
        <Prose>
          <p>キーと接続先は、次の順に探して最初に見つかったものを使います。</p>
          <ol className='list-decimal space-y-1 pl-5'>
            <li>
              コマンドのフラグ（<Code>--api-key</Code> / <Code>--api-url</Code>）
            </li>
            <li>
              環境変数（<Code>LIBRARY_API_KEY</Code> /{' '}
              <Code>LIBRARY_API_BASE_URL</Code>）
            </li>
            <li>
              <Code>library auth login</Code> で保存した情報（
              <Code>~/.config/library/config.json</Code>）
            </li>
          </ol>
          <p>
            接続先を指定しなければ本番の Library API（
            <Code>https://library-api.txcloud.app</Code>）に接続します。
            別の環境を使うときは <Code>--api-url</Code> か{' '}
            <Code>LIBRARY_API_BASE_URL</Code> を指定してください。
          </p>
        </Prose>
      </Section>

      <Section title='3. データを読む'>
        <Prose>
          <p>
            リポジトリは <Code>組織/リポジトリ</Code> の形で指定します。
          </p>
        </Prose>
        <CodeBlock
          language='bash'
          code={`library repo list ${sampleOrg}
library data list ${repoArg}
library data get ${repoArg} data_xxxxxxxx`}
        />
        <Callout tone='warning' title='スクリプトからは必ず --json を付ける'>
          <Code>--json</Code> を付けると API の応答をそのまま出力します。
          付けないときの表は人が読むための整形で、列や幅は予告なく変わります。
        </Callout>
      </Section>

      <Section title='4. データを書く'>
        <Prose>
          <p>
            <Code>data create</Code> / <Code>data update</Code> /{' '}
            <Code>data upsert</Code> では、プロパティの値を次のフラグで渡します。
            プロパティは名前でも ID でも指定できます。
          </p>
        </Prose>
        <SimpleTable head={['フラグ', '値の扱い']} rows={SET_FLAGS} />
        <Prose>
          <p>
            値の先頭に <Code>@</Code> を付けると、ファイルや標準入力から読み込みます。
          </p>
        </Prose>
        <SimpleTable head={['書き方', '入る値']} rows={VALUE_SOURCES} />
        <CodeBlock
          language='bash'
          code={`library data create ${repoArg} \\
  --name 'リリースノート' \\
  --set-markdown body=@RELEASE.md \\
  --set-json tags='["release"]'`}
        />
        <CodeBlock
          language='bash'
          code={`git log --oneline -20 | library data create ${repoArg} --name '最近のコミット' --set body=@-`}
        />
        <Prose>
          <p>3 つのコマンドの違いは次のとおりです。</p>
          <ul className='list-disc space-y-1 pl-5'>
            <li>
              <Code>create</Code> — 新しいデータを作ります。
            </li>
            <li>
              <Code>update</Code> — 指定したプロパティだけを書き換えます。
              指定しなかったプロパティはそのまま残ります。データが無ければ失敗します。
            </li>
            <li>
              <Code>upsert</Code> — 自分で決めた ID のデータを、無ければ作り、あれば{' '}
              <Code>update</Code> と同じように書き換えます。
            </li>
          </ul>
        </Prose>
        <Callout title='生成したページを同じ URL で更新し続ける'>
          <Code>upsert</Code> は何度実行してもデータの ID と URL が変わりません。
          週次レポートのように繰り返し作り直すページを、毎回同じ場所に公開できます。
          ID は <Code>data_</Code> に小文字の英数字を続けた形にします。
        </Callout>
        <CodeBlock
          language='bash'
          code={`library data upsert ${sampleOrg}/reports data_01k4qz3v8m2x7h9d1c5n6p8r0t \\
  --name '週次レポート' \\
  --set-html body=@report.html`}
        />
      </Section>

      <Section title='5. 削除する'>
        <Prose>
          <p>
            <Code>delete</Code> は取り消せないため、実行前に確認を求めます。
            CI やエージェントのように答える人がいない環境では、<Code>--yes</Code>{' '}
            を付けないと失敗します。確認を黙って飛ばすことはありません。
          </p>
        </Prose>
        <CodeBlock language='bash' code={`library data delete ${repoArg} data_xxxxxxxx --yes`} />
      </Section>

      <Section title='API キーを CLI で発行する'>
        <CodeBlock
          language='bash'
          code={`library api-key create ${sampleOrg} --name ci --role reader
library api-key list ${sampleOrg}
library api-key revoke ${sampleOrg} pak_xxxxxxxx`}
        />
        <Prose>
          <p>
            <Code>--role</Code> は、そのキーで組織のすべてのリポジトリに対して何ができるかを決めます。
          </p>
        </Prose>
        <SimpleTable
          head={['--role', 'できること']}
          rows={[
            ['（省略）', '公開リポジトリを読む'],
            ['reader', '非公開を含むすべてのリポジトリを読む'],
            ['writer', 'reader に加えて、データを作る・書き換える'],
            ['owner', 'writer に加えて、リポジトリの削除・メンバー管理・API キーの発行と失効'],
          ]}
        />
        <Prose>
          <p>
            キーの値が表示されるのは <Code>create</Code> の出力だけです。
            CLI で新しいキーを発行するには、CLI が使っているキー自体が{' '}
            <Code>owner</Code> で発行されている必要があります。
          </p>
        </Prose>
      </Section>

      <Section title='手元の Markdown フォルダを扱う'>
        <Prose>
          <p>
            CLI は、手元のフォルダにある Markdown ファイルを Library のノートとして扱うこともできます。
            サインインもサーバーも要りません。
          </p>
          <p>
            Git リポジトリのルートに <Code>library.yaml</Code> を置き、扱うフォルダを{' '}
            <Code>root</Code> に書きます。リポジトリ全体なら <Code>root: .</Code> です。
          </p>
        </Prose>
        <CodeBlock language='yaml' code='root: docs' />
        <CodeBlock
          language='bash'
          code={`ly list
ly search '今日のメモ'
ly write '日誌/今日.md' --markdown '# 今日のメモ'
ly --json read '日誌/今日.md'`}
        />
        <Prose>
          <p>
            パスは <Code>root</Code> からの相対パスです。リポジトリの外から使うときは{' '}
            <Code>ly --workspace /path/to/repo list</Code> のようにフォルダを指定します。
          </p>
          <p>
            既にあるノートを書き換えるときは、<Code>read --json</Code> が返す{' '}
            <Code>revision</Code> を <Code>write --revision</Code>{' '}
            に渡してください。読んだあとに別のエディタで中身が変わっていたら、
            上書きせずにエラーで止まります。
          </p>
          <p>
            対象は UTF-8 の <Code>.md</Code> ファイルです。ドットで始まるファイルやフォルダ、
            シンボリックリンクは対象外です。
          </p>
        </Prose>
      </Section>

      <Section title='AI ツールから使う（MCP）'>
        <Prose>
          <p>
            Claude などの MCP に対応したツールに Library をつなぐ設定を、CLI が出力します。
          </p>
        </Prose>
        <CodeBlock language='bash' code='library mcp config --no-key' />
        <Prose>
          <p>
            手元の Markdown フォルダをつなぐときは、<Code>ly mcp serve</Code>{' '}
            を起動するように設定します。パスは絶対パスで書いてください。
          </p>
        </Prose>
        <CodeBlock
          language='json'
          code={`{
  "mcpServers": {
    "library-local": {
      "command": "/absolute/path/to/ly",
      "args": ["--workspace", "/absolute/path/to/repo", "mcp", "serve"]
    }
  }
}`}
        />
        <Prose>
          <p>
            <Code>library mcp tools</Code> で、いまの認証で使えるツールの一覧を確かめられます。
            キーが無ければ読み取りのツールだけが、キーがあれば書き込みのツールも並びます。
          </p>
        </Prose>
      </Section>

      <Section title='コマンド一覧'>
        <SimpleTable
          head={['グループ', 'コマンド', '対象']}
          rows={COMMAND_GROUPS}
          codeColumns={[0, 1]}
        />
        <Prose>
          <p>
            各コマンドの引数は <Code>library &lt;グループ&gt; &lt;コマンド&gt; --help</Code>{' '}
            で確認できます。
          </p>
        </Prose>
      </Section>
    </>
  )
}
