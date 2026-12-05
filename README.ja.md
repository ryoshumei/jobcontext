# jobContext

[English](README.md)

jobContext は、日本で仕事を探す人に、企業の事実と求人の情報を届ける MCP サーバーです。Claude などの AI アシスタントにつないで使います。仕事を探す人がふだんの言葉で頼むと、AI アシスタントが jobContext のツールで求人を探し、見つかった求人を、元のページの URL と取得日つきで答えます。

このリポジトリには、サーバー本体、サーバーが読むデータベースファイルを作るビルダー、そしてサーバーを試すための架空のサンプルデータがあります。実際の求人データは入っていません。何が入っていないか、その理由は「[含まれていないもの](#含まれていないものとその理由)」に書いています。

## 公開中のサービスを試す

jobContext は公開ベータとして https://jobcontext.app で動いています。個人が運営しています。会員登録は不要で、現在は無料です。2026年11月30日時点で、約7,700社・約14万8,000件の求人があります。

Claude からつなぐ手順：

1. 「カスタマイズ > コネクタ」を開きます。
2. 「+ 追加」→「カスタムコネクタを追加」を選びます。
3. 名前（例：jobContext）とアドレス `https://beta.jobcontext.app/mcp` を入力して、「続行」を押します。
4. 認証は「サインインなし」を選んで、「追加」を押します。

運営者が動作を確かめているのは Claude だけです。ほかの AI アシスタントで使う場合は、そのアシスタントの説明にある「リモート MCP サーバーの追加」の手順を見てください。使う前に、利用規約とプライバシーポリシーを https://jobcontext.app でお読みください。接続して使った時点で、これらに同意したことになります。

## 手元で動かす

Node.js 24 以降が必要です（CI では Node 24 と 26 で確かめています）。チェックアウトしたリポジトリのトップフォルダで、次を実行します。

```sh
npm run setup    # npm ci --prefix mcp：サーバーのパッケージを入れる
npm run sample   # node sample/build.mjs：架空サンプルのデータベースを作る
npm run smoke    # node scripts/smoke.mjs：サンプルでサーバーを起動し、すべてのツールを呼ぶ
```

ネットワークを使うのは `npm run setup` だけです。クラウドのアカウントやキーは要りません。

うまくいくと、`npm run sample` は次のように始まる 1 行を出力します。

```
built /path/to/jobcontext/sample/out/jobcontext-sample.sqlite: 201 postings of 24 companies, all fictional, with offline vectors and the search index
```

`npm run smoke` の最後の行は次のとおりです。

```
smoke: passed: 14 answers of 7 tools in 2 starts of the server, each with the notice that the data are fictional
```

続いて、公開サービスの回答を形づくる 2 つの設定で、サンプルを相手にサーバーを起動します。

```sh
node mcp/server.mjs --db sample/out/jobcontext-sample.sqlite --source-text excerpt --match-resume off
```

サーバーは標準入出力で MCP を話すので、起動するとクライアントを待ちます。ログは標準エラーに出ます。起動したあとのログには、次の行が含まれます。

```
[jobcontext] serving 184 postings from 24 companies in sample/out/jobcontext-sample.sqlite; ai_restricted postings: served; ...
[jobcontext] All companies, job postings and figures on this server are invented: this is fictional sample data. ...
[jobcontext] embedding: the offline stand-in (fake-hash, 64 dimensions), as the vectors of the file were made: nothing is sent anywhere and nothing is paid; ...
```

サンプルの求人は 201 件ですが、サーバーは既定でそのうち 17 件（パート・アルバイトだけの求人と、掲載を止めた求人）を出しません。こうした規則のそれぞれに確かめる材料があるよう、サンプルに入れてあります。サーバーを止めるには、Ctrl-C を押すか、入力を閉じます。MCP クライアントから使うときは、同じコマンドを絶対パスにして、ローカル（stdio）サーバーとして登録してください。

サンプルでは、サーバーのタイトルに「fictional sample data」と出て、ツールが返す回答は、どれも「企業・求人・数字はすべて架空」という上の英文で始まります。ツールが動く前に拒まれたリクエスト（型の合わない引数など）には、プロトコル自身のエラーが返ります。意味で探すツールは、意味ではなく文字の重なりで順位をつけるオフラインの代替品を使うので、手元の外には何も送られません。

## ツール

| ツール | すること |
| --- | --- |
| `job_search_guide` | AI アシスタント向けの使い方ガイドです。何を聞き、どう探し、結果をどう読み、どう示すかを返します。ほかのツールの説明は、すべてここを指しています。 |
| `search_jobs` | 求人のタイトルと本文を、キーワードで探します。 |
| `filter_jobs` | 雇用形態・都道府県・給与・リモート・語学などの条件で、求人を数えて一覧にします。条件は、データベースにそのデータがあるときだけ使えます。 |
| `search_by_meaning` | 探したい仕事についての短い依頼文に、本文が近い順で求人を並べます。 |
| `similar_jobs` | 利用者が気に入った 1〜5 件の求人に似た求人を、データベースにあるベクトルから探します。外には何も送りません。 |
| `get_job` | ID を指定して求人を 1 件読みます。項目、応募資格の行、URL と取得日を返し、`--source-text excerpt` でなければ本文も返します。 |
| `get_company` | 1 社について、データにあることを事実ごとの出典つきで返し、その会社の求人を数えます。 |

フラグなしで起動すると、8 つ目のツール `match_resume` も使えます。利用者が送ると決めたプロフィールに合う順で求人を並べるツールです。`--match-resume off` を付けると外れます。公開サービスでも外しています。

## 設定

| 設定 | 内容 |
| --- | --- |
| `--db <file>` | 配信する SQLite ファイルです。読み取り専用で開きます。必須です。中身に必要なものは [docs/serving-file.md](docs/serving-file.md)（英語）に書いています。 |
| `--source-text full` または `excerpt` | `full`（既定）：`get_job` が求人の本文をページに分けて返します。`excerpt`：項目、短い引用としての応募資格の行、URL と取得日を返し、本文は返しません。`get_company` は企業自身の文章を 1 文に切ります。 |
| `--match-resume on` または `off` | `match_resume` をツールに含めるかどうかです（既定は on）。 |
| `--ai-restricted serve` または `exclude` | AI クローラーを拒むサイトの求人を出すかどうかです。stdio では既定で `serve` です。 |
| `--part-time-only hide` または `show` | パート・アルバイトだけの求人を検索で見つけるかどうかです（既定は隠す。`get_job` ではどちらでも読めます）。 |
| `--leaders show` または `hide` | `get_company` が代表者の名前を出すかどうかです（既定は出す）。 |
| `--http <port>` | stdio の代わりに Streamable HTTP の `/mcp` で同じツールを提供し、ほかのマシンのクライアントから使えるようにします。`--http-host` で指定しない限り 127.0.0.1 で待ち受け、`JC_MCP_TOKEN` に 32 文字以上の秘密の値が必要です。`/mcp` は秘密の値つきのリクエストにだけ答えます。`--access open` で誰にでも答えますが、そのときは 2 つの利用上限（`--daily-limit`、`--per-minute`）をどちらも 0 より大きくする必要があります。`--ai-restricted` で指定しない限り、制限付きの求人は出しません。 |
| 埋め込み | フラグがなければ、依頼文はファイルのベクトルを作ったモデルで埋め込みます。サンプルならオフラインの代替品、実際のベクトルなら Vertex AI です。Vertex AI には費用を払う Google Cloud のプロジェクトを `VECTORS_PROJECT` か `--project` で渡す必要があります。既定のプロジェクトはなく、渡さないと埋め込みの要るツールは断り、`similar_jobs` は動きます。`--fake` を付けると常に代替品を使います。 |

ほとんどの設定は環境変数でも渡せます（`JC_MCP_*`、埋め込みは `VECTORS_*`）。すべての設定は `node mcp/server.mjs --help` で一覧できます。

## 含まれているもの

```
mcp/       サーバー（stdio と HTTP）、ツール、配信用ファイルのビルダー、テスト用フィクスチャ
vectors/   埋め込み：チャンク分け、オフラインの代替品、Vertex AI のクライアント、ベクトル検索
fields/    求人の項目の列と、雇用形態・ページの種類の規則
jobs/      求人の品質ゲートと採用プラットフォームの一覧（ビルダーが使います）
sample/    架空のサンプル：元データ、生成プログラム、データ、データベースのビルダー
scripts/   公開前チェック（リーク検査）とスモークテスト
docs/      サーバーがデータベースから読むものと、それを作るビルダーの説明
.github/   CI とプルリクエストのテンプレート
```

## 含まれていないものと、その理由

- **求人そのもの。** 求人の文章は、それを書いた企業のものです。そのためデータは再配布しません。代わりに [sample/](sample/README.md) の架空サンプルを使います。
- **収集プログラム**（企業の採用ページを読むコード）と、採用管理システムごとの対応部分。公開ベータが安定してから公開する予定です。サイトや採用管理システムがクローラーを拒んだときは、そこからの取得をやめます。それまでに集めた求人には、jobContext での掲載を止めた理由を伝える通知を返します。
- **言語モデルによる項目の抽出、集めたページから元のデータベースを作る規則、運用**（デプロイ、毎週の更新）。どれも後の段階で、それぞれ別に決めます。

これらは非公開のツリーにあり、このリポジトリはそこから書き出しています。変更がどう流れるかは [CONTRIBUTING.md](CONTRIBUTING.md)（英語）に書いています。

## 手伝う

手伝ってくださる方は [CONTRIBUTING.md](CONTRIBUTING.md) をご覧ください。準備のしかた、守ってほしいただ一つのルール、求めている手伝いを書いています。Issue とプルリクエストは日本語でも英語でもかまいません。`good first issue` のラベルが付いた Issue は小さく、ほかと切り離して取り組めます。

セキュリティ上の問題を見つけたときは、公開の Issue にせず、[SECURITY.md](SECURITY.md) の方法で知らせてください。

## ライセンス

| 対象 | ライセンス |
| --- | --- |
| コード：下の 2 つ以外のすべてのファイル | Apache License 2.0（[LICENSE](LICENSE)） |
| サンプルデータ：`sample/data/`、`sample/companies.json`、`sample/fragments/` | CC BY 4.0（[LICENSE-CC-BY-4.0](LICENSE-CC-BY-4.0)）。「jobContext sample data (fictional)」と表示してください |
| 文書：Markdown ファイル（`*.md`） | CC BY 4.0（[LICENSE-CC-BY-4.0](LICENSE-CC-BY-4.0)） |

npm がサーバーのために入れるパッケージとそのライセンスは、[NOTICE](NOTICE) にあります。

データベースに gBizINFO（経済産業省）や「しょくばらぼ」（厚生労働省）のデータがあるとき、サーバーはその値を示すところに、それぞれの利用規約が求める出典表示を付けます。

```
出典：「Gビズインフォ」（経済産業省）（https://info.gbiz.go.jp/）を加工して作成
出典：職場情報総合サイト（しょくばらぼ）（https://shokuba.mhlw.go.jp）を加工して作成
```

サンプルには、どちらのデータも入っていません。架空と印を付けたデータベースでは、サーバーはどちらの出典表示も出さず、どちらのページにもリンクしません。
