# FC27 Update Watch

[futbin.com](https://www.futbin.com/)、[fut.gg](https://www.fut.gg/)、EA公式サイト、
[futwiz.com](https://www.futwiz.com/)、[4gamer.net](https://www.4gamer.net/)、
[fifafutguide.com](https://fifafutguide.com/) を定期的にチェックし、EA SPORTS FC 27 関連の
新着情報（ニュース、パッチノート/タイトルアップデート、SBC、EVO）を検出したら Gmail 経由で
メール通知する仕組みです。GitHub Actions で定期実行します。

## 仕組み

- `fc26_watch/config.py` に監視対象のページと、そのページ内で「新着アイテムへのリンク」を
  見つけるための正規表現パターンを定義しています。
- 実行のたびに各ページを取得し、パターンに一致するリンクを抽出、`state.json` に保存済みの
  URL 一覧と比較して「新しく見つかったリンク」を判定します。
- 新着のうち、タイトルまたは URL に `FC27` / `FC 27` / `FUT27` 等が含まれるものだけを
  メール通知します（`APPLY_FC_VERSION_FILTER=false` で無効化可能。下記「既知の制限」を参照）。
- 初回実行時はメール送信せず、現在存在するリンクをすべて「既知」として `state.json` に
  記録するだけです（そうしないと初回に大量の誤通知が発生するため）。
- `state.json` は GitHub Actions が実行のたびに自動でリポジトリにコミット・push します。
- 重複投稿の防止は二段構えで、ソースの数が増えても自動的に効きます。① `state.json` の
  URL 一覧により、一度投稿したURLは何度実行されても再投稿されません。② 同じニュースが
  複数サイトから別URLで報告された場合に備え、同一バッチ内でタイトルが一致するものは
  1件にまとめます（`fc26_watch/main.py` の `dedupe_by_title`）。
- Discordに投稿するニュースのタイトルは、DeepL APIキー（`DEEPL_API_KEY`）が設定されて
  いれば日本語に自動翻訳されます。**リンク自体は常に原文記事のURLのまま**です。
  未設定の場合は原文タイトルのまま投稿されます。

## セットアップ

### 1. Gmail のアプリパスワードを発行

1. 通知の送信元にする Gmail アカウントで 2 段階認証を有効化
2. https://myaccount.google.com/apppasswords でアプリパスワードを発行（16 桁）

### 2. GitHub Secrets を設定

このリポジトリの `Settings > Secrets and variables > Actions` で以下を登録します。

| Secret 名            | 内容                                             |
| --------------------- | ------------------------------------------------ |
| `GMAIL_USER`          | 送信元の Gmail アドレス                          |
| `GMAIL_APP_PASSWORD`  | 上記で発行したアプリパスワード（16 桁）          |
| `MAIL_TO`             | 通知先メールアドレス（複数はカンマ区切り）       |

### 3. ワークフローを有効化

`.github/workflows/fc26-watch.yml` は日本時間 8:00 / 14:00 / 20:00（6時間おき、1日3回）に
自動実行されます（UTCでは `0 5,11,23 * * *`）。間隔を変えたい場合は `cron` の値を編集してください。

手動実行やデバッグは `Actions` タブ → `FC27 Update Watch` → `Run workflow` から、
`dump_links` / `dry_run` オプション付きで行えます。

## ローカルでの実行・デバッグ

```bash
pip install -r requirements.txt

# 各ソースページで見つかった全リンクと、パターンにマッチしたかどうかを表示する
python -m fc26_watch.main --dump-links

# メール送信・state.json への保存を行わずに動作確認する
GMAIL_USER=... GMAIL_APP_PASSWORD=... MAIL_TO=... \
  python -m fc26_watch.main --dry-run -v
```

## 既知の制限

- 各サイトは公開ニュース API・RSS を提供していないため、HTML 内のリンクを
  URL パターンでスキャンする方式を採っています。サイトの構造が変わるとリンクが検出できなく
  なることがあります。その場合は `--dump-links` で実際のリンク一覧を確認し、
  `fc26_watch/config.py` の `SOURCES` にある `link_pattern` を更新してください。
- **futbin.com と futwiz.com はこのプロジェクトの実行環境からのアクセスをブロックしており
  （403エラー）、常に0件になります。** ボット対策が解除されれば、コード変更なしで自動的に
  拾えるようになるため、そのまま残してあります。
- SBC / EVO のタイトルにはゲームバージョン（`27` など）が含まれないことが多く、
  `APPLY_FC_VERSION_FILTER` が有効だとこれらの新着が通知から漏れる可能性があります。
  SBC/EVO はバージョンを問わず全件通知したい場合は、`fc26_watch/config.py` の該当
  `Source` を分けてフィルタを個別に無効化するか、ワークフローの環境変数で
  `APPLY_FC_VERSION_FILTER=false` を設定してください。
- `FC_VERSION_PATTERN`（`fc26_watch/config.py`）は現在 FC27 関連の新着のみを
  対象にしています。各サイトには過去作（FC26 等）の記事も残っているため、
  それらは自動的にフィルタで除外されます。次のタイトルが出た際はここを
  更新してください。
- スクレイピング元サイトの利用規約・robots.txt の範囲内でご利用ください。
- `link_pattern` は `--dump-links` の実行結果で検証済みです。サイトのマークアップが
  変わって新着が0件になった場合は、同様に `--dump-links` で確認・調整してください。
- 4gamer.net や fifafutguide.com など日本語ソースの記事タイトルは翻訳不要でそのまま
  投稿されます。DeepL による翻訳は、タイトルに日本語が含まれない場合のみ行われます
  （`fc26_watch/translate.py` の `is_japanese`）。

## Discord コミュニティサーバー連携

`fc26_watch` に加えて、FC27 オンラインコミュニティ向けの Discord サーバーを
一括構築し、新着情報を Discord にも自動投稿する機能があります。

### サーバー構成

`fc26_watch/discord_structure.py` に定義されています。

- **雑談**: `クラブ雑談` / `グラウンズ雑談` / `アルティメット雑談` / `自己紹介`
- **お知らせ**:
  - `アップデート情報`（各ソースの一般ニュース・パッチノート。Bot専用・書き込み不可）
  - `EVO情報`（Evolutions。Bot専用・書き込み不可）
  - `選手情報・SBC`（SBC / Objectives。いずれも選手カード獲得手段のため統合。Bot専用・書き込み不可）
  - `EA公式情報`（EA公式サイトのFC27関連アップデート情報。Bot専用・書き込み不可）
  - `トレンド`（X/旧Twitter等で話題のFC27投稿を**運営が手動で**ピックアップして共有する
    チャンネル。他と異なりBot専用ではなく、通常のメンバーも書き込み可能です）
  - `価格トレンド情報`（fut.ggの価格モメンタムデータから、値上がり傾向の選手カードをBotが
    自動検出・投稿する専用チャンネル。Bot専用・書き込み不可。詳細は下記）
  - `運営への報告`（荒らし・迷惑行為・トラブル等を運営に伝えるための通報用チャンネル。
    当初はボイスチャンネルカテゴリにありましたが、お知らせに移動しました）
- **対戦・チームメイト募集**: `クラブ` / `グラウンズ` / `アルティメット`
  の3チャンネル（対戦相手募集・チームメイト募集・対象コンソールは、
  投稿の冒頭にタグを書いてもらう運用にし、チャンネルは分けていません）
- **ボイスチャンネル**: 案内用の `ボイスチャンネル案内`（テキスト）+ `ボイス1` 〜 `ボイス10`
  （Discord APIの制約でボイスチャンネル自体にはトピックを設定できないため、
  使い方の説明はこのテキストチャンネルに集約しています）

新着情報の分類は、各ソースから実際に取得できる URL 構造
（`/evolutions/...` `/sbc/...` `/objectives/...` `/news/...`）を元に
`fc26_watch/fetcher.py` の `categorize_path` で機械的に判定しています
（EA公式ソースの記事は URL に関わらず常に `EA公式情報` に分類されます）。

### トレンドチャンネルについて

Xの投稿検索APIは無料ティアでは利用できず、検索可能な最安プランでも月額$200程度かかるため、
自動化はせず**運営メンバーが手動で投稿する運用**にしています。`トレンド` チャンネルだけは
Bot専用の書き込み制限を外してあるので、話題の投稿のリンクなどを直接貼って共有してください。

### 価格トレンド情報チャンネルについて

`fc26_watch/price_trend.py` が、fut.ggの価格モメンタムAPI（`/api/fut/players/v2/momentum/{時間}/`）
から値上がり傾向の選手カードを検出し、他のお知らせと同じ仕組み（`state.json` でのURL重複排除）で
新着として一度だけ投稿します。

- **期間**: fut.ggのAPIが実際に受け付ける時間は6h/12h/24hのみ（3h/48h/72h/168hは試したところ
  すべて404）。この3つの中で最も平滑化され、タイムゾーンをまたいだ1日分の取引を反映する24hを
  基準に採用しています。
- **イベント急騰の除外（チャートの形を考慮）**: fut.ggは選手ごとの価格履歴チャート自体には
  アクセス制限（署名付きトークンが必要、GG Club等の有料機能向けと見られる）があり取得できな
  かったため、その代わりに6h/12h/24hの3つの期間の値上がり率を組み合わせて「形」を簡易的に判定
  しています。本当に値上がりが続いているカードは、直近6h時点の上昇率 < 12h時点 < 24h時点、と
  時間が長くなるほど上昇率も積み上がっていく形になります（`0 < 6h < 12h < 24h`）。逆にこの形に
  ならないもの（直近の短時間だけで24hの上昇分をほぼ説明できてしまうもの等）は、ニュースやSBC
  要件発表などの一時的な話題に乗っただけの急騰で、既にピークを過ぎているリスクが高いため除外
  します。残るのは、1日を通して値上がりが積み上がり続けているカード＝比較的「失敗しにくい」
  仕込み候補です。
- **その他のフィルタ**: 価格5,000コイン未満の安価なカード（出来高が薄く%が荒れやすい）と、
  200,000コイン（`MOMENTUM_MAX_PRICE`）を超える高額なカードは除外し、誰でも仕込みやすい
  価格帯に絞っています。上位5件（`MOMENTUM_TOP_N`）のみ投稿します。
- **もう1パターン: EVO/SBCリーク情報からの期待銘柄**: 上記の価格データによるピックとは別に、
  このBotが既に巡回している一般ニュース記事（`アップデート情報`/`EA公式情報`。既に確定済みの
  `EVO情報`/`選手情報・SBC`の正式掲載ページは対象外）の見出しを、追加の通信なしでそのまま
  キーワード判定しています。"leak"/"リーク"/"upcoming"等の語と"evolution"/"SBC"等の語の
  **両方**を見出しに含む記事を「EVO/SBCリーク情報」としてこのチャンネルにも転記し、元記事の
  リンクを必ず添えます（リーク元の明示）。本物のXのリーカー（データマイナー）アカウント監視は
  上記「トレンドチャンネルについて」と同じ理由（検索APIが有料）で見送っており、これはあくまで
  既存の巡回記事の見出しに対する単純なキーワード一致です。該当選手名の抽出・断定は行わず、
  リンク先の記事をご自身で確認してください。キーワードは `fc26_watch/config.py` の
  `LEAK_SIGNAL_KEYWORDS` / `LEAK_CONTENT_KEYWORDS` で調整できます。
- **注意点**: あくまで直近の値動きから見た参考情報であり、将来の価格を保証するものではありません。
  購入判断は自己責任でお願いします。また同じ選手カードが再び値上がりしても、一度投稿済み
  （`state.json` に記録済み）のカードは再通知されません。
- 各しきい値は `fc26_watch/config.py` の `MOMENTUM_*` で調整できます。

### ニュースの日本語翻訳について（任意）

`アップデート情報` `EVO情報` `選手情報・SBC` `EA公式情報` に自動投稿されるニュースの
タイトルは、[DeepL API](https://www.deepl.com/ja/pro-api)キー（`DEEPL_API_KEY`）を
Secretsに登録すると日本語に自動翻訳されます（無料プランで利用可能）。**リンク自体は
常に原文記事のURLのまま**です。未設定の場合は原文タイトルのまま投稿されます。

各チャンネルには `fc26_watch/discord_structure.py` の `TOPICS` で定義した
説明文（チャンネルトピック）が設定され、初めて来た人でも各チャンネルの
使い方がわかるようになっています。

`ボイスチャンネル案内` と `運営への報告`、雑談（`クラブ雑談`/`グラウンズ雑談`/
`アルティメット雑談`/`自己紹介`）、お知らせ（`アップデート情報`/`EVO情報`/
`選手情報・SBC`/`EA公式情報`/`トレンド`/`価格トレンド情報`）、および対戦・チームメイト募集
（`クラブ`/`グラウンズ`/`アルティメット`）の各チャンネルは、トピック（短い説明）に
加えて、使い方をまとめた詳しいメッセージ本文を `fc26_watch/announce.py` から
投稿できます（`FC27 Discord Server Setup` ワークフローの `post_voice_guide` /
`post_report_guide` / `post_channel_guides`（雑談・お知らせ分をまとめて投稿） /
`post_recruit_guides`（対戦・チームメイト募集分をまとめて投稿）を
ON にして実行、またはローカルで
`DISCORD_BOT_TOKEN=... python -m fc26_watch.announce <voice_guide|report_guide|channel_guides|recruit_guides>`）。
対戦・チームメイト募集の案内には、一緒にプレイする仲間が見つかった後に
ボイスチャンネルへ移動することを促す文章も含まれています。
文章を修正して**既存の投稿を上書きしたい**場合は、`update_existing_guides` も
あわせてONにする（ローカルなら末尾に `--update` を付ける）と、新規投稿ではなく
既存メッセージの編集になります。

### コンソールロール（PS5/PS4/Switch/Switch2/Xbox/PC）

`fc26_watch/discord_structure.py` の `CONSOLE_ROLES` で6つのロールを定義しており、
`FC27 Discord Server Setup` ワークフロー実行時に自動作成されます（既存ロールがあれば
スキップ、`discord_roles.json` にロールIDを保存）。それぞれ固有の色とアイコン（絵文字）を
持ち、メンバーリストでも別グループとして表示されます（`hoist`設定）。

- ロールを自分に付けたメンバーは、**投稿するメッセージのユーザー名がそのロールの色になる**
  ため、どのコンソールを使っているか一目でわかります。
- サーバーのブーストレベルが対応していれば、メンバーリスト・プロフィールにロールの
  絵文字アイコンも表示されます（対応していない場合は色分けのみになります）。
- 色だけだと見落としやすいため、`hourly_bot.py`（下記）がリアクションに合わせて
  **サーバーニックネームに `[PS5]` のようなタグを自動で付与**します。投稿者本人にも
  見ている人にも、メッセージのたびに使用コンソールがひと目でわかります
  （複数選択時は `[PS5/PC]` のように併記。リアクションを外すとロールとタグの両方が
  自動で外れます）。

**新規参加者に選んでもらう画面について**: Discordの「オンボーディング」機能
（Server Settings > Onboarding）を使うのがもっとも安全・確実です。サーバーの検証レベルや
公開設定に関わる変更を伴うため、意図しない副作用を避ける目的でAPIからの自動設定はせず、
手動セットアップの手順を案内する形にしています（下記チャットの案内を参照）。ロール自体は
既に作成済みなので、オンボーディングの「ロール選択」プロンプトに紐づけるだけで完了します。

### リアクションロール・ウェルカムメッセージ・簡易モデレーション・レベルXP

以下4機能を実装しています（当初MEE6での運用を検討しましたが、これらの
プラグインが有料プラン限定だったため、自前実装に切り替えました）。

- **リアクションロール**: `自己紹介` チャンネル（変更可）にコンソール選択メッセージを
  自動投稿し、リアクションで `PS5`/`PS4`/`Switch`/`Switch2`/`Xbox`/`PC` ロールの
  付与・解除を行います。あわせてサーバーニックネームに `[PS5]` のようなタグを自動で
  付与するので、投稿のたびに使用コンソールが誰の目にもわかります。
- **ウェルカムメッセージ**: 新規メンバー参加時に自動で挨拶メッセージを投稿します。
- **簡易モデレーション**: NGワードを含む投稿・短時間の連続投稿（スパム）を自動削除し、
  警告を重ねると自動タイムアウトします。
- **レベル/XP**: メッセージ投稿ごとにXPを付与し、レベルアップ時に通知します。

SNS通知機能（MEE6のSocialプラグイン相当）は、ご要望により実装していません。

現在は **`fc26_watch/hourly_bot.py`（REST APIのみ・1時間ごとの定期実行）** で
運用します。`.github/workflows/discord-hourly-bot.yml` により、他のワークフロー
同様GitHub Actionsだけで動きます（追加のサーバー契約は不要）。ただし常時接続では
ないため、どの機能も**反応が最大で約1時間遅れます**（新規参加から挨拶まで、
リアクションしてからロール付与まで、NGワード投稿から削除までなど）。少人数の
コミュニティ運営を想定した割り切りです。

将来、常時接続でリアルタイムに反応させたくなった場合のために、同じ4機能を
常時起動プロセスとして実装した `fc26_watch/realtime_bot/`（fly.io等へのデプロイ
用、`Dockerfile`/`Procfile`/[DEPLOY.md](./DEPLOY.md)）も残してあります。現時点では
未デプロイ・未使用です。両実装は `fc26_watch/realtime_bot/config.py` のチューニング
項目（NGワード・XP倍率など）を共有しているので、乗り換える際も環境変数はそのまま
使えます。

#### hourly_bot のセットアップ

1. Discord Developer Portal → 対象アプリ → `Bot` タブ → **Privileged Gateway
   Intents** の `SERVER MEMBERS INTENT` をON（新規参加者を検知するために必要。
   常時接続はしないのでトグルのみでOKです）
2. サーバー側で、Botのロールに以下の権限を追加（既存の `Send Messages`
   `Manage Channels` に加えて）
   - `Manage Roles`（リアクションロールの付与。**Botのロールを対象の6ロール
     （PS5/PS4/Switch/Switch2/Xbox/PC）より上に並び替えてください**）
   - `Manage Nicknames`（コンソールタグをニックネームに付与。同様にBotのロールが
     対象メンバーより上にある必要があります。サーバーオーナーはDiscordの仕様上、
     Botからは変更できません）
   - `Manage Messages`（NGワード/スパムメッセージの削除）
   - `Moderate Members`（タイムアウト）
3. リポジトリの Secrets に `DISCORD_GUILD_ID`（対象サーバーのGuild ID）を追加
   登録（`DISCORD_BOT_TOKEN` は既存のものをそのまま使います）
4. `Actions` タブ → `FC27 Discord Community Bot (Hourly)` → `Run workflow` で
   手動実行して動作確認（以降は毎時0分に自動実行され、`hourly_bot_state.json`
   がリポジトリへ自動コミットされます）

NGワードのデフォルトは最小限のプレースホルダーです。`BOT_NG_WORDS` /
`BOT_NG_WORDS_EXTRA` 環境変数（ワークフローの `env:` に追加）で実際に使う
リストに調整してください（`fc26_watch/realtime_bot/config.py` 参照）。

### セキュリティ監査（サーバーオーナー以外が荒らせないかのチェック）

`fc26_watch/security_audit.py` は、サーバーオーナー以外のロール・チャンネル権限に、
サーバーを乗っ取ったり荒らしたりできてしまう危険な権限（`Administrator` /
`Manage Server` / `Manage Roles` / `Manage Channels` / `Manage Webhooks` /
`Kick`・`Ban` / 他人のメッセージを消せる `Manage Messages` / `@everyone`への
メンション等）が付いていないかを確認する読み取り専用の診断ツールです。**何も変更せず、
レポートを表示するだけ**です。

`Actions` タブ → `FC27 Discord Security Audit` → `Run workflow` で実行し、実行結果
（Actionsのログ）を確認してください。問題が見つかった場合の対処（該当ロールから権限を
外す等）は自動では行わないため、レポートを見てDiscord側で個別に対応してください。

あわせて以下も手動で確認することを推奨します（Botの権限だけでは確認できないため）。
- Server Settings > Invites: 期限・使用回数無制限の招待リンクで身に覚えのないものは削除
- Server Settings > Safety Setup > 認証レベル: `None`/`Low`だと新規・未認証アカウントが
  すぐ参加・投稿できてしまうため、荒らし被害があれば`Medium`以上への引き上げを検討
- Server Settings > Safety Setup > 監査ログ: 不審な操作履歴がないか

### セットアップ

1. [Discord Developer Portal](https://discord.com/developers/applications) で
   アプリケーションと Bot を作成し、Bot トークンを発行。
   Bot 招待時には `Manage Channels`（チャンネル作成）
   `Send Messages` `Embed Links`（通知投稿）権限を付与してください。
2. このリポジトリの Secrets に `DISCORD_BOT_TOKEN` を登録。
3. `Actions` タブ → `FC27 Discord Server Setup` → `Run workflow` から、
   対象サーバーの Guild ID を入力して実行。
   カテゴリ・チャンネルを作成し（既存のものは重複作成せずスキップ）、
   お知らせチャンネルのIDを `discord_channels.json` に保存してリポジトリへ
   自動コミットします。
   `discord_structure.py` を編集してチャンネル構成を変えた場合も、この
   ワークフローを再実行すれば差分だけ反映されます。
   `wipe_existing` を ON にすると、実行前にサーバー内の**既存チャンネル・
   カテゴリを全て削除**してから構築します（メッセージ履歴も含め元に戻せない
   ので、他のBotの設定チャンネル等が残っていないか確認の上ご利用ください）。
4. 以降、`FC27 Update Watch` の定期実行時に、新着情報がメールに加えて
   該当する「お知らせ」チャンネルへ自動投稿されます
   （`DISCORD_BOT_TOKEN` 未設定時は Discord への投稿はスキップされます）。

### ローカルでの実行

```bash
DISCORD_BOT_TOKEN=... DISCORD_GUILD_ID=... python -m fc26_watch.discord_setup
```

## X（旧Twitter）宣伝Bot

`fc26_watch/x_promo.py` が、FC27 Discordコミュニティ（招待リンク
`https://discord.gg/57Fn9e7ft`）への参加を呼びかける宣伝ツイートを
定期的に自動投稿します。`.github/workflows/x-promo-bot.yml` により、
他のBot同様GitHub Actionsだけで動きます（追加のサーバー契約は不要）。

- 投稿頻度は1日1回、日本時間17:00固定です。
- 投稿文は固定テンプレートではなく、**実行のたびにClaude（Anthropic API）が
  新しく考えます**（`fc26_watch/x_promo.py` の `generate_tweet`）。URL・
  ハッシュタグ込みで100字前後、絵文字1〜2個、コミュニティの特徴（ニュース
  自動配信・SBC/EVO情報・対戦相手やチームメイト募集・雑談チャンネルなど）
  から毎回違う切り口を選ぶよう指示しています。招待リンクは常に
  `https://discord.gg/57Fn9e7ft`（Claudeが直接URLを書かず、生成後に
  プレースホルダーへ差し込む形にしているため、リンク自体が誤生成される
  ことはありません）。
- 直近12件の投稿文を `x_promo_state.json` に保存し、次回生成時にプロンプトへ
  渡すことで、似た表現・切り口の連投を避けています。他のstateファイル同様、
  実行のたびにワークフローがリポジトリへ自動コミットします。
- 文章のトーン・制約（文字数、絵文字数、ハッシュタグなど）を変えたい場合は
  `fc26_watch/x_promo.py` の `SYSTEM_PROMPT` を編集してください。招待リンクを
  差し替えたい場合はSecrets/環境変数 `DISCORD_INVITE_URL` を設定します。

### セットアップ

1. [X Developer Portal](https://developer.twitter.com/) でプロジェクト・アプリを
   作成し、アプリの **User authentication settings** で `Read and Write` 権限を
   有効化してください（投稿には書き込み権限が必須です）。
2. アプリの `Keys and tokens` タブから以下4つを発行します。
   - API Key / API Key Secret（Consumer Keys）
   - Access Token / Access Token Secret（**User authentication settings で
     Read and Write を有効にした後に**発行し直してください。先に発行した
     トークンは読み取り専用のままになるため再発行が必要です）
3. [Anthropic Console](https://console.anthropic.com/) でAPIキーを発行します
   （投稿文の生成に使います。使った分だけの従量課金です）。
4. このリポジトリの `Settings > Secrets and variables > Actions` に、以下を
   登録します。

   | Secret 名                | 内容                     |
   | ------------------------- | ------------------------ |
   | `ANTHROPIC_API_KEY`         | Anthropic APIキー         |
   | `X_API_KEY`                | API Key                  |
   | `X_API_SECRET`              | API Key Secret            |
   | `X_ACCESS_TOKEN`            | Access Token              |
   | `X_ACCESS_TOKEN_SECRET`      | Access Token Secret       |

5. `.github/workflows/x-promo-bot.yml` はデフォルトで毎日UTC 08:00
   （日本時間 17:00）に1日1回自動実行されます。頻度を変えたい場合は `cron` の
   値を編集してください（Xの無料/Basicプランには月間の投稿数上限があるため、
   上げすぎないよう [Developer Portal](https://developer.twitter.com/en/portal/dashboard)
   の利用状況欄で上限を確認しながら調整することを推奨します）。
6. 手動実行やデバッグは `Actions` タブ → `X (Twitter) FC27 Discord Promo Bot` →
   `Run workflow` から、`dry_run` オプションを付けて（投稿・state保存なしで
   生成された文面だけ確認）行えます。

### ローカルでの実行・デバッグ

```bash
# 投稿・state保存を行わず、Claudeが生成した文面だけ表示する
ANTHROPIC_API_KEY=... python -m fc26_watch.x_promo --dry-run -v

# 実際に投稿する
ANTHROPIC_API_KEY=... \
  X_API_KEY=... X_API_SECRET=... X_ACCESS_TOKEN=... X_ACCESS_TOKEN_SECRET=... \
  python -m fc26_watch.x_promo -v
```
