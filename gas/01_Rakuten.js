/**
 * プロテイン図鑑 — 楽天市場 価格取得
 *
 * 2026年の楽天ウェブサービス仕様変更に対応した版。
 *   - エンドポイントは openapi.rakuten.co.jp / IchibaItem/Search/20260401
 *   - applicationId（UUID形式）と accessKey の両方が必須
 *   - Origin / Referer ヘッダに「許可されたウェブサイト」のドメインが必要
 *
 * 形態ごとに扱いを変える:
 *   パウダー   … 20gあたり単価で比較。小分け・トライアル・セット販売を除外
 *   スティック … 小分けが本命なので除外を緩める
 *   RTD        … まとめ売りが本命。商品名から入数を抽出して1本単価を出す
 *
 * 用途:
 *   checkCredentials()   … 認証情報が正しいか確認する
 *   checkMaster()        … 商品マスタの健康診断（APIは叩かない）
 *   runSearchTest()      … 検索キーワードが機能するか確認する（上位N件を並べる）
 *   diagnoseProduct()    … 1商品だけを詳しく調べる（0件になる理由を突き止める）
 *   runKeywordTest()     … 手入力キーワードを試す
 *   collectImages()      … 画像候補を並べる
 *   runPriceFetch()      … 本番。ステータス「公開」の商品を価格ログに追記する
 *   createDailyTrigger() … 毎日の自動実行を設定する
 *
 * 事前準備:
 *   GASエディタ → 左下の歯車（プロジェクトの設定）→ スクリプト プロパティ
 *     RAKUTEN_APP_ID       … 楽天管理画面の「アプリケーションID」（UUID形式）
 *     RAKUTEN_ACCESS_KEY   … 同じ画面の「アクセスキー」（pk_ で始まる）
 *     RAKUTEN_AFFILIATE_ID … 楽天アフィリエイトのID（任意・4ブロックの英数字）
 *
 * アフィリエイトIDを入れると、APIが返す商品URLがそのままアフィリエイトリンクになる。
 * 商品ごとに手でリンクを作る必要がないので、毎日の自動更新と両立できる。
 * 入れなくても動く（そのときは報酬が発生しない通常のリンクになる）。
 *
 * ------------------------------------------------------------
 * 2026-09-01 の改訂点（キーワード検証の結果で見つかった穴をふさいだ）
 * ------------------------------------------------------------
 *
 * 1. ふるさと納税がショップ名からしか判別できない件
 *    「千葉県富津市」のような自治体出品は、商品名に「ふるさと納税」と書かれない。
 *    ショップ名が自治体名そのものかどうかを見て除外する。
 *
 * 2. 同一略称の別ブランドを拾う件
 *    「バルクス」で検索すると バルクスポーツ／HALEO が返る。
 *    しかも価格が安いので、そのまま最安値として採用されてしまう。
 *    マスタの「ブランド」列ごとに、混ざってはいけない語を持たせて弾く。
 *
 * 3. 同一ブランドの別ラインを拾う件
 *    WPCの行にWPI（アイソレート）が入る。マスタの「製法」列と突き合わせる。
 *
 * 4. 味の照合がなかった件
 *    チョコレートの行に抹茶・カフェオレが「採用可」で入っていた。
 *    マスタの「味」列と商品名を突き合わせる。
 *
 * 5. 味が選択制の商品を拾う件
 *    「8種類の味から選べる」「フレーバーおまかせ」は、返る価格が
 *    単品価格と一致しない。商品名から選択制を検出して除外する。
 *
 * 6. RTDに容量照合がなかった件
 *    200mlの行に430mlが入りうる状態だった。
 *    430mlはタンパク質15gと30gが混在しているので、外すと単価が2倍ずれる。
 *
 * 7. キーワード検証モードで除外判定が走っていなかった件
 *    商品IDを指定しない行は形態も容量も不明なので、容量照合もパウダー除外も
 *    素通りして全部「採用可」と出ていた（1kgで検索して500gが採用可になっていた）。
 *    商品IDがない場合はキーワード自身から容量・形態・味を推定して照合する。
 *
 * 8. 上位30件が小分け・サンプルで埋まる件
 *    価格の安い順に取っているので、枠が試供品で埋まって本命が入らない。
 *    複数ページを取って母数を増やし、可能ならAPI側でも除外する。
 *
 * ------------------------------------------------------------
 * 除外を強める方向に倒してある理由
 * ------------------------------------------------------------
 * 除外しすぎた場合は「検索テスト」の判定列に理由が出るので目で気づける。
 * 除外し足りない場合は、間違った価格が黙ってサイトに出る。
 * 後者のほうが取り返しがつかないので、迷う場合は除外する側にしてある。
 *
 * 締めすぎて必要な商品まで落ちるときは、CONFIG.STRICT の該当項目を false にすると
 * その判定だけを止められる。1つずつ切って原因を絞り込めるようにしてある。
 */

// ============================================================
// 設定
// ============================================================

/**
 * diagnoseProduct() で調べたい商品ID。
 * 0件になる商品を1つずつここに書き換えて実行する。
 */
const DIAGNOSE_TARGET_ID = 'valx-whey-matcha-1000';

const CONFIG = {
  // 商品マスタのシート名（タブの名前と一致させること）
  MASTER_SHEET_NAME: 'protein-master-template',

  // 出力先のシート名（存在しなければ自動で作られる）
  TEST_SHEET_NAME: '検索テスト',
  PRICE_LOG_SHEET_NAME: '価格ログ',

  // キーワードを試すための入力シートと結果シート
  KEYWORD_INPUT_SHEET_NAME: 'キーワード検証',
  KEYWORD_RESULT_SHEET_NAME: 'キーワード検証結果',

  // 商品画像を目視で確認するためのシート
  IMAGE_CHECK_SHEET_NAME: '画像確認',

  // 画像確認で1商品あたり何件並べるか
  IMAGE_CANDIDATES: 3,

  // 検索テストで何件並べるか
  TEST_HITS: 5,

  // 本番取得で何件取ってから選ぶか（除外が効くので多めに取る）
  FETCH_HITS: 30,

  // 本番取得で何ページまで取るか。
  // 1ページ30件が上限なので、2ページで60件が母数になる。
  // 価格の安い順に取っている都合で、1ページ目が小分け・サンプルで
  // 埋まってしまうことがある。その場合でも2ページ目に本命が入る。
  // 増やすほど実行時間とAPIリクエスト数が増えるので、まずは2で様子を見る。
  FETCH_PAGES: 2,

  // 検索テスト・キーワード検証で何ページまで取るか（確認用なので1で足りる）
  TEST_PAGES: 1,

  // リクエスト間隔（楽天APIは1秒1リクエストが上限。余裕を持たせる）
  REQUEST_INTERVAL_MS: 1200,

  // Origin / Referer に乗せるドメイン。
  // 楽天の管理画面「許可されたウェブサイト」に登録した値と一致させること。
  ORIGIN: 'https://proteinzukan.com',

  // 20gあたり単価の下限。これを下回る結果は小分け・試供品とみなして除外する。
  // 国内で最も安いWPCでも50円前後なので、30円は安全な床。
  MIN_PRICE_PER_20G: 30,

  // 20gあたり単価の上限。これを超える結果はセット販売や別商品とみなす。
  // パウダーとスティックにのみ適用（RTDは構造的に高くなるため対象外）。
  MAX_PRICE_PER_20G: 400,

  // RTDで抽出を許容する入数の範囲。
  // 上限を24本にしているのは、コンビニで買う商品を紹介するページで
  // 「48本入り12,797円」を最安として出しても現実的でないため。
  // 1ケース（24本）までを、買える単位として扱う。
  MIN_QUANTITY: 2,
  MAX_QUANTITY: 24,

  // 容量の一致とみなす誤差。1%か5gの大きいほう。
  // 980gと1000gは別商品として扱いたいので、緩くしすぎない。
  WEIGHT_TOLERANCE_RATIO: 0.01,
  WEIGHT_TOLERANCE_MIN: 5,

  // 商品名に別の味がいくつ並んでいたら「選択制」とみなすか。
  // 「チョコレート ベリー ヨーグルト カフェオレ バナナ 抹茶」のように
  // 味が羅列されている商品ページは、返る価格が単品価格と一致しない。
  MULTI_FLAVOR_THRESHOLD: 4,

  // API側の除外キーワード（NGKeyword）を使うか。
  // 2026年版エンドポイントで対応しているか公式資料で確認できていないため、
  // 拒否された場合は自動でオフにして、GAS側の除外だけで動き続ける。
  USE_API_NG_KEYWORD: true,

  // NGKeyword の長さ上限（半角換算）。全角は2文字として数える。
  NG_KEYWORD_MAX_HALF_WIDTH: 110,

  /**
   * 判定を個別にオン・オフする。
   * 除外されすぎたときは、ここを1つずつ false にして原因を絞り込む。
   */
  STRICT: {
    // ショップ名が自治体名ならふるさと納税として除外する
    SHOP_MUNICIPALITY: true,

    // マスタの「ブランド」と混ざってはいけない語を弾く
    BRAND_NG: true,

    // マスタの「シリーズ」と混ざってはいけない語を弾く
    // （ザバスの Shape&Beauty と MILK PROTEIN 脂肪0 を分ける）
    SERIES_NG: true,

    // マスタの「製法」と矛盾する語を弾く（WPCの行にWPIが入るのを防ぐ）
    METHOD_CONFLICT: true,

    // 味が選択制の商品ページを弾く
    MULTI_FLAVOR: true,

    // マスタの「味」と商品名を突き合わせる
    FLAVOR_MATCH: true,

    // 商品名に味の記載がまったくない場合も除外する。
    // 締めすぎて0件になる商品が出たら、まずここを false にする。
    FLAVOR_REQUIRE_MATCH: true,

    // RTDでも容量（ml）を照合する
    RTD_VOLUME: true,

    // RTDで容量の記載がない商品も除外する。
    // 430mlにタンパク質15gと30gが混在しているため、既定では除外する。
    RTD_REQUIRE_VOLUME: true,

    // 商品名に、目的の容量と違う容量表記が「一緒に」書かれていたら除外する。
    // 「ホエイプロテイン100 リッチショコラ味 980g 明治 サイズ：280g」のように、
    // 旧サイズの文言が残ったまま実際は別容量という誤表記タイトルが実在する。
    // どれか1つでも一致すればOKとしていたため、980gで検索して実物は280gの
    // 商品が「採用可」になり、20gあたり単価が3倍以上安く出ていた事故があった。
    CAPACITY_AMBIGUOUS_REJECT: true
  },

  // 2026年の仕様変更後のエンドポイント
  // 20220601 は 2026/08/17 に廃止済み。20260401 が現行バージョン。
  API_ENDPOINT: 'https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260401'
};

/**
 * NGKeyword が使えるかどうか。
 * 1度でも拒否されたら以降のリクエストでは付けない。
 */
let NG_KEYWORD_SUPPORTED = true;

/**
 * 形態を問わず除外するキーワード。
 * 寄付額を価格として取ってしまう「ふるさと納税」が最も危険。
 */
const COMMON_EXCLUDE_KEYWORDS = [
  'ふるさと納税',
  '寄附',
  '寄付',
  '中古',
  '訳あり',
  '福袋',
  '詰め合わせ',
  'まとめ買い'
];

/**
 * パウダーでのみ除外するキーワード。
 * 小分け・試供品・複数袋セットが最安値として拾われるのを防ぐ。
 * スティックとRTDには適用しない（そちらでは本命になりうるため）。
 */
const POWDER_EXCLUDE_KEYWORDS = [
  'トライアル',
  'お試し',
  '小分け',
  '分包',
  '1食分',
  '一食分',
  '袋セット',
  '種セット',
  'サンプル'
];

/**
 * API側に渡す除外キーワード。
 * 上位30件の枠が試供品や寄付で埋まるのを、取得の段階で減らす狙い。
 *
 * 注意: NGKeyword が AND 条件で解釈される可能性がある（公式資料に明記がない）。
 * その場合ほとんど効かないが、害はない。GAS側の除外は今までどおり全件に走るので、
 * ここが効かなくても判定の精度は落ちない。
 */
const NG_KEYWORD_COMMON = ['ふるさと納税', '中古', '訳あり', '福袋'];
const NG_KEYWORD_POWDER = ['サンプル', 'お試し', '小分け'];

/**
 * ブランドごとに「商品名に入っていたら別物」とみなす語。
 *
 * VALX を「バルクス」で検索すると バルクスポーツ が返る。
 * 価格が安いため、そのまま最安値として採用されてしまう。
 * エクスプロージョンでSMPをWPCとして表示した事故と同じ構図。
 *
 * ブランドを増やしたときは、ここに1行足すか、必要なければ足さなくてよい。
 * 該当がないブランドはこの判定を素通りする。
 */
const BRAND_NG_KEYWORDS = {
  'VALX': ['バルクスポーツ', 'BULKSPORTS', 'BULK SPORTS', 'HALEO', 'ハレオ', 'ビッグホエイ', 'マイプロテイン', 'MYPROTEIN', 'ビーレジェンド'],
  'バルクスポーツ': ['VALX', 'HALEO', 'ハレオ', 'マイプロテイン', 'MYPROTEIN'],
  'エクスプロージョン': ['スキムミルク', 'SMP', 'カゼイン', 'ソイプロテイン', 'マイプロテイン'],
  'ザバス': ['ジュニア', 'ウイダー', 'weider'],
  'DNS': ['ウイダー', 'weider'],
  'マイプロテイン': ['VALX', 'バルクスポーツ', 'ビーレジェンド'],
  'オイコス': ['ダノンビオ', 'ベビーダノン'],
  'グリコ': ['ウイダー']
};

/**
 * 製法ごとに「商品名に入っていたら別ライン」とみなす語。
 * マスタの「製法」列（wpc / wpi / wph / soy / casein / mix）を見る。
 *
 * 大文字小文字は無視して照合する。
 */
const METHOD_CONFLICTS = {
  'wpc': ['WPI', 'アイソレート', 'カゼイン', 'スキムミルク', 'SMP', 'ソイプロテイン', '大豆プロテイン'],
  'wpi': ['WPC', 'コンセントレート', 'カゼイン', 'スキムミルク', 'SMP', 'ソイプロテイン', '大豆プロテイン'],
  'wph': ['WPC', 'WPI', 'カゼイン', 'ソイプロテイン'],
  'soy': ['ホエイプロテイン', 'WPC', 'WPI', 'カゼイン'],
  'casein': ['ホエイプロテイン', 'WPC', 'WPI', 'ソイプロテイン'],
  'mix': []
};

/**
 * 味の表記ゆれ。
 * マスタの「味」列の値をキーに、商品名で使われうる表記を並べる。
 *
 * 「ミルク」と「プレーン」は他の語の一部として出てくるので特別扱いしている。
 * 「ミルクプロテイン」「ミルクチョコレート」に反応させないため、
 * ミルクは「ミルク風味」「ミルク味」のように後ろに語が付く形だけを認める。
 */
const FLAVOR_ALIASES = {
  'チョコレート': ['チョコレート', 'チョコ', 'ショコラ', 'CHOCOLATE', 'CHOCO'],
  'ミルクチョコレート': ['ミルクチョコ', 'チョコレート', 'チョコ', 'CHOCOLATE'],
  'ダブルチョコレート': ['ダブルチョコ', 'チョコレート', 'チョコ'],
  'ココア': ['ココア', 'COCOA'],
  'バニラ': ['バニラ', 'VANILLA'],
  'リッチバニラ': ['リッチバニラ', 'バニラ', 'VANILLA'],
  // ザバス ミルクプロテイン 200ml では「イチゴ風味」と「ストロベリー風味」が
  // 別商品として並んでいて、タンパク質量が 15g と 20g で違う。
  // ここを相互に別名として持たせると、15gの行が20gの商品を拾って
  // 単価が3割ずれる。同じ味に見えても混ぜないこと。
  'ストロベリー': ['ストロベリー', 'STRAWBERRY'],
  'イチゴ': ['イチゴ', 'いちご', '苺'],
  'バナナ': ['バナナ', 'BANANA'],
  'ヨーグルト': ['ヨーグルト', 'YOGURT', 'YOGHURT'],
  'カフェオレ': ['カフェオレ', 'カフェ・オレ', 'カフェオーレ'],
  'カフェラテ': ['カフェラテ', 'カフェ・ラテ', 'LATTE'],
  '抹茶': ['抹茶', 'MATCHA', '宇治'],
  'ミルクティー': ['ミルクティー', 'ミルクティ', 'ロイヤルミルクティー'],
  'ピーチ': ['ピーチ', '白桃', '桃', 'PEACH'],
  'キウイ': ['キウイ', 'KIWI'],
  'ライチ': ['ライチ', 'LYCHEE'],
  'マンゴー': ['マンゴー', 'MANGO'],
  'アーモンド': ['アーモンド', 'ALMOND'],
  'キャラメル': ['キャラメル', 'CARAMEL'],
  'レモン': ['レモン', 'LEMON'],
  'マスカット': ['マスカット', 'MUSCAT'],
  'ベリー': ['ベリー', 'BERRY'],
  'コーヒー': ['コーヒー', '珈琲', 'COFFEE'],
  'ミルク': ['ミルク風味', 'ミルク味', 'ミルクテイスト'],
  'プレーン': ['プレーン', 'ノンフレーバー', 'ナチュラル', 'PLAIN', 'NATURAL']
};

/**
 * 「選択制の商品ページ」を検出するために数える味の語。
 *
 * 「ミルク」「プレーン」は他の語の一部として出やすいので数に入れない。
 * ここに並んだ語が CONFIG.MULTI_FLAVOR_THRESHOLD 種類以上ある商品名は、
 * 味を選ばせるページとみなして除外する。
 */
const FLAVOR_TOKENS_FOR_COUNT = [
  'チョコ', 'ココア', 'バニラ', 'ストロベリー', 'いちご', 'イチゴ', 'バナナ',
  'ヨーグルト', 'カフェオレ', 'カフェラテ', '抹茶', 'ミルクティー', 'ピーチ',
  'キウイ', 'ライチ', 'マンゴー', 'アーモンド', 'キャラメル', 'レモン',
  'マスカット', 'ベリー', 'コーヒー', 'メロン', 'ぶどう', 'グレープ',
  'パイン', 'ラムネ', 'サイダー', 'コーラ', 'あずき', 'きなこ'
];

/**
 * 味が選択制であることを示す語。
 * 1つでも入っていれば、味の数を数えるまでもなく除外する。
 *
 * 「シリーズ」を入れているのは、マイプロテインの
 * 「（チョコレート・フルーツシリーズ）1kg」のような
 * 商品群まとめページを弾くため。
 * これで落としたくない商品が出たら、この配列から外す。
 */
const MULTI_FLAVOR_MARKERS = [
  '選べる',
  '選べます',
  'お好きな',
  'おまかせ',
  'お任せ',
  'その他のフレーバー',
  'フレーバーおまかせ',
  '各種',
  '全種類',
  '種類の味',
  '種類から',
  '種類より',
  'シリーズ',
  '味を選択',
  'フレーバー選択',
  'アソート',
  'バラエティ',
  '飲み比べ',
  '味比べ'
];

/**
 * 味の末尾に付くが、商品名では省略されることがある語。
 *
 * グリコの「マイルドカカオ微糖」「コーヒー微糖」は、
 * ショップによっては「マイルドカカオ」までしか書かない。
 * 末尾のこれらを外した形も一致とみなす。
 *
 * 甘さ違いで別商品が存在する場合は、下の FLAVOR_CONFLICTS で
 * 取り違えを防ぐこと（例: 微糖版が砂糖不使用版を拾わないようにする）。
 */
const OPTIONAL_FLAVOR_SUFFIXES = ['微糖', '加糖', '無糖', '低糖'];

/**
 * 「目的の味が書いてあっても、この語が併記されていたら別商品」という組み合わせ。
 *
 * ザバス200mlの「イチゴ風味(15g)」と「ストロベリー風味(20g)」は別商品だが、
 * ショップの商品名には検索対策で両方の語が入ることがある。
 *   例: 「ミルクプロテイン15g … イチゴ風味 … ストロベリー」
 * 味の一致だけを見ると20gの行がこの15g品を拾い、単価が3割低く出る。
 *
 * グリコは同じ味で微糖版と砂糖不使用版があるため、そちらも分ける。
 */
const FLAVOR_CONFLICTS = {
  'ストロベリー': ['イチゴ', 'いちご', '苺'],
  'イチゴ': ['ストロベリー', 'STRAWBERRY'],
  'ナッツミックス': ['砂糖不使用'],
  'マイルドカカオ微糖': ['砂糖不使用'],
  'コーヒー微糖': ['砂糖不使用']
};

/**
 * シリーズごとに「商品名に入っていたら別ライン」とみなす語。
 * マスタの「シリーズ」列と完全一致で引く。
 *
 * ザバスには MILK PROTEIN 脂肪0 のほかに Shape&Beauty、BIOPRO、
 * のむヨーグルトなど、容量も味も似た別ラインがある。
 * ブランドはどれも「ザバス」なので、ブランド単位では分けられない。
 *
 * 将来そのラインの商品をマスタに足すときは、ここから該当語を外すこと。
 */
const SERIES_NG_KEYWORDS = {
  'ミルクプロテイン 脂肪0': ['Shape&Beauty', 'シェイプ&ビューティー', 'のむヨーグルト', 'BIOPRO', 'ビオプロ'],
  'のむヨーグルト': ['BIOPRO', 'ビオプロ', 'Shape&Beauty'],
  'BIOPRO': ['のむヨーグルト', 'Shape&Beauty'],
  'プロテイン 脂肪0': ['ミルクプロテイン', 'MILK PROTEIN']
};

// 商品マスタから読む列（ヘッダー名で探すので、列の順番が変わっても動く）
const MASTER_COLUMNS = {
  productId: '商品ID',
  brand: 'ブランド',
  series: 'シリーズ',
  flavor: '味',
  form: '形態',
  capacity: '容量g',
  servingSize: '1食あたりg',
  proteinPerServing: 'タンパク質g/食',
  keyword: '検索キーワード',
  status: 'ステータス'
};

/**
 * あれば読むが、無くても止めない列。
 * 「製法」はマスタに後から足した列なので、無い環境でも動くようにしておく。
 */
const OPTIONAL_MASTER_COLUMNS = {
  method: '製法'
};

// ============================================================
// 公開関数
// ============================================================

/**
 * 認証情報の確認。
 * 実際にAPIを1回だけ叩いて、通るかどうかを見る。
 * 商品マスタもシートも触らない。
 */
function checkCredentials() {
  const credentials = getCredentials_();

  Logger.log('--- スクリプトプロパティの状態 ---');
  Logger.log('アプリID 文字数: ' + credentials.appId.length);
  Logger.log('アプリID 先頭8文字: ' + credentials.appId.slice(0, 8));
  Logger.log('アクセスキー 文字数: ' + credentials.accessKey.length);
  Logger.log('アフィリエイトID: ' + (credentials.affiliateId
    ? '設定あり（' + credentials.affiliateId.split('.').length + 'ブロック）'
    : '未設定 — 報酬は発生しません'));
  Logger.log('Origin: ' + CONFIG.ORIGIN);
  Logger.log('エンドポイント: ' + CONFIG.API_ENDPOINT);

  Logger.log('--- テストリクエスト ---');

  try {
    const items = searchRakuten_(credentials, 'ザバス ホエイプロテイン', 3, { pages: 1 });
    Logger.log('成功。' + items.length + '件ヒットしました。');

    items.forEach(function (item, index) {
      Logger.log((index + 1) + '位: ' + item.cleanName + ' / ' + item.itemPrice + '円 / ' + item.shopName);
    });

    Logger.log('NGKeyword: ' + (NG_KEYWORD_SUPPORTED ? '使用可' : '拒否されたため未使用'));

    return '認証に成功しました。runSearchTest を実行してください。';
  } catch (e) {
    Logger.log('失敗: ' + e.message);
    return '認証に失敗しました: ' + e.message;
  }
}

/**
 * 商品マスタの健康診断。APIは叩かない。
 * 商品IDの重複、容量の入力ミス、必須項目の欠けを一覧にする。
 *
 * 価格取得の前にこれを実行しておくと、
 * 「静かに間違った価格が出る」事故を先に潰せる。
 */
function checkMaster() {
  const products = readMaster_(false);

  Logger.log('--- 商品マスタの状態 ---');
  Logger.log('読み込んだ行数: ' + products.length);

  const noKeyword = [];
  const noCapacity = [];
  const noProtein = [];
  const noFlavor = [];
  const noBrand = [];
  const noMethod = [];

  products.forEach(function (product) {
    if (!product.keyword) {
      noKeyword.push(product.productId);
    }
    if (!product.capacity) {
      noCapacity.push(product.productId);
    }
    if (!product.totalProtein) {
      noProtein.push(product.productId);
    }
    if (!product.flavor) {
      noFlavor.push(product.productId);
    }
    if (!product.brand) {
      noBrand.push(product.productId);
    }
    if (!product.method) {
      noMethod.push(product.productId);
    }
  });

  if (noKeyword.length > 0) {
    Logger.log('検索キーワード未入力 ' + noKeyword.length + '件: ' + noKeyword.join(', '));
  }

  if (noCapacity.length > 0) {
    Logger.log('容量g 未入力 ' + noCapacity.length + '件: ' + noCapacity.join(', '));
  }

  if (noProtein.length > 0) {
    Logger.log('1袋のタンパク質が計算できない ' + noProtein.length + '件: ' + noProtein.join(', '));
  }

  // 以下は止めるほどではないが、判定が1つ効かなくなるので知らせる
  if (noFlavor.length > 0) {
    Logger.log('味 未入力 ' + noFlavor.length + '件（味の照合が効きません）: ' + noFlavor.join(', '));
  }

  if (noBrand.length > 0) {
    Logger.log('ブランド 未入力 ' + noBrand.length + '件（別ブランド除外が効きません）: ' + noBrand.join(', '));
  }

  if (noMethod.length > 0) {
    Logger.log('製法 未入力 ' + noMethod.length + '件（別ライン除外が効きません）: ' + noMethod.join(', '));
  }

  if (noKeyword.length === 0 && noCapacity.length === 0 && noProtein.length === 0 &&
      noFlavor.length === 0 && noBrand.length === 0 && noMethod.length === 0) {
    Logger.log('欠けている項目はありません。');
  }

  return '商品マスタの点検が終わりました。実行ログを確認してください。';
}

/**
 * 1商品だけを詳しく調べる。
 * ファイル冒頭の DIAGNOSE_TARGET_ID を書き換えてから実行する。
 *
 * 本番と同じ件数（FETCH_HITS × FETCH_PAGES）を取り、
 * 1件ずつ「商品名 / 価格 / 判定」をログに出す。
 * 「採用できる結果が0件」の原因を目で確かめるための関数。
 *
 * 価格ログには一切書き込まない。
 */
function diagnoseProduct(productId) {
  const targetId = String(productId || DIAGNOSE_TARGET_ID).trim();

  if (!targetId) {
    throw new Error('調べたい商品IDを DIAGNOSE_TARGET_ID に書いてください。');
  }

  const credentials = getCredentials_();
  const products = readMaster_(false);

  let product = null;

  for (let i = 0; i < products.length; i++) {
    if (products[i].productId === targetId) {
      product = products[i];
      break;
    }
  }

  if (!product) {
    throw new Error('商品マスタに見つかりません: ' + targetId);
  }

  Logger.log('--- 対象商品 ---');
  Logger.log('商品ID: ' + product.productId);
  Logger.log('表示名: ' + buildDisplayName_(product));
  Logger.log('ブランド: ' + (product.brand || '(未入力)'));
  Logger.log('味: ' + (product.flavor || '(未入力)'));
  Logger.log('製法: ' + (product.method || '(未入力)'));
  Logger.log('形態: ' + product.form);
  Logger.log('容量: ' + (product.capacity === null ? '(未入力)' : product.capacity + 'g'));
  Logger.log('1食あたり: ' + (product.servingSize === null ? '(未入力)' : product.servingSize + 'g'));
  Logger.log('タンパク質/食: ' + (product.proteinPerServing === null ? '(未入力)' : product.proteinPerServing + 'g'));
  Logger.log('1袋のタンパク質: ' + (product.totalProtein === null ? '(計算できない)' : Math.round(product.totalProtein) + 'g'));
  Logger.log('ステータス: ' + product.status);
  Logger.log('検索キーワード: ' + (product.keyword || '(未入力)'));

  if (!product.keyword) {
    return '検索キーワードが未入力です。マスタに入れてから再実行してください。';
  }

  const items = searchRakuten_(credentials, product.keyword, CONFIG.FETCH_HITS, {
    pages: CONFIG.FETCH_PAGES,
    ngKeyword: buildNgKeyword_(product.form)
  });

  Logger.log('--- 検索結果 ' + items.length + '件 ---');

  if (items.length === 0) {
    Logger.log('楽天がこのキーワードで何も返しませんでした。キーワードを見直してください。');
    return 'ヒット0件でした。検索キーワードを見直してください。';
  }

  const reasons = {};
  let okCount = 0;

  items.forEach(function (item, index) {
    const evaluated = evaluateItem_(product, item);
    const verdict = evaluated.rejectReason || '★採用可';

    if (evaluated.rejectReason) {
      reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
    } else {
      okCount++;
    }

    Logger.log(
      (index + 1) + '位 | ' + item.itemPrice + '円 | ' +
      (evaluated.pricePer20g === null ? '20g単価-' : '20g ' + evaluated.pricePer20g + '円') + ' | ' +
      verdict +
      '\n      ' + item.cleanName +
      '\n      ショップ: ' + item.shopName +
      '\n      名前から読めた容量: ' + (extractAllSizes_(item.cleanName).join(' / ') || '(なし)')
    );
  });

  Logger.log('--- 集計 ---');
  Logger.log('採用可: ' + okCount + '件');

  Object.keys(reasons).forEach(function (reason) {
    Logger.log(reason + ': ' + reasons[reason] + '件');
  });

  return targetId + ' の診断が終わりました。実行ログを確認してください。';
}

/**
 * 検索テスト。
 * 商品マスタの全行について、楽天の検索結果 上位N件をそのまま並べる。
 * 除外判定の結果も列に出すので、フィルタが効きすぎていないか確認できる。
 * 価格ログには一切書き込まない。
 */
function runSearchTest() {
  const credentials = getCredentials_();
  const products = readMaster_(false);

  if (products.length === 0) {
    throw new Error('商品マスタに行がありません。シート名の設定を確認してください: ' + CONFIG.MASTER_SHEET_NAME);
  }

  const rows = [];
  const errors = [];

  products.forEach(function (product) {
    if (!product.keyword) {
      rows.push([
        product.productId, buildDisplayName_(product), product.form,
        '(検索キーワード未入力)', '', '', '', '', '', '', '', '', '', ''
      ]);
      return;
    }

    let items;
    try {
      items = searchRakuten_(credentials, product.keyword, CONFIG.TEST_HITS, {
        pages: CONFIG.TEST_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      errors.push(product.productId + ': ' + e.message);
      rows.push([
        product.productId, buildDisplayName_(product), product.form,
        product.keyword, '', 'エラー: ' + e.message, '', '', '', '', '', '', '', ''
      ]);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    if (items.length === 0) {
      rows.push([
        product.productId, buildDisplayName_(product), product.form,
        product.keyword, '', '(ヒット0件)', '', '', '', '', '', '', '', ''
      ]);
    } else {
      items.forEach(function (item, index) {
        const evaluated = evaluateItem_(product, item);

        rows.push([
          product.productId,
          buildDisplayName_(product),
          product.form,
          product.keyword,
          index + 1,
          item.cleanName,
          item.shopName,
          item.itemPrice,
          item.postage,
          evaluated.quantity === null ? '' : evaluated.quantity,
          evaluated.pricePerUnit === null ? '' : evaluated.pricePerUnit,
          evaluated.pricePer20g === null ? '' : evaluated.pricePer20g,
          evaluated.rejectReason || '採用可',
          evaluated.matchNote
        ]);
      });
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  });

  const header = [
    '商品ID', '表示名', '形態', '検索キーワード', '順位',
    '楽天での商品名', 'ショップ名', '価格', '送料', '入数',
    '1本あたり', '20gあたり', '判定', '照合した条件'
  ];

  writeSheet_(CONFIG.TEST_SHEET_NAME, header, rows);

  const message = '検索テスト完了: ' + products.length + '商品 / ' + rows.length + '行' +
    (errors.length > 0 ? '\nエラー ' + errors.length + '件:\n' + errors.slice(0, 5).join('\n') : '');
  Logger.log(message);
  return message;
}

/**
 * キーワード検証シートを用意する。
 * 既にあれば作らない。中身は消さない。
 */
function setupKeywordTest() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = spreadsheet.getSheetByName(CONFIG.KEYWORD_INPUT_SHEET_NAME);

  if (sheet) {
    Logger.log('シートは既にあります: ' + CONFIG.KEYWORD_INPUT_SHEET_NAME);
    return 'シートは既にあります。A列に商品ID（任意）、B列に試したいキーワードを入れてください。';
  }

  sheet = spreadsheet.insertSheet(CONFIG.KEYWORD_INPUT_SHEET_NAME);

  const header = ['商品ID（任意）', '試したい検索キーワード', 'メモ'];
  sheet.getRange(1, 1, 1, header.length).setValues([header]);
  sheet.getRange(1, 1, 1, header.length).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 200);
  sheet.setColumnWidth(2, 360);
  sheet.setColumnWidth(3, 240);

  const examples = [
    ['valx-whey-choco-1000', 'VALX ホエイプロテイン 1kg チョコレート', '商品IDありで実行するとブランドと製法まで照合される'],
    ['', 'VALX ホエイプロテイン 1kg チョコレート', '商品IDなし。キーワードから容量と味を推定して判定する'],
    ['', 'グロング ホエイプロテイン100 ベーシック 1kg', '容量が合わない結果が除外されるか見る']
  ];

  sheet.getRange(2, 1, examples.length, 3).setValues(examples);

  Logger.log('シートを作りました: ' + CONFIG.KEYWORD_INPUT_SHEET_NAME);
  return 'キーワード検証シートを作りました。B列にキーワードを追記して runKeywordTest を実行してください。';
}

/**
 * キーワード検証。
 * 「キーワード検証」シートのB列に書いたキーワードで検索し、
 * 結果を「キーワード検証結果」シートに並べる。
 *
 * 商品マスタは読むだけで書き換えない。価格ログにも書かない。
 *
 * A列に商品IDを入れておくと、その商品として評価（除外判定・単価計算）した結果が出る。
 * A列が空のときは、キーワード自身から容量・形態・味を推定して照合する。
 * 推定できた内容は「照合した条件」列に出るので、何と比べた結果なのかが分かる。
 *
 * 以前は商品IDがないと容量照合もパウダー除外も走らず、
 * 1kgで検索して500gが返っても「採用可」と出ていた。
 */
function runKeywordTest() {
  const credentials = getCredentials_();
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const inputSheet = spreadsheet.getSheetByName(CONFIG.KEYWORD_INPUT_SHEET_NAME);

  if (!inputSheet) {
    throw new Error('シートがありません。先に setupKeywordTest を実行してください: ' + CONFIG.KEYWORD_INPUT_SHEET_NAME);
  }

  const inputValues = inputSheet.getDataRange().getValues();

  if (inputValues.length < 2) {
    throw new Error('キーワードが入力されていません。B列に試したいキーワードを入れてください。');
  }

  // 商品マスタを商品IDで引けるようにしておく
  const masterMap = {};
  readMaster_(false).forEach(function (product) {
    masterMap[product.productId] = product;
  });

  const rows = [];

  for (let i = 1; i < inputValues.length; i++) {
    const productId = String(inputValues[i][0]).trim();
    const keyword = String(inputValues[i][1]).trim();

    if (!keyword) {
      continue;
    }

    // 商品IDが指定されていればその商品として評価する。
    // 指定がなければキーワードから容量・形態・味を推定した仮商品として評価する。
    const product = masterMap[productId] || buildProductFromKeyword_(keyword, productId);

    let items;
    try {
      items = searchRakuten_(credentials, keyword, CONFIG.TEST_HITS, {
        pages: CONFIG.TEST_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      rows.push([keyword, product.productId, '', 'エラー: ' + e.message, '', '', '', '', '', '']);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      continue;
    }

    if (items.length === 0) {
      rows.push([keyword, product.productId, '', '(ヒット0件)', '', '', '', '', '', describeProduct_(product)]);
    } else {
      items.forEach(function (item, index) {
        const evaluated = evaluateItem_(product, item);

        rows.push([
          keyword,
          product.productId,
          index + 1,
          item.cleanName,
          item.itemPrice,
          item.postage,
          item.shopName,
          evaluated.pricePer20g === null ? '' : evaluated.pricePer20g,
          evaluated.rejectReason || '採用可',
          evaluated.matchNote || describeProduct_(product)
        ]);
      });
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  }

  const header = [
    '検索キーワード', '商品ID', '順位', '楽天での商品名',
    '価格', '送料', 'ショップ名', '20gあたり', '判定', '照合した条件'
  ];

  writeSheet_(CONFIG.KEYWORD_RESULT_SHEET_NAME, header, rows);

  const message = 'キーワード検証完了: ' + rows.length + '行';
  Logger.log(message);
  return message;
}

/**
 * 商品画像の確認。
 * 各商品について、採用候補の上位数件の画像をシートに並べる。
 * IMAGE関数で埋め込むので、シートを開けばそのまま目で見て判断できる。
 *
 * マスタも価格ログも書き換えない。
 */
function collectImages() {
  const credentials = getCredentials_();
  const products = readMaster_(false);

  if (products.length === 0) {
    throw new Error('商品マスタに行がありません。');
  }

  const rows = [];

  products.forEach(function (product) {
    if (!product.keyword) {
      return;
    }

    let items;
    try {
      items = searchRakuten_(credentials, product.keyword, CONFIG.TEST_HITS, {
        pages: CONFIG.TEST_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      rows.push([product.productId, buildDisplayName_(product), '', '', 'エラー: ' + e.message, '', '']);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    // 除外されない候補を優先し、足りなければ除外されたものも見せる
    const ok = [];
    const ng = [];

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);
      (evaluated.rejectReason ? ng : ok).push({ item: item, reason: evaluated.rejectReason });
    });

    const picked = ok.concat(ng).slice(0, CONFIG.IMAGE_CANDIDATES);

    if (picked.length === 0) {
      rows.push([product.productId, buildDisplayName_(product), '', '', '(ヒット0件)', '', '']);
    } else {
      picked.forEach(function (p, index) {
        rows.push([
          product.productId,
          buildDisplayName_(product),
          index + 1,
          p.item.imageUrl ? '=IMAGE("' + p.item.imageUrl + '",1)' : '(画像なし)',
          p.item.cleanName,
          p.item.shopName,
          p.reason || '採用可'
        ]);
      });
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  });

  const header = ['商品ID', '表示名', '順位', '画像', '楽天での商品名', 'ショップ名', '判定'];

  writeSheet_(CONFIG.IMAGE_CHECK_SHEET_NAME, header, rows);

  // 画像が潰れないよう行の高さと列幅を広げる
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.IMAGE_CHECK_SHEET_NAME);

  if (sheet && rows.length > 0) {
    sheet.setRowHeights(2, rows.length, 110);
    sheet.setColumnWidth(4, 130);
    sheet.setColumnWidth(5, 380);
    sheet.setColumnWidth(2, 200);
  }

  const message = '画像確認シートを作りました: ' + rows.length + '行';
  Logger.log(message);
  return message;
}

/**
 * 本番の価格取得。
 * ステータスが「公開」の商品だけを対象に、採用できる結果を1件選んで価格ログへ追記する。
 * 既存の行は消さない。毎日追記していくことで価格推移が溜まる。
 *
 * 0件になった商品については、どの除外条件で何件落ちたかを添えてログに出す。
 * 「採用できる結果が0件」だけでは、キーワードを直すのか容量を直すのか判断できないため。
 */
function runPriceFetch() {
  const credentials = getCredentials_();
  const products = readMaster_(true);

  if (products.length === 0) {
    Logger.log('ステータスが「公開」の商品がありません。処理を終了します。');
    return 'ステータス「公開」の商品が0件のため、何も取得しませんでした。';
  }

  const timestamp = new Date();
  const rows = [];
  const skipped = [];

  products.forEach(function (product) {
    if (!product.keyword) {
      skipped.push(product.productId + ': 検索キーワード未入力');
      return;
    }

    let items;
    try {
      items = searchRakuten_(credentials, product.keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      skipped.push(product.productId + ': ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    const candidates = [];
    const reasons = {};

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);

      if (!evaluated.rejectReason) {
        candidates.push({ item: item, evaluated: evaluated });
      } else {
        reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
      }
    });

    if (candidates.length === 0) {
      skipped.push(
        product.productId + ': 採用できる結果が0件 ' +
        summarizeReasons_(reasons, items.length)
      );
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    const best = selectBest_(product, candidates);

    rows.push([
      product.productId,
      '楽天市場',
      product.form,
      best.item.itemPrice,
      best.item.postage,
      best.evaluated.quantity === null ? '' : best.evaluated.quantity,
      best.evaluated.pricePerUnit === null ? '' : best.evaluated.pricePerUnit,
      best.evaluated.pricePer20g === null ? '' : best.evaluated.pricePer20g,
      timestamp,
      best.item.itemUrl,
      best.item.imageUrl,
      best.item.cleanName,
      best.item.shopName
    ]);

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  });

  const header = [
    '商品ID', 'モール', '形態', '価格', '送料', '入数', '1本あたり', '20gあたり',
    '取得日時', 'URL', '画像URL', '楽天での商品名', 'ショップ名'
  ];

  appendToSheet_(CONFIG.PRICE_LOG_SHEET_NAME, header, rows);

  const message = '価格取得完了: ' + rows.length + '件を追記' +
    (skipped.length > 0 ? '\nスキップ ' + skipped.length + '件:\n' + skipped.join('\n') : '');
  Logger.log(message);
  return message;
}

/**
 * 【2026-09-23 訂正】毎日の自動実行の本体は、この関数ではなく
 * jobFetchAndBuild（"04 build.js"）を指すトリガーが毎朝5:12に
 * GASのトリガー画面（コードではなく手動）で既に設定されている。
 * runPriceFetch と buildAllPages を続けて呼ぶので、これ1本で足りる。
 * このcreateDailyTrigger/deleteDailyTriggerは、その存在に気づかず
 * 2026-09-22に誤って作った重複トリガーを消すためだけに使い、
 * 役目は終わっている（もう実行しない）。
 */
function createDailyTrigger() {
  deleteDailyTrigger();

  ScriptApp.newTrigger('runPriceFetch')
    .timeBased()
    .atHour(6)
    .everyDays(1)
    .create();

  ScriptApp.newTrigger('buildAllPages')
    .timeBased()
    .atHour(7)
    .everyDays(1)
    .create();

  Logger.log('毎日6時台（価格取得）・7時台（サイト反映）の自動実行を設定しました。');
  return '毎日6時台（価格取得）・7時台（サイト反映）の自動実行を設定しました。';
}

/**
 * createDailyTrigger で誤って作った runPriceFetch / buildAllPages の
 * 個別トリガーを消す。jobFetchAndBuild のトリガー（GASのトリガー画面で
 * 手動設定、毎朝5:12）はハンドラ名が違うので消えない。
 */
function deleteDailyTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  let count = 0;

  triggers.forEach(function (trigger) {
    const fn = trigger.getHandlerFunction();
    if (fn === 'runPriceFetch' || fn === 'buildAllPages') {
      ScriptApp.deleteTrigger(trigger);
      count++;
    }
  });

  Logger.log('自動実行を ' + count + '件 解除しました。');
  return '自動実行を ' + count + '件 解除しました。';
}

/**
 * 【2026-09-24 追加】buildAllPagesの追いトリガーを設定する。
 *
 * 根本原因: buildAllPages は1回の実行で最大60ページしかアップロードしない
 * （BUILD.MAX_UPLOADS_PER_RUN、GASの実行時間制限に収めるための上限）。
 * 商品数が56件まで増え、価格が毎日ほぼ全商品ぶん変わるため、
 * 記事(13)+商品ページ(56)+トップ/ブランド/製法等(十数件)の合計が
 * 60件を超える日が普通に発生するようになった。
 * jobFetchAndBuild（毎朝5:12、runPriceFetch→buildAllPagesの順で実行）は
 * 「完了」と表示されるが、実際には上限に達して一部のページ
 * （最悪の場合トップページ自体）が古いまま止まっていた。
 *
 * 対策は2段構え。
 *   1. pages配列の並び順を直し、トップページ・ブランド別・製法別など
 *      軽くて重要なページを商品個別ページより先にアップロードするように
 *      した（"04 build.js" buildAllPages）。これでトップページは
 *      上限に達しても必ず更新される。
 *   2. それでも商品ページ側が上限で止まった日のために、buildAllPages
 *      だけを追加で5:35・5:50に走らせ、続きから拾わせる（ビルド記録の
 *      ハッシュ比較で、前回アップロード済みのページは自動でスキップされる
 *      ので、2回・3回叩いても無駄な二重アップロードにはならない）。
 *      1回のjobFetchAndBuild実行内でループ再試行しない理由は、
 *      runPriceFetch自体が3〜5分かかり、GASの1回の実行時間制限
 *      （6分）に収まらなくなるリスクがあるため。別トリガーとして
 *      時間をずらすほうが安全。
 */
function createBuildFollowUpTriggers() {
  deleteBuildFollowUpTriggers();

  ScriptApp.newTrigger('buildAllPages')
    .timeBased()
    .atHour(5)
    .nearMinute(35)
    .everyDays(1)
    .create();

  ScriptApp.newTrigger('buildAllPages')
    .timeBased()
    .atHour(5)
    .nearMinute(50)
    .everyDays(1)
    .create();

  Logger.log('buildAllPagesの追いトリガー（5:35台・5:50台）を設定しました。');
  return 'buildAllPagesの追いトリガー（5:35台・5:50台）を設定しました。';
}

/**
 * createBuildFollowUpTriggers で作った2つの追いトリガーだけを消す。
 * jobFetchAndBuild（毎朝5:12、GASのトリガー画面で手動設定）は消えない。
 * 注意: 手動で他にbuildAllPagesのトリガーを足している場合、
 * ハンドラ名だけでは区別できずそれも一緒に消えるので、
 * トリガー画面で本数を確認してから使うこと。
 */
function deleteBuildFollowUpTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  let count = 0;

  triggers.forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'buildAllPages' && trigger.getTriggerSource() === ScriptApp.TriggerSource.CLOCK) {
      ScriptApp.deleteTrigger(trigger);
      count++;
    }
  });

  Logger.log('buildAllPagesの時間主導型トリガーを ' + count + '件 解除しました。');
  return 'buildAllPagesの時間主導型トリガーを ' + count + '件 解除しました。';
}

// ============================================================
// 判定ロジック
// ============================================================

/**
 * 検索結果1件を商品マスタの情報と突き合わせて評価する。
 *
 * 戻り値:
 *   quantity      … RTDの入数（抽出できなければ null）
 *   pricePerUnit  … RTDの1本あたり価格（同上）
 *   pricePer20g   … タンパク質20gあたりの価格（計算できなければ null）
 *   rejectReason  … 除外する理由。空文字なら採用可
 *   matchNote     … 何と照合した結果なのか（シートで目視確認するため）
 *
 * 判定の順番には意味がある。
 * ショップ名・ブランド・選択制を先に落とさないと、
 * 容量と味がたまたま一致して通り抜ける。
 */
function evaluateItem_(product, item) {
  const result = {
    quantity: null,
    pricePerUnit: null,
    pricePer20g: null,
    rejectReason: '',
    matchNote: ''
  };

  const name = item.cleanName;
  const notes = [];

  // --- 1. ショップ名による除外（ふるさと納税） ---
  // 自治体の出品は商品名に「ふるさと納税」と書かれないことがある。
  // 「千葉県富津市」のように、ショップ名が自治体名そのものになっている。
  if (CONFIG.STRICT.SHOP_MUNICIPALITY && isMunicipalityShop_(item.shopName)) {
    result.rejectReason = '除外: 自治体の出品（ふるさと納税の疑い）';
    return result;
  }

  // --- 2. 形態を問わない除外（商品名） ---
  const commonHit = findKeyword_(name, COMMON_EXCLUDE_KEYWORDS);
  if (commonHit) {
    result.rejectReason = '除外: ' + commonHit;
    return result;
  }

  // --- 3. 別ブランドの除外 ---
  // 「バルクス」で バルクスポーツ が返るような取り違えを防ぐ。
  if (CONFIG.STRICT.BRAND_NG && product.brand) {
    const brandHit = findBrandNg_(product.brand, name);

    if (brandHit) {
      result.rejectReason = '除外: 別ブランド（' + brandHit + '）';
      return result;
    }

    notes.push('ブランド:' + product.brand);
  }

  // --- 4. 別ラインの除外 ---
  // 同じブランドでも、ザバスの Shape&Beauty のように
  // 容量も味も同じで中身が違うラインがある。
  if (CONFIG.STRICT.SERIES_NG && product.series) {
    const seriesHit = findSeriesNg_(product.series, name);

    if (seriesHit) {
      result.rejectReason = '除外: 別ライン（' + seriesHit + '）';
      return result;
    }
  }

  // WPCの行にWPI（アイソレート）が入るのを防ぐ。
  if (CONFIG.STRICT.METHOD_CONFLICT && product.method) {
    const methodHit = findMethodConflict_(product.method, name);

    if (methodHit) {
      result.rejectReason = '除外: 別ライン（' + methodHit + '）';
      return result;
    }

    notes.push('製法:' + product.method);
  }

  // --- 5. 味が選択制の商品ページを除外 ---
  // 「8種類の味から選べる」「フレーバーおまかせ」は
  // APIが返す代表価格が単品価格と一致しない。
  if (CONFIG.STRICT.MULTI_FLAVOR) {
    const multiHit = detectMultiFlavor_(name);

    if (multiHit) {
      result.rejectReason = '除外: 味が選択制（' + multiHit + '）';
      return result;
    }
  }

  // --- 6. 味の照合 ---
  if (CONFIG.STRICT.FLAVOR_MATCH && product.flavor) {
    const flavorMatch = matchFlavor_(name, product.flavor);

    if (flavorMatch === 'conflict') {
      result.rejectReason = '除外: 別の味が併記（別商品の疑い）';
      return result;
    }

    if (flavorMatch === 'mismatch') {
      result.rejectReason = '除外: 味が違う';
      return result;
    }

    if (flavorMatch === 'unknown') {
      if (CONFIG.STRICT.FLAVOR_REQUIRE_MATCH) {
        result.rejectReason = '除外: 味の記載なし';
        return result;
      }
    } else {
      notes.push('味:' + product.flavor);
    }
  }

  // --- 7. 形態ごとの判定 ---
  if (product.form === 'RTD') {
    const caseCount = extractCaseCount_(name);

    if (caseCount) {
      result.rejectReason = '除外: ' + caseCount + 'ケースまとめ売り';
      return result;
    }

    result.quantity = extractQuantity_(name);

    if (result.quantity === null) {
      // 入数が読めない、または多すぎるRTDは採用しない
      result.rejectReason = '除外: 入数不明または多すぎる';
      return result;
    }

    // RTDにも容量照合を入れる。
    // 200mlの行に430mlが入ると、430mlはタンパク質15gと30gが混在しているため
    // 単価が2倍ずれる。以前はここが素通りだった。
    if (CONFIG.STRICT.RTD_VOLUME && product.capacity) {
      const volumeMatch = matchCapacity_(name, product.capacity);

      if (volumeMatch === 'mismatch') {
        result.rejectReason = '除外: 容量が違う';
        return result;
      }

      if (volumeMatch === 'unknown' && CONFIG.STRICT.RTD_REQUIRE_VOLUME) {
        result.rejectReason = '除外: 容量の記載なし';
        return result;
      }

      if (volumeMatch === 'ok') {
        notes.push('容量:' + product.capacity);
      }
    }

    result.pricePerUnit = Math.round(item.itemPrice / result.quantity);

    // 1本あたりの、タンパク質20gあたり価格。
    // RTDは容量＝1食分なので totalProtein は1本のタンパク質量と等しい。
    // 以前はここが空欄のまま価格ログに書かれていた。
    if (product.totalProtein) {
      result.pricePer20g = Math.round(result.pricePerUnit / product.totalProtein * 20 * 10) / 10;
    }

    notes.push('入数:' + result.quantity);
    result.matchNote = notes.join(' / ');
    return result;
  }

  // パウダーは小分け・セットを除外する
  if (product.form === 'パウダー') {
    const powderHit = findKeyword_(name, POWDER_EXCLUDE_KEYWORDS);
    if (powderHit) {
      result.rejectReason = '除外: ' + powderHit;
      return result;
    }
  }

  // 複数袋のまとめ売りは1袋の価格ではないので採用しない
  const packCount = extractPackCount_(name);
  if (packCount) {
    result.rejectReason = '除外: ' + packCount + '袋まとめ売り';
    return result;
  }

  // 容量が一致するかを確かめる。
  // 単価の下限だけでは、中途半端に高い小容量品が通り抜けてしまう。
  const weightMatch = matchCapacity_(name, product.capacity);

  if (weightMatch === 'mismatch') {
    result.rejectReason = '除外: 容量が違う';
    return result;
  }

  if (weightMatch === 'unknown' && product.capacity) {
    result.rejectReason = '除外: 容量の記載なし';
    return result;
  }

  if (weightMatch === 'ok') {
    notes.push('容量:' + product.capacity);
  }

  // --- 8. 20gあたり単価の足切り ---
  if (product.totalProtein) {
    result.pricePer20g = Math.round(item.itemPrice / product.totalProtein * 20 * 10) / 10;

    if (result.pricePer20g < CONFIG.MIN_PRICE_PER_20G) {
      result.rejectReason = '除外: 単価が安すぎる（小分けの疑い）';
      return result;
    }

    if (result.pricePer20g > CONFIG.MAX_PRICE_PER_20G) {
      result.rejectReason = '除外: 単価が高すぎる（セット販売の疑い）';
      return result;
    }
  }

  result.matchNote = notes.join(' / ');
  return result;
}

/**
 * ショップ名が自治体名そのものかどうか。
 *
 * 楽天のふるさと納税の出品は、ショップ名が「千葉県富津市」「北海道白糠町」の
 * ように自治体名だけになっている。商品名からは判別できないので、ここで見る。
 *
 * 「楽天市場店」には「市」が含まれるため、単純に「市」で判定すると
 * ほとんどの正規店を巻き込んでしまう。
 * 店舗名によく出る語が含まれていたら、その時点で自治体ではないと判断する。
 */
function isMunicipalityShop_(shopName) {
  const name = String(shopName || '').trim();

  if (!name) {
    return false;
  }

  // 名前に直接書いてある場合
  if (name.indexOf('ふるさと納税') !== -1 || name.indexOf('ふるさとチョイス') !== -1) {
    return true;
  }

  // 店舗であることを示す語があれば自治体ではない
  if (/(店|ショップ|ストア|市場|商店|株式会社|有限会社|オンライン|SHOP|STORE|shop|store)/.test(name)) {
    return false;
  }

  // 自治体名にしては長すぎるものは除く
  if (name.length > 12) {
    return false;
  }

  // 「（都道府県）＋市区町村」または「市区町村」だけの形
  return /^(北海道|東京都|京都府|大阪府|.{2,3}県)?.{1,8}[市区町村]$/.test(name);
}

/**
 * ブランドに対して、混ざってはいけない語が商品名にあるか。
 * 見つかればその語を返す。なければ空文字。
 */
function findBrandNg_(brand, name) {
  const key = String(brand || '').trim();

  if (!key || !BRAND_NG_KEYWORDS[key]) {
    return '';
  }

  return findKeywordCI_(name, BRAND_NG_KEYWORDS[key]);
}

/**
 * シリーズに対して、混ざってはいけない語が商品名にあるか。
 * 見つかればその語を返す。なければ空文字。
 *
 * ブランドが同じでもラインが違う商品を弾くために使う。
 * ザバスの Shape&Beauty は MILK PROTEIN 脂肪0 と容量も味も同じだが、
 * タンパク質量が違うため、混ざると単価がずれる。
 */
function findSeriesNg_(series, name) {
  const key = String(series || '').trim();

  if (!key || !SERIES_NG_KEYWORDS[key]) {
    return '';
  }

  return findKeywordCI_(name, SERIES_NG_KEYWORDS[key]);
}

/**
 * 製法に対して、矛盾する語が商品名にあるか。
 * 見つかればその語を返す。なければ空文字。
 */
function findMethodConflict_(method, name) {
  const key = String(method || '').trim().toLowerCase();

  if (!key || !METHOD_CONFLICTS[key]) {
    return '';
  }

  return findKeywordCI_(name, METHOD_CONFLICTS[key]);
}

/**
 * 商品名が「味を選ばせるページ」かどうか。
 * 該当すればその根拠を返す。なければ空文字。
 *
 * 2通りで見る。
 *   1. 「選べる」「おまかせ」など、選択制であることを示す語がある
 *   2. 味の名前が閾値以上の種類だけ並んでいる
 */
function detectMultiFlavor_(name) {
  const marker = findKeyword_(name, MULTI_FLAVOR_MARKERS);

  if (marker) {
    return marker;
  }

  // 「2種セット各12本」のように、味の数が閾値未満でも詰め合わせだと
  // 分かる表記がある。「N種」+「セット」の組み合わせを別途検出する。
  // （「各12本」だけでは通常のRTDケース売りと区別できないため、
  // 「N種」の有無を条件にしている）
  const setMatch = String(name).match(/(\d+)\s*種(?:類)?\s*(?:セット|詰め合わせ|アソート)/);
  if (setMatch && Number(setMatch[1]) >= 2) {
    return setMatch[1] + '種セット';
  }

  // 長い語から順に消しながら数える。
  // そうしないと「ストロベリー」が「ベリー」にも当たって2種類と数えてしまう。
  const sorted = FLAVOR_TOKENS_FOR_COUNT.slice().sort(function (a, b) {
    return b.length - a.length;
  });

  let rest = String(name);
  let count = 0;

  sorted.forEach(function (token) {
    if (rest.indexOf(token) !== -1) {
      count++;
      rest = rest.split(token).join(' ');
    }
  });

  if (count >= CONFIG.MULTI_FLAVOR_THRESHOLD) {
    return '味' + count + '種類';
  }

  return '';
}

/**
 * マスタの味と商品名を突き合わせる。
 *
 * 戻り値:
 *   'ok'       … 一致
 *   'conflict' … 目的の味はあるが、別商品を示す語も併記されている
 *   'mismatch' … 別の味
 *   'unknown'  … 味の記載なし
 *
 * 'conflict' を分けているのは、ザバス200mlのイチゴ(15g)とストロベリー(20g)の
 * ように、ショップが検索対策で両方の語を商品名に入れる場合があるため。
 * 味の一致だけを見ると、20gの行が15gの商品を拾って単価が3割低く出る。
 */
function matchFlavor_(name, flavor) {
  const aliases = flavorAliases_(flavor);

  if (aliases.length === 0) {
    return 'unknown';
  }

  const normalizedName = normalizeForMatch_(name);
  const normalizedAliases = aliases.map(normalizeForMatch_);

  let hasTarget = false;

  for (let i = 0; i < normalizedAliases.length; i++) {
    if (normalizedName.indexOf(normalizedAliases[i]) !== -1) {
      hasTarget = true;
      break;
    }
  }

  // 別商品を示す語が併記されていないか。
  // 目的の味があっても、こちらがあれば別商品を疑う。
  const conflicts = FLAVOR_CONFLICTS[flavorKey_(flavor)];

  if (conflicts) {
    for (let i = 0; i < conflicts.length; i++) {
      if (normalizedName.indexOf(normalizeForMatch_(conflicts[i])) !== -1) {
        // 目的の味が無いなら、ただの別商品。理由を分けておく。
        return hasTarget ? 'conflict' : 'mismatch';
      }
    }
  }

  if (hasTarget) {
    return 'ok';
  }

  // 目的の味は無い。別の味が書いてあるなら別商品と判断する。
  //
  // 数え上げ用の配列（FLAVOR_TOKENS_FOR_COUNT）だけでは足りない。
  // 「プレーン」「ナチュラル」はそこに入れていないため、
  // チョコレートの行にプレーンが来ても「記載なし」になってしまう。
  // 表記ゆれの一覧そのものを引いて、別の味かどうかを見る。
  const keys = Object.keys(FLAVOR_ALIASES);

  for (let i = 0; i < keys.length; i++) {
    const others = FLAVOR_ALIASES[keys[i]];

    for (let j = 0; j < others.length; j++) {
      const token = normalizeForMatch_(others[j]);

      // 目的の味と同じ表記は数えない（ミルクチョコとチョコレートなど）
      if (normalizedAliases.indexOf(token) !== -1) {
        continue;
      }

      if (normalizedName.indexOf(token) !== -1) {
        return 'mismatch';
      }
    }
  }

  for (let i = 0; i < FLAVOR_TOKENS_FOR_COUNT.length; i++) {
    const token = normalizeForMatch_(FLAVOR_TOKENS_FOR_COUNT[i]);

    if (normalizedAliases.indexOf(token) !== -1) {
      continue;
    }

    if (normalizedName.indexOf(token) !== -1) {
      return 'mismatch';
    }
  }

  return 'unknown';
}

/**
 * マスタの味から、接尾語を落とした引き当て用のキーを作る。
 * FLAVOR_ALIASES と FLAVOR_CONFLICTS はこのキーで引く。
 */
function flavorKey_(flavor) {
  return String(flavor || '')
    .trim()
    .replace(/(風味|テイスト|フレーバー|味)$/, '')
    .replace(/[\s\u3000]+/g, '')
    .trim();
}

/**
 * マスタの味の値から、商品名で使われうる表記の一覧を作る。
 * 「味」「風味」「フレーバー」などの接尾語は落としてから引く。
 *
 * 末尾が「微糖」などの場合は、それを外した形も候補に入れる。
 * ショップが「マイルドカカオ微糖」を「マイルドカカオ」としか書かないため。
 */
function flavorAliases_(flavor) {
  const raw = String(flavor || '').trim();

  if (!raw) {
    return [];
  }

  const normalized = flavorKey_(raw);

  if (!normalized) {
    return [];
  }

  let aliases;

  if (FLAVOR_ALIASES[normalized]) {
    aliases = FLAVOR_ALIASES[normalized].slice();
  } else if (FLAVOR_ALIASES[raw]) {
    aliases = FLAVOR_ALIASES[raw].slice();
  } else {
    // 一覧に無い味は、その語そのものを探す
    aliases = [normalized];
  }

  // 「微糖」などを外した形も一致とみなす
  for (let i = 0; i < OPTIONAL_FLAVOR_SUFFIXES.length; i++) {
    const suffix = OPTIONAL_FLAVOR_SUFFIXES[i];

    if (normalized.length > suffix.length &&
        normalized.slice(-suffix.length) === suffix) {
      const base = normalized.slice(0, normalized.length - suffix.length);

      if (base && aliases.indexOf(base) === -1) {
        aliases.push(base);
      }
    }
  }

  return aliases;
}

/**
 * 商品名の容量が、マスタの容量と一致するか。
 * パウダー（g / kg）とRTD（ml / cc / L）の両方を見る。
 *
 * 戻り値: 'ok' 一致 / 'mismatch' 別容量 / 'unknown' 記載なし
 *
 * 記載が無いものを 'ok' にすると、何グラムか分からないまま
 * 単価を計算することになるので、必ず区別する。
 *
 * 飲料は 1ml をおよそ 1g として扱う。
 * マスタの「容量g」にmlの数値を入れている運用に合わせている。
 */
function matchCapacity_(name, capacity) {
  if (!capacity) {
    return 'unknown';
  }

  const sizes = extractAllSizes_(name);

  if (sizes.length === 0) {
    return 'unknown';
  }

  const tolerance = Math.max(CONFIG.WEIGHT_TOLERANCE_MIN, capacity * CONFIG.WEIGHT_TOLERANCE_RATIO);

  const matches = sizes.filter(function (s) { return Math.abs(s - capacity) <= tolerance; });

  if (matches.length === 0) {
    return 'mismatch';
  }

  // 目的の容量と一致する表記があっても、それと違う容量表記が
  // 商品名に一緒に書かれている場合は、旧サイズが残った誤表記の疑いがある。
  // 「迷ったら除外」の方針に合わせ、一致以外の表記が無いときだけ 'ok' とする。
  if (CONFIG.STRICT.CAPACITY_AMBIGUOUS_REJECT) {
    const others = sizes.filter(function (s) { return Math.abs(s - capacity) > tolerance; });
    if (others.length > 0) {
      return 'mismatch';
    }
  }

  return 'ok';
}

/**
 * 旧関数名の互換。他ファイルから呼ばれていても動くように残してある。
 */
function matchWeight_(name, capacity) {
  return matchCapacity_(name, capacity);
}

/**
 * 商品名に書かれている容量をすべて拾う。
 * 重さ（g / kg）と容量（ml / cc / L）の両方を、g換算の数値で返す。
 */
function extractAllSizes_(name) {
  return extractWeights_(name).concat(extractVolumes_(name));
}

/**
 * 商品名に書かれている重さをすべて拾う（グラム換算）。
 * 「1000g」「1kg」「2.27kg」「1,000g」などに対応する。
 */
function extractWeights_(name) {
  const found = [];
  const text = String(name);
  const re = /(\d+(?:[.,]\d+)?)\s*(kg|g)(?![a-z])/gi;
  let m;

  while ((m = re.exec(text)) !== null) {
    const value = parseFloat(m[1].replace(/,/g, ''));

    if (!isFinite(value) || value <= 0) continue;

    const grams = m[2].toLowerCase() === 'kg' ? value * 1000 : value;

    // 「高吸収タンパク質18g」「プロテイン20g」のような、容量ではなく
    // タンパク質量を指す「Ng」表記を容量として拾わないようにする。
    // これを拾うと、直前の CAPACITY_AMBIGUOUS_REJECT の判定で
    // 正しい容量の商品まで「容量が違う」として除外してしまう。
    //
    // 「プロテイン」は「ホエイ プロテイン 1kg」のようにスペースを挟んで
    // 商品名の一部になっていることも多く、直前の語のつながりだけでは
    // 見分けがつかない。そこで、1食分のタンパク質量として現実的な
    // 50g以下のときだけ「タンパク質を指している疑いあり」として見る
    // （容量が50g以下の商品は他の除外条件で弾かれることが多く、
    // ここで見逃しても実害は小さい）。
    if (grams <= 50) {
      const before = text.slice(Math.max(0, m.index - 12), m.index);
      if (/(タンパク質|たんぱく質|蛋白質|プロテイン|protein)\s*$/i.test(before)) {
        continue;
      }
    }

    found.push(grams);
  }

  return found;
}

/**
 * 商品名に書かれている容量をすべて拾う（ml換算）。
 * 「430ml」「1リットル」「200cc」などに対応する。
 *
 * 単独の半角「L」は「XL」「4L」など別の意味で使われることがあるので見ない。
 * ドリンクの商品名はほぼ ml 表記なので、それで足りる。
 */
function extractVolumes_(name) {
  const found = [];
  const text = String(name);
  let m;

  const mlRe = /(\d+(?:[.,]\d+)?)\s*(ml|mL|ML|Ml|cc|ミリリットル)/g;

  while ((m = mlRe.exec(text)) !== null) {
    const value = parseFloat(m[1].replace(/,/g, ''));
    if (isFinite(value) && value > 0) {
      found.push(value);
    }
  }

  const literRe = /(\d+(?:[.,]\d+)?)\s*(リットル|ℓ|Ｌ)/g;

  while ((m = literRe.exec(text)) !== null) {
    const value = parseFloat(m[1].replace(/,/g, ''));
    if (isFinite(value) && value > 0) {
      found.push(value * 1000);
    }
  }

  return found;
}

/**
 * 商品名から入数を抽出する。
 * 「430ml×12本」「24本入り」「12本セット」などの表記に対応する。
 * 誤抽出を避けるため、範囲外の数値は採用しない。
 *
 * 「本」だけでなく「個」「パック」「缶」も見る。
 * ザバス ミルクプロテインの200ml紙パックは、楽天では
 * 「プロテイン15g 3個」「6個」「12個」の形で売られていて、
 * 「本」だけを見ていた頃はこれが全部「入数不明」で落ちていた。
 *
 * 「紙パック」は数字が前に付かないので、数字を必須にしている
 * このパターンには当たらない。
 */
function extractQuantity_(name) {
  const patterns = [
    /(\d+)\s*本入/,
    /[×xX＊*]\s*(\d+)\s*本/,
    /(\d+)\s*本\s*セット/,
    /(\d+)\s*本/,
    /(\d+)\s*個入/,
    /[×xX＊*]\s*(\d+)\s*個/,
    /(\d+)\s*個\s*セット/,
    /(\d+)\s*個/,
    /(\d+)\s*缶入/,
    /[×xX＊*]\s*(\d+)\s*缶/,
    /(\d+)\s*缶/,
    /(\d+)\s*パック入/,
    /[×xX＊*]\s*(\d+)\s*パック/,
    /(\d+)\s*パック\s*セット/,
    /[×xX＊*]\s*(\d+)(?!\d)/
  ];

  for (let i = 0; i < patterns.length; i++) {
    const matched = name.match(patterns[i]);

    if (matched) {
      const value = parseInt(matched[1], 10);

      if (value >= CONFIG.MIN_QUANTITY && value <= CONFIG.MAX_QUANTITY) {
        return value;
      }
    }
  }

  return null;
}

/**
 * 商品名から「複数ケース」を読み取る。
 * 「2ケース」「3ケース選べる」など。1ケースは対象外。
 *
 * 入数の抽出だけだと「240ml×24本×2ケース」で24を拾ってしまい、
 * 実際の48本と食い違うので、ケース数を別に見る。
 */
function extractCaseCount_(name) {
  const matched = String(name).match(/(\d+)\s*ケース/);

  if (matched) {
    const value = parseInt(matched[1], 10);
    if (value >= 2 && value <= 20) return value;
  }

  return null;
}

/**
 * 商品名から「複数袋まとめ売り」を読み取る。
 * 「1kg×3袋」「2袋セット」など。1袋は対象外。
 */
function extractPackCount_(name) {
  const patterns = [
    /[×xX＊*]\s*(\d+)\s*袋/,
    /(\d+)\s*袋\s*セット/,
    /(\d+)\s*個\s*セット/
  ];

  for (let i = 0; i < patterns.length; i++) {
    const matched = String(name).match(patterns[i]);

    if (matched) {
      const value = parseInt(matched[1], 10);
      if (value >= 2 && value <= 30) return value;
    }
  }

  return null;
}

/**
 * 商品名から店舗の販促文言を取り除く。
 * 【最大10万P当選★要エントリー★8/20〜8/31】のような、
 * 時期が来れば消える文字列をそのまま保存しないための処理。
 * ただし【700g】のように括弧内に容量表記が書かれているケースがあるため、
 * 容量らしき数字+単位（g/kg/ml/L）を含む括弧は、括弧記号だけ外して中身は残す。
 */
function cleanItemName_(name) {
  const keepIfCapacity = function (match, inner) {
    return /\d+\s*(?:kg|g|ml|l)\b/i.test(inner) ? inner : '';
  };
  return String(name)
    .replace(/【([^】]*)】/g, keepIfCapacity)
    .replace(/\[([^\]]*)\]/g, keepIfCapacity)
    .replace(/［([^］]*)］/g, keepIfCapacity)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 文字列に含まれる最初の該当キーワードを返す。含まなければ空文字。
 */
function findKeyword_(text, keywords) {
  for (let i = 0; i < keywords.length; i++) {
    if (text.indexOf(keywords[i]) !== -1) {
      return keywords[i];
    }
  }

  return '';
}

/**
 * 照合用に文字列をそろえる。
 * 全角英数と記号を半角にし、空白を取り除き、大文字にする。
 *
 * 楽天の商品名は表記が揺れる。
 *   「ヘーゼルナッツ＆チョコ」と「ヘーゼルナッツ&チョコ」
 *   「コーヒー微糖」と「＜コーヒー 微糖＞」
 * これらを同じものとして扱わないと、正しい商品を取りこぼす。
 */
function normalizeForMatch_(text) {
  return String(text)
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    })
    .replace(/＆/g, '&')
    .replace(/／/g, '/')
    .replace(/＜/g, '<')
    .replace(/＞/g, '>')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/[\s\u3000・･]+/g, '')
    .toUpperCase();
}

/**
 * 大文字小文字・全角半角・空白を区別せずに探す版。
 * 「WPI」と「wpi」、「HALEO」と「Haleo」、
 * 「Shape&Beauty」と「Shape＆Beauty」を同じものとして扱う。
 */
function findKeywordCI_(text, keywords) {
  const normalizedText = normalizeForMatch_(text);

  for (let i = 0; i < keywords.length; i++) {
    if (normalizedText.indexOf(normalizeForMatch_(keywords[i])) !== -1) {
      return keywords[i];
    }
  }

  return '';
}

/**
 * 除外理由の集計を、ログ1行に収まる文字列にまとめる。
 * 件数の多い順に最大4種類まで並べる。
 */
function summarizeReasons_(reasons, totalHits) {
  const keys = Object.keys(reasons);

  if (keys.length === 0) {
    return '（検索' + totalHits + '件 / 除外理由なし＝ヒット自体が0件）';
  }

  keys.sort(function (a, b) {
    return reasons[b] - reasons[a];
  });

  const parts = keys.slice(0, 4).map(function (key) {
    return key + ' ' + reasons[key] + '件';
  });

  return '（検索' + totalHits + '件 / ' + parts.join('、') + '）';
}

/**
 * 採用候補から1件を選ぶ。
 * RTDは1本あたりが最安のもの、それ以外は総額が最安のもの。
 */
function selectBest_(product, candidates) {
  if (product.form === 'RTD') {
    return candidates.reduce(function (min, current) {
      return current.evaluated.pricePerUnit < min.evaluated.pricePerUnit ? current : min;
    }, candidates[0]);
  }

  return candidates.reduce(function (min, current) {
    return current.item.itemPrice < min.item.itemPrice ? current : min;
  }, candidates[0]);
}

// ============================================================
// キーワードから商品情報を推定する（キーワード検証用）
// ============================================================

/**
 * 商品IDが指定されていないキーワード検証行のために、
 * キーワード自身から容量・形態・味を推定した仮の商品を作る。
 *
 * これが無いと、容量照合もパウダー除外も走らないまま
 * 全件が「採用可」と出て、テストの意味が無くなる。
 *
 * ブランドと製法は推定しない。
 * 「バルクス」がVALXなのかバルクスポーツなのかは文字列からは決められないので、
 * 推測で除外するより、判定を効かせないほうが誤解が少ない。
 * ブランドの取り違えまで確かめたいときは、A列に商品IDを入れて実行する。
 */
function buildProductFromKeyword_(keyword, productId) {
  const weights = extractWeights_(keyword);
  const volumes = extractVolumes_(keyword);

  let form = '';
  let capacity = null;

  if (volumes.length > 0) {
    form = 'RTD';
    capacity = volumes[0];
  } else if (weights.length > 0) {
    form = 'パウダー';
    capacity = weights[0];
  }

  // 「本」が入っていればドリンクとみなす
  if (!form && /\d+\s*本/.test(keyword)) {
    form = 'RTD';
  }

  return {
    productId: productId || '(未指定)',
    brand: '',
    series: '',
    flavor: detectFlavorInText_(keyword),
    method: '',
    form: form,
    capacity: capacity,
    servingSize: null,
    proteinPerServing: null,
    keyword: keyword,
    status: '',
    totalProtein: null,
    inferred: true
  };
}

/**
 * 文字列に含まれる味の名前を1つ返す。見つからなければ空文字。
 * キーワードから味を推定するために使う。
 */
function detectFlavorInText_(text) {
  const keys = Object.keys(FLAVOR_ALIASES);
  const upperText = String(text).toUpperCase();

  for (let i = 0; i < keys.length; i++) {
    const aliases = FLAVOR_ALIASES[keys[i]];

    for (let j = 0; j < aliases.length; j++) {
      if (upperText.indexOf(String(aliases[j]).toUpperCase()) !== -1) {
        return keys[i];
      }
    }
  }

  return '';
}

/**
 * 何と照合したのかを1行で説明する。
 * キーワード検証の結果シートで、判定の根拠を目で追えるようにするため。
 */
function describeProduct_(product) {
  const parts = [];

  if (product.form) parts.push('形態:' + product.form);
  if (product.capacity) parts.push('容量:' + product.capacity);
  if (product.flavor) parts.push('味:' + product.flavor);
  if (product.brand) parts.push('ブランド:' + product.brand);
  if (product.method) parts.push('製法:' + product.method);

  if (parts.length === 0) {
    return product.inferred ? 'キーワードから何も推定できず（共通除外のみ）' : '';
  }

  return (product.inferred ? '推定 ' : '') + parts.join(' / ');
}

// ============================================================
// 内部関数
// ============================================================

/**
 * スクリプトプロパティから認証情報を取り出す。
 * 前後の空白や改行は自動で除去する。
 */
function getCredentials_() {
  const properties = PropertiesService.getScriptProperties();
  const appId = properties.getProperty('RAKUTEN_APP_ID');
  const accessKey = properties.getProperty('RAKUTEN_ACCESS_KEY');

  if (!appId) {
    throw new Error(
      'アプリケーションIDが設定されていません。\n' +
      'GASエディタ左下の歯車（プロジェクトの設定）→ スクリプト プロパティ →\n' +
      'プロパティ名「RAKUTEN_APP_ID」に、楽天管理画面のアプリケーションID（UUID形式）を保存してください。'
    );
  }

  if (!accessKey) {
    throw new Error(
      'アクセスキーが設定されていません。\n' +
      '2026年の仕様変更で、アプリケーションIDとアクセスキーの両方が必須になりました。\n' +
      'プロパティ名「RAKUTEN_ACCESS_KEY」に、楽天管理画面のアクセスキーを保存してください。'
    );
  }

  // アフィリエイトIDは任意。未設定でも動く（通常のリンクになるだけ）。
  const affiliateId = properties.getProperty('RAKUTEN_AFFILIATE_ID');

  return {
    appId: appId.trim(),
    accessKey: accessKey.trim(),
    affiliateId: affiliateId ? affiliateId.trim() : ''
  };
}

/**
 * 商品マスタを読み込む。
 * publishedOnly が true のときはステータス「公開」の行だけを返す。
 * 容量・1食あたり・タンパク質が揃っている行には totalProtein を計算して持たせる。
 *
 * 読み込みの最後に、商品IDの重複と容量の入力ミスを点検する。
 * 商品IDが重複していると、価格ログの1行が同じIDの全行に適用され、
 * 別容量の価格が別商品のページに出てしまう（実際に起きた事故）。
 */
function readMaster_(publishedOnly) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);

  if (!sheet) {
    throw new Error('シートが見つかりません: ' + CONFIG.MASTER_SHEET_NAME);
  }

  const values = sheet.getDataRange().getValues();

  if (values.length < 2) {
    return [];
  }

  const headerRow = values[0];
  const columnIndex = {};

  Object.keys(MASTER_COLUMNS).forEach(function (key) {
    const headerName = MASTER_COLUMNS[key];
    const index = headerRow.indexOf(headerName);

    if (index === -1) {
      throw new Error('商品マスタに列が見つかりません: ' + headerName);
    }

    columnIndex[key] = index;
  });

  // 無くても止めない列。見つからなければ -1 のままにしておく。
  const optionalIndex = {};

  Object.keys(OPTIONAL_MASTER_COLUMNS).forEach(function (key) {
    optionalIndex[key] = headerRow.indexOf(OPTIONAL_MASTER_COLUMNS[key]);
  });

  const products = [];

  // 商品IDの重複は「停止」行も含めて見る。
  // 停止中の行と公開中の行が同じIDだと、ステータスを戻した瞬間に事故が起きるため。
  const seenIds = {};
  const duplicateIds = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const productId = String(row[columnIndex.productId]).trim();

    if (!productId) {
      continue;
    }

    if (seenIds[productId]) {
      if (duplicateIds.indexOf(productId) === -1) {
        duplicateIds.push(productId + '（' + seenIds[productId] + '行目と' + (i + 1) + '行目）');
      }
    } else {
      seenIds[productId] = i + 1;
    }

    const status = String(row[columnIndex.status]).trim();

    if (status === '停止') {
      continue;
    }

    if (publishedOnly && status !== '公開') {
      continue;
    }

    const capacity = Number(row[columnIndex.capacity]);
    const servingSize = Number(row[columnIndex.servingSize]);
    const proteinPerServing = Number(row[columnIndex.proteinPerServing]);

    let totalProtein = null;

    if (capacity > 0 && servingSize > 0 && proteinPerServing > 0) {
      totalProtein = (capacity / servingSize) * proteinPerServing;
    }

    const method = optionalIndex.method >= 0
      ? String(row[optionalIndex.method]).trim()
      : '';

    products.push({
      productId: productId,
      brand: String(row[columnIndex.brand]).trim(),
      series: String(row[columnIndex.series]).trim(),
      flavor: String(row[columnIndex.flavor]).trim(),
      method: method,
      form: String(row[columnIndex.form]).trim(),
      // 容量は容量照合で使う。ここで渡し忘れると照合が素通りする。
      capacity: capacity > 0 ? capacity : null,
      servingSize: servingSize > 0 ? servingSize : null,
      proteinPerServing: proteinPerServing > 0 ? proteinPerServing : null,
      keyword: String(row[columnIndex.keyword]).trim(),
      status: status,
      totalProtein: totalProtein,
      inferred: false
    });
  }

  // 重複は静かに間違えるより止まったほうがよいので、処理を中断する。
  if (duplicateIds.length > 0) {
    throw new Error(
      '商品IDが重複しています。1行につき1つのIDにしてください。\n' +
      duplicateIds.join('\n') + '\n' +
      '容量違い・味違いは別のIDにします（例: dns-whey100-choco-315 / dns-whey100-choco-630）。'
    );
  }

  // 容量に1食分を入れてしまっているパウダーを警告する。
  // 止めはしないが、そのままだと1袋のタンパク質が桁違いに小さくなる。
  const suspicious = [];

  products.forEach(function (product) {
    if (product.form !== 'パウダー') return;
    if (!product.capacity || !product.servingSize) return;

    if (product.capacity <= product.servingSize) {
      suspicious.push(
        product.productId +
        '（容量' + product.capacity + 'g / 1食' + product.servingSize + 'g）'
      );
    }
  });

  if (suspicious.length > 0) {
    Logger.log(
      '警告: 容量が1食分以下のパウダーがあります。\n' +
      '「容量g」には1袋の内容量を入れてください（1食分ではありません）。\n' +
      suspicious.join('\n')
    );
  }

  return products;
}

/**
 * API側に渡す除外キーワードを組み立てる。
 * 長さ上限に収まるところまでを採用する。
 */
function buildNgKeyword_(form) {
  if (!CONFIG.USE_API_NG_KEYWORD || !NG_KEYWORD_SUPPORTED) {
    return '';
  }

  let words = NG_KEYWORD_COMMON.slice();

  if (form === 'パウダー') {
    words = words.concat(NG_KEYWORD_POWDER);
  }

  const picked = [];
  let budget = CONFIG.NG_KEYWORD_MAX_HALF_WIDTH;

  for (let i = 0; i < words.length; i++) {
    const cost = halfWidthLength_(words[i]) + 1;

    if (cost > budget) {
      break;
    }

    picked.push(words[i]);
    budget -= cost;
  }

  return picked.join(' ');
}

/**
 * 半角換算の文字数。全角は2文字として数える。
 */
function halfWidthLength_(text) {
  const s = String(text);
  let length = 0;

  for (let i = 0; i < s.length; i++) {
    length += s.charCodeAt(i) < 128 ? 1 : 2;
  }

  return length;
}

/**
 * 楽天市場の商品検索APIを叩く。
 * 指定されたページ数ぶんを順に取り、同じ商品は1件にまとめて返す。
 *
 * 価格の安い順に取っている都合で、1ページ目が小分けやサンプルで
 * 埋まってしまうことがある。母数を増やすことで本命が入る確率を上げる。
 *
 * options:
 *   pages     … 取得するページ数（既定1）
 *   ngKeyword … API側の除外キーワード（既定なし）
 */
function searchRakuten_(credentials, keyword, hits, options) {
  const opt = options || {};
  const pages = Math.max(1, Math.min(10, opt.pages || 1));
  const ngKeyword = opt.ngKeyword || '';

  const collected = [];
  const seen = {};

  for (let page = 1; page <= pages; page++) {
    const items = fetchRakutenPage_(credentials, keyword, hits, page, ngKeyword);

    if (items.length === 0) {
      break;
    }

    items.forEach(function (item) {
      const key = item.itemUrl || item.cleanName;

      if (seen[key]) {
        return;
      }

      seen[key] = true;
      collected.push(item);
    });

    // 返ってきた件数が要求より少なければ、次のページは無い
    if (items.length < hits) {
      break;
    }

    if (page < pages) {
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
    }
  }

  return collected;
}

/**
 * 1ページぶんを取る。
 * NGKeyword が拒否された場合は、付けずに1回だけやり直す。
 * 2026年版エンドポイントで NGKeyword が使えるか公式資料で確認できていないため。
 */
function fetchRakutenPage_(credentials, keyword, hits, page, ngKeyword) {
  try {
    return requestRakuten_(credentials, keyword, hits, page, ngKeyword);
  } catch (e) {
    if (ngKeyword && e.message.indexOf('400') !== -1) {
      Logger.log(
        '警告: NGKeyword がこのエンドポイントで使えないようです。' +
        '以降は付けずに実行します（除外はGAS側で行われるので判定精度は変わりません）。'
      );
      NG_KEYWORD_SUPPORTED = false;
      return requestRakuten_(credentials, keyword, hits, page, '');
    }

    throw e;
  }
}

/**
 * 実際のHTTPリクエスト。
 * applicationId と accessKey の両方をクエリパラメータで送り、
 * Origin / Referer ヘッダに登録済みドメインを乗せる。
 *
 * スクリプトプロパティに RAKUTEN_AFFILIATE_ID があれば affiliateId として送る。
 * これを付けると、返ってくる itemUrl が最初からアフィリエイトリンクになるので、
 * 商品ごとに手でリンクを作る必要がない。
 * 未設定でも動く（そのときは通常のリンクが返る）。
 */
function requestRakuten_(credentials, keyword, hits, page, ngKeyword) {
  const url = CONFIG.API_ENDPOINT +
    '?applicationId=' + encodeURIComponent(credentials.appId) +
    '&accessKey=' + encodeURIComponent(credentials.accessKey) +
    (credentials.affiliateId ? '&affiliateId=' + encodeURIComponent(credentials.affiliateId) : '') +
    '&keyword=' + encodeURIComponent(keyword) +
    (ngKeyword ? '&NGKeyword=' + encodeURIComponent(ngKeyword) : '') +
    '&hits=' + hits +
    '&page=' + (page || 1) +
    '&sort=' + encodeURIComponent('+itemPrice') +
    '&format=json' +
    '&formatVersion=2';

  const response = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: {
      'Origin': CONFIG.ORIGIN,
      'Referer': CONFIG.ORIGIN + '/'
    },
    muteHttpExceptions: true
  });

  const code = response.getResponseCode();
  const body = response.getContentText();

  if (code === 400) {
    throw new Error(
      '楽天APIがリクエストを拒否しました（400）: ' + body.slice(0, 200) +
      ' / API Configuration not found と出る場合はエンドポイントのバージョンが古い可能性があります。'
    );
  }

  if (code === 403) {
    throw new Error(
      '楽天APIがアクセスを拒否しました（403）: ' + body.slice(0, 200) +
      ' / 楽天管理画面の「許可されたウェブサイト」に ' + CONFIG.ORIGIN.replace('https://', '') +
      ' が登録されているか確認してください。'
    );
  }

  if (code === 404) {
    // ページを進めた結果、対象が無くなった場合もここに来る
    if (page && page > 1) {
      return [];
    }

    throw new Error(
      '楽天APIのエンドポイントが見つかりません（404）: ' + CONFIG.API_ENDPOINT +
      ' / パスかバージョン日付が変更された可能性があります。'
    );
  }

  if (code === 429) {
    throw new Error('楽天APIのリクエスト制限に達しました（429）。時間をおいて再実行してください。');
  }

  if (code !== 200) {
    throw new Error('楽天APIがエラーを返しました（HTTP ' + code + '）: ' + body.slice(0, 200));
  }

  const data = JSON.parse(body);

  if (!data.Items || data.Items.length === 0) {
    return [];
  }

  return data.Items.map(function (item) {
    return {
      itemName: item.itemName,
      cleanName: cleanItemName_(item.itemName),
      itemPrice: Number(item.itemPrice),
      postage: item.postageFlag === 0 ? '込' : '別',
      shopName: item.shopName,
      shopCode: item.shopCode || '',
      itemUrl: item.itemUrl,
      imageUrl: bestImage_(item)
    };
  });
}

/**
 * 一番大きい商品画像のURLを選ぶ。
 * 楽天は末尾に ?_ex=128x128 のようなサイズ指定を付けて返すので、
 * それを外して原寸に近いものを取る。
 *
 * formatVersion=2 では *ImageUrls が文字列の配列、
 * v1 では {imageUrl:...} の配列なので、どちらでも読めるようにしている。
 */
function bestImage_(item) {
  const lists = [item.mediumImageUrls, item.smallImageUrls];

  for (let i = 0; i < lists.length; i++) {
    const list = lists[i];

    if (!list || !list.length) {
      continue;
    }

    const first = list[0];
    const url = (typeof first === 'string') ? first : (first && first.imageUrl);

    if (url) {
      return String(url).replace(/\?_ex=\d+x\d+$/, '');
    }
  }

  return '';
}

/**
 * 表示用の名前を組み立てる。
 */
function buildDisplayName_(product) {
  return [product.brand, product.series, product.flavor]
    .filter(function (part) { return part; })
    .join(' ');
}

/**
 * シートを作り直して書き込む（検索テスト用）。
 */
function writeSheet_(sheetName, header, rows) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = spreadsheet.getSheetByName(sheetName);

  if (sheet) {
    sheet.clear();
  } else {
    sheet = spreadsheet.insertSheet(sheetName);
  }

  sheet.getRange(1, 1, 1, header.length).setValues([header]);
  sheet.getRange(1, 1, 1, header.length).setFontWeight('bold');
  sheet.setFrozenRows(1);

  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, header.length).setValues(rows);
  }
}

/**
 * シートの末尾に追記する（価格ログ用）。既存の行は消さない。
 */
function appendToSheet_(sheetName, header, rows) {
  if (rows.length === 0) {
    return;
  }

  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = spreadsheet.getSheetByName(sheetName);

  if (!sheet) {
    sheet = spreadsheet.insertSheet(sheetName);
    sheet.getRange(1, 1, 1, header.length).setValues([header]);
    sheet.getRange(1, 1, 1, header.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }

  const startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, 1, rows.length, header.length).setValues(rows);
}

// ============================================================
// 一時関数（DNS フレーバー追加候補の検証。用が済んだら削除して良い）
// ============================================================

/**
 * DNSプロテインホエイ100の追加候補フレーバーが、本番と同じ判定ロジックで
 * 実際に単品として拾えるかどうかを確認する。マスタにもシートにも書き込まない。
 */
function testDnsFlavorCandidates() {
  const credentials = getCredentials_();

  const candidates = [
    { flavor: 'リッチバニラ', keyword: 'DNS プロテインホエイ100 630g リッチバニラ' },
    { flavor: 'チョコレート', keyword: 'DNS プロテインホエイ100 630g プレミアムチョコレート' },
    { flavor: 'イチゴ', keyword: 'DNS プロテインホエイ100 630g いちごミルク' },
    { flavor: 'バナナ', keyword: 'DNS プロテインホエイ100 630g バナナオレ' },
    { flavor: 'マンゴー', keyword: 'DNS プロテインホエイ100 630g トロピカルマンゴー' }
  ];

  const lines = [];

  candidates.forEach(function (c) {
    const product = {
      productId: 'test-dns-' + c.flavor,
      brand: 'DNS',
      series: '',
      flavor: c.flavor,
      method: 'wpc',
      form: 'パウダー',
      capacity: 630,
      servingSize: 35,
      proteinPerServing: 24.2,
      keyword: c.keyword,
      status: '公開',
      totalProtein: (630 / 35) * 24.2
    };

    let items;
    try {
      items = searchRakuten_(credentials, c.keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      lines.push(c.flavor + ' [' + c.keyword + ']: エラー ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    if (items.length === 0) {
      lines.push(c.flavor + ' [' + c.keyword + ']: ヒット0件');
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    const reasons = {};
    let best = null;

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);
      if (!evaluated.rejectReason) {
        if (!best || item.itemPrice < best.item.itemPrice) {
          best = { item: item, evaluated: evaluated };
        }
      } else {
        reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
      }
    });

    if (best) {
      lines.push(
        c.flavor + ' [' + c.keyword + ']: 採用可 — ' + best.item.itemPrice + '円 / ' +
        best.item.shopName + ' / 20gあたり' + best.evaluated.pricePer20g + '円' +
        '\n      ' + best.item.cleanName
      );
    } else {
      const reasonSummary = Object.keys(reasons)
        .map(function (r) { return r + ':' + reasons[r] + '件'; })
        .join(' / ');
      lines.push(c.flavor + ' [' + c.keyword + ']: 採用できる結果が0件（' + items.length + '件中 ' + reasonSummary + '）');
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  });

  const out = lines.join('\n\n');
  Logger.log(out);
  return out;
}

/**
 * 検証済みのDNSフレーバー追加候補を商品マスタに書き込む。
 *
 * 既存の dns-whey100-630（カフェオレ）の行をそのまま複製し、
 * 商品ID・味・検索キーワードだけを差し替える。
 * メーカー・ブランド・シリーズ・製法・容量・1食あたり・タンパク質量は
 * カフェオレ版と同じ商品（フレーバー違いだけ）なのでコピーする。
 *
 * 画像URLと体験メモは空欄で追加する。
 *   画像URL … collectImages() で改めて選ぶため
 *   体験メモ … 実際に飲んだことがないフレーバーなので書かない
 *
 * ステータスは「準備中」で追加する。画像を選んでから手動で「公開」に変える。
 */
function addDnsFlavorVariants() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);

  if (!sheet) {
    throw new Error('シートが見つかりません: ' + CONFIG.MASTER_SHEET_NAME);
  }

  const values = sheet.getDataRange().getValues();
  const header = values[0];

  const col = {};
  header.forEach(function (name, index) {
    const key = String(name).trim();
    if (key && col[key] === undefined) col[key] = index;
  });

  function idx(name) {
    if (col[name] === undefined) {
      throw new Error('列が見つかりません: ' + name);
    }
    return col[name];
  }

  let baseRow = null;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idx('商品ID')]).trim() === 'dns-whey100-630') {
      baseRow = values[i];
      break;
    }
  }

  if (!baseRow) {
    throw new Error('複製元の行が見つかりません: dns-whey100-630');
  }

  const candidates = [
    { id: 'dns-whey100-richvanilla-630', flavor: 'リッチバニラ', keyword: 'DNS プロテインホエイ100 630g リッチバニラ' },
    { id: 'dns-whey100-premiumchoco-630', flavor: 'チョコレート', keyword: 'DNS プロテインホエイ100 630g プレミアムチョコレート' },
    { id: 'dns-whey100-ichigomilk-630', flavor: 'イチゴ', keyword: 'DNS プロテインホエイ100 630g いちごミルク' },
    { id: 'dns-whey100-bananaore-630', flavor: 'バナナ', keyword: 'DNS プロテインホエイ100 630g バナナオレ' },
    { id: 'dns-whey100-mango-630', flavor: 'マンゴー', keyword: 'DNS プロテインホエイ100 630g トロピカルマンゴー' }
  ];

  const newRows = candidates.map(function (c) {
    const row = baseRow.slice();

    row[idx('商品ID')] = c.id;
    row[idx('味')] = c.flavor;
    row[idx('検索キーワード')] = c.keyword;
    row[idx('ステータス')] = '準備中';

    if (col['画像URL'] !== undefined) row[idx('画像URL')] = '';
    if (col['体験メモ'] !== undefined) row[idx('体験メモ')] = '';

    return row;
  });

  sheet.getRange(sheet.getLastRow() + 1, 1, newRows.length, header.length).setValues(newRows);

  const message = candidates.length + '件を追加しました（ステータス: 準備中）。\n' +
    candidates.map(function (c) { return c.id + ' / ' + c.flavor; }).join('\n') +
    '\n\n次の手順: collectImages() で画像候補を確認 → 画像確認シートで画像URLをマスタに反映 → ステータスを「公開」に変更。';

  Logger.log(message);
  return message;
}

/**
 * DNSフレーバー追加5件について、画像確認シートの「順位」1位の画像を
 * 商品マスタの画像URL列に書き込む。ステータスは変えない（公開への変更は別途手動）。
 *
 * 画像確認シートのD列（画像）は =IMAGE("url",1) という数式で入っているため、
 * getValue ではなく getFormula で数式文字列からURLを取り出す。
 */
function applyDnsFlavorImages() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const imageSheet = spreadsheet.getSheetByName(CONFIG.IMAGE_CHECK_SHEET_NAME);
  const masterSheet = spreadsheet.getSheetByName(CONFIG.MASTER_SHEET_NAME);

  if (!imageSheet) {
    throw new Error('シートが見つかりません: ' + CONFIG.IMAGE_CHECK_SHEET_NAME);
  }
  if (!masterSheet) {
    throw new Error('シートが見つかりません: ' + CONFIG.MASTER_SHEET_NAME);
  }

  const targetIds = [
    'dns-whey100-richvanilla-630',
    'dns-whey100-premiumchoco-630',
    'dns-whey100-ichigomilk-630',
    'dns-whey100-bananaore-630',
    'dns-whey100-mango-630'
  ];

  const imgValues = imageSheet.getDataRange().getValues();
  const imgHeader = imgValues[0];
  const imgCol = {};
  imgHeader.forEach(function (name, index) {
    const key = String(name).trim();
    if (key && imgCol[key] === undefined) imgCol[key] = index;
  });

  const rankCol = imgCol['順位'];
  const idCol = imgCol['商品ID'];
  const imageColIndex = imgCol['画像'];

  if (rankCol === undefined || idCol === undefined || imageColIndex === undefined) {
    throw new Error('画像確認シートの列構成が想定と違います（商品ID / 順位 / 画像）。');
  }

  const found = {};

  for (let i = 1; i < imgValues.length; i++) {
    const productId = String(imgValues[i][idCol]).trim();
    const rank = Number(imgValues[i][rankCol]);

    if (targetIds.indexOf(productId) === -1 || rank !== 1) {
      continue;
    }

    const formula = imageSheet.getRange(i + 1, imageColIndex + 1).getFormula();
    const match = formula.match(/=IMAGE\("([^"]+)"/);

    if (match) {
      found[productId] = match[1];
    }
  }

  const masterValues = masterSheet.getDataRange().getValues();
  const masterHeader = masterValues[0];
  const masterCol = {};
  masterHeader.forEach(function (name, index) {
    const key = String(name).trim();
    if (key && masterCol[key] === undefined) masterCol[key] = index;
  });

  const productIdCol = masterCol['商品ID'];
  const imageUrlCol = masterCol['画像URL'];

  if (productIdCol === undefined || imageUrlCol === undefined) {
    throw new Error('マスタの列構成が想定と違います（商品ID / 画像URL）。');
  }

  const lines = [];

  targetIds.forEach(function (productId) {
    if (!found[productId]) {
      lines.push(productId + ': 順位1位の画像が見つかりませんでした（未着手 or ヒット0件）');
      return;
    }

    let written = false;

    for (let i = 1; i < masterValues.length; i++) {
      if (String(masterValues[i][productIdCol]).trim() === productId) {
        masterSheet.getRange(i + 1, imageUrlCol + 1).setValue(found[productId]);
        lines.push(productId + ': ' + found[productId]);
        written = true;
        break;
      }
    }

    if (!written) {
      lines.push(productId + ': マスタに行が見つかりませんでした');
    }
  });

  const message = lines.join('\n');
  Logger.log(message);
  return message;
}

/**
 * DNSフレーバー5件の最終公開。
 *   1. マスタのステータスを「準備中」→「公開」に変更
 *   2. runPriceFetch() で価格ログに初回の価格を記録
 *   3. buildAllPages() でサイトに反映
 *
 * 他の公開済み商品にも runPriceFetch は通常どおり走る（日次実行と同じ動き）。
 */
function publishDnsFlavorVariants() {
  const masterSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);

  if (!masterSheet) {
    throw new Error('シートが見つかりません: ' + CONFIG.MASTER_SHEET_NAME);
  }

  const targetIds = [
    'dns-whey100-richvanilla-630',
    'dns-whey100-premiumchoco-630',
    'dns-whey100-ichigomilk-630',
    'dns-whey100-bananaore-630',
    'dns-whey100-mango-630'
  ];

  const values = masterSheet.getDataRange().getValues();
  const header = values[0];
  const col = {};
  header.forEach(function (name, index) {
    const key = String(name).trim();
    if (key && col[key] === undefined) col[key] = index;
  });

  const productIdCol = col['商品ID'];
  const statusCol = col['ステータス'];

  if (productIdCol === undefined || statusCol === undefined) {
    throw new Error('マスタの列構成が想定と違います（商品ID / ステータス）。');
  }

  const updated = [];

  for (let i = 1; i < values.length; i++) {
    const productId = String(values[i][productIdCol]).trim();

    if (targetIds.indexOf(productId) !== -1) {
      masterSheet.getRange(i + 1, statusCol + 1).setValue('公開');
      updated.push(productId);
    }
  }

  Logger.log('ステータスを公開に変更: ' + updated.length + '件\n' + updated.join('\n'));

  Logger.log('--- runPriceFetch 開始 ---');
  const fetchResult = runPriceFetch();
  Logger.log(fetchResult);

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = updated.length + '件を公開しました。\n' + updated.join('\n') +
    '\n\n' + fetchResult + '\n\nサイトへの反映も完了しました。';

  Logger.log(message);
  return message;
}

/**
 * DNS プロテインホエイ100 全行の「タンパク質g/食」を正しい値に修正する。
 *
 * マスタには26.5gと入っていたが、楽天の商品ページ（カフェオレ・リッチバニラ・
 * プレミアムチョコレートの3種で確認）はいずれも「1食35gあたり たんぱく質24.2g」。
 * 古い/誤った数値だったので、公開・停止・準備中を問わず dns-whey100- で
 * 始まる全行を24.2gに揃える。
 *
 * 修正後は buildAllPages() で20gあたり単価のランキングを再計算する。
 */
function correctDnsWhey100Protein() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);

  if (!sheet) {
    throw new Error('シートが見つかりません: ' + CONFIG.MASTER_SHEET_NAME);
  }

  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const col = {};
  header.forEach(function (name, index) {
    const key = String(name).trim();
    if (key && col[key] === undefined) col[key] = index;
  });

  const productIdCol = col['商品ID'];
  const proteinCol = col['タンパク質g/食'];

  if (productIdCol === undefined || proteinCol === undefined) {
    throw new Error('マスタの列構成が想定と違います（商品ID / タンパク質g/食）。');
  }

  const CORRECT_VALUE = 24.2;
  const lines = [];

  for (let i = 1; i < values.length; i++) {
    const productId = String(values[i][productIdCol]).trim();

    if (productId.indexOf('dns-whey100-') !== 0) {
      continue;
    }

    const before = values[i][proteinCol];
    sheet.getRange(i + 1, proteinCol + 1).setValue(CORRECT_VALUE);
    lines.push(productId + ': ' + before + ' → ' + CORRECT_VALUE);
  }

  Logger.log('修正した行:\n' + lines.join('\n'));

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = lines.length + '行を修正しました。\n' + lines.join('\n') + '\n\nランキングを再計算しました。';
  Logger.log(message);
  return message;
}

// ============================================================
// 一時関数（ビーレジェンド／マイプロテイン／レイズの再検証。用が済んだら削除して良い）
// ============================================================

/**
 * 「フレーバー選択制で拾えない」とされていたビーレジェンド・マイプロテイン・レイズについて、
 * 楽天で見つかった単品固定価格ページ（代理店経由。公式ストアの多くは選択制ページ）が
 * 本番と同じ判定ロジックで実際に拾えるかを確認する。マスタにもシートにも書き込まない。
 *
 * ビーレジェンド・マイプロテインは既存のブランドNG設定を使う（capacityは実際の
 * 販売単位に合わせて900g/1kgにしてある。マスタの旧行は1000gだった可能性があり、
 * それ自体が容量不一致で弾かれていた可能性もある）。
 * レイズはマスタに存在しないブランドなので、ブランドNG照合なしで確認する。
 */
function testOtherBrandCandidates() {
  const credentials = getCredentials_();

  const candidates = [
    { brand: 'ビーレジェンド', method: 'wpc', capacity: 900, flavor: 'ピーチ',
      keyword: 'ビーレジェンド プロテイン ネクターピーチ 900g' },
    { brand: 'ビーレジェンド', method: 'wpc', capacity: 700, flavor: 'ベリー',
      keyword: 'ビーレジェンド ホエイプロテイン うれてるベリー 700g' },
    { brand: 'マイプロテイン', method: 'wpc', capacity: 1000, flavor: 'バナナ',
      keyword: 'マイプロテイン Impact ホエイプロテイン バナナ 1kg' },
    { brand: 'マイプロテイン', method: 'wpc', capacity: 1000, flavor: 'ミルクティー',
      keyword: 'マイプロテイン Impact ホエイプロテイン 黒糖ミルクティー 1kg' },
    { brand: '', method: 'wpc', capacity: 1000, flavor: 'カフェオレ',
      keyword: 'レイズ プロテイン カフェオレ 1kg' }
  ];

  const lines = [];

  candidates.forEach(function (c) {
    const product = {
      productId: 'test-' + c.brand + '-' + c.flavor,
      brand: c.brand,
      series: '',
      flavor: c.flavor,
      method: c.method,
      form: 'パウダー',
      capacity: c.capacity,
      servingSize: 30,
      proteinPerServing: 20,
      keyword: c.keyword,
      status: '公開',
      totalProtein: (c.capacity / 30) * 20
    };

    let items;
    try {
      items = searchRakuten_(credentials, c.keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      lines.push(c.keyword + ': エラー ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    if (items.length === 0) {
      lines.push(c.keyword + ': ヒット0件');
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    const reasons = {};
    let best = null;

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);
      if (!evaluated.rejectReason) {
        if (!best || item.itemPrice < best.item.itemPrice) {
          best = { item: item, evaluated: evaluated };
        }
      } else {
        reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
      }
    });

    if (best) {
      lines.push(
        c.keyword + ': 採用可 — ' + best.item.itemPrice + '円 / ' + best.item.shopName +
        '\n      ' + best.item.cleanName
      );
    } else {
      const reasonSummary = Object.keys(reasons)
        .map(function (r) { return r + ':' + reasons[r] + '件'; })
        .join(' / ');
      lines.push(c.keyword + ': 採用できる結果が0件（' + items.length + '件中 ' + reasonSummary + '）');
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  });

  const out = lines.join('\n\n');
  Logger.log(out);
  return out;
}

/**
 * 指定した商品IDの行を、列名:値の形ですべてログに出す。
 * ビーレジェンド・マイプロテインの既存の停止行から、
 * どの項目（メーカー・ブランドID・製法・タグなど）を安全に再利用できるか確認するため。
 */
function dumpProductRows() {
  const targetIds = [
    'belegend-berry-1000', 'belegend-banana-1000', 'belegend-trial',
    'myp-impact-choco-1000', 'myp-impact-milktea-1000'
  ];

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const productIdCol = header.indexOf('商品ID');

  const lines = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const productId = String(row[productIdCol]).trim();

    if (targetIds.indexOf(productId) === -1) {
      continue;
    }

    const parts = header.map(function (name, index) {
      return name + ':' + row[index];
    });

    lines.push('--- ' + productId + ' ---\n' + parts.join('\n'));
  }

  const out = lines.length > 0 ? lines.join('\n\n') : '該当する行が見つかりませんでした。';
  Logger.log(out);
  return out;
}


/**
 * ビーレジェンド・マイプロテインの既存の停止行（栄養成分は検証済み）を、
 * 現在のRakutenで拾えるか再テストする。
 *
 * readMaster_ はステータス「停止」の行を無条件で除外する仕様のため、
 * diagnoseProduct は使わず、シートの行を直接読んで判定する。
 * マスタにもシートにも書き込まない。
 */
function retestStoppedFlavors() {
  const targetIds = [
    'belegend-berry-1000',
    'belegend-banana-1000',
    'myp-impact-choco-1000',
    'myp-impact-milktea-1000'
  ];

  const credentials = getCredentials_();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) {
    const index = header.indexOf(name);
    if (index === -1) throw new Error('列が見つかりません: ' + name);
    return index;
  }

  const lines = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const productId = String(row[col('商品ID')]).trim();

    if (targetIds.indexOf(productId) === -1) {
      continue;
    }

    const capacity = Number(row[col('容量g')]) || null;
    const servingSize = Number(row[col('1食あたりg')]) || null;
    const proteinPerServing = Number(row[col('タンパク質g/食')]) || null;
    const keyword = String(row[col('検索キーワード')]).trim();

    const product = {
      productId: productId,
      brand: String(row[col('ブランド')]).trim(),
      series: String(row[col('シリーズ')]).trim(),
      flavor: String(row[col('味')]).trim(),
      method: String(row[col('製法')]).trim().toLowerCase(),
      form: String(row[col('形態')]).trim(),
      capacity: capacity,
      servingSize: servingSize,
      proteinPerServing: proteinPerServing,
      keyword: keyword,
      status: '公開',
      totalProtein: (capacity && servingSize && proteinPerServing)
        ? (capacity / servingSize) * proteinPerServing
        : null
    };

    if (!keyword) {
      lines.push(productId + ': 検索キーワード未入力');
      continue;
    }

    let items;
    try {
      items = searchRakuten_(credentials, keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      lines.push(productId + ' [' + keyword + ']: エラー ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      continue;
    }

    if (items.length === 0) {
      lines.push(productId + ' [' + keyword + ']: ヒット0件');
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      continue;
    }

    const reasons = {};
    let best = null;

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);
      if (!evaluated.rejectReason) {
        if (!best || item.itemPrice < best.item.itemPrice) {
          best = { item: item, evaluated: evaluated };
        }
      } else {
        reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
      }
    });

    if (best) {
      lines.push(
        productId + ' [' + keyword + ']: 採用可 — ' + best.item.itemPrice + '円 / ' +
        best.item.shopName + (best.evaluated.pricePer20g ? ' / 20gあたり' + best.evaluated.pricePer20g + '円' : '') +
        '\n      ' + best.item.cleanName
      );
    } else {
      const reasonSummary = Object.keys(reasons)
        .map(function (r) { return r + ':' + reasons[r] + '件'; })
        .join(' / ');
      lines.push(productId + ' [' + keyword + ']: 採用できる結果が0件（' + items.length + '件中 ' + reasonSummary + '）');
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  }

  const out = lines.join('\n\n');
  Logger.log(out);
  return out;
}


/**
 * 「タンパク質含有率%」「1袋の総タンパク質g」「判定」列が数式かどうかを確認する。
 * 数式ならただの値コピーで複製すると壊れるため、行複製の方法を決める前に確認する。
 */
function checkComputedColumns() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  const targets = ['タンパク質含有率%', '1袋の総タンパク質g', '判定'];
  const productIdCol = header.indexOf('商品ID');

  let rowIndex = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][productIdCol]).trim() === 'belegend-berry-1000') {
      rowIndex = i + 1;
      break;
    }
  }

  if (rowIndex === -1) {
    return 'belegend-berry-1000 が見つかりませんでした。';
  }

  const lines = targets.map(function (name) {
    const colIndex = header.indexOf(name);
    if (colIndex === -1) return name + ': 列なし';
    const formula = sheet.getRange(rowIndex, colIndex + 1).getFormula();
    const value = sheet.getRange(rowIndex, colIndex + 1).getValue();
    return name + ': formula="' + formula + '" value=' + value;
  });

  const out = lines.join('\n');
  Logger.log(out);
  return out;
}


/**
 * 列インデックス（0始まり）をA1形式の列文字に変換する（A, B, ... Z, AA, ...）。
 */
function columnIndexToLetter_(index) {
  let n = index + 1;
  let letter = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

/**
 * 指定行の「タンパク質含有率%」「1袋の総タンパク質g」「判定」に、
 * このシートの本来の数式（行番号だけ差し替えたもの）を書き込む。
 * 単純な値コピーで複製した行は、この3列が固定値のまま古い数値で
 * 止まってしまう（タンパク質g/食を後から直しても再計算されない）ため。
 */
function setDerivedFormulas_(sheet, header, rowNumber) {
  const formCol = columnIndexToLetter_(header.indexOf('形態'));
  const capCol = columnIndexToLetter_(header.indexOf('容量g'));
  const servCol = columnIndexToLetter_(header.indexOf('1食あたりg'));
  const protCol = columnIndexToLetter_(header.indexOf('タンパク質g/食'));

  const rateCol = header.indexOf('タンパク質含有率%');
  const totalCol = header.indexOf('1袋の総タンパク質g');
  const judgeCol = header.indexOf('判定');

  const F = formCol + rowNumber;
  const G = capCol + rowNumber;
  const H = servCol + rowNumber;
  const I = protCol + rowNumber;

  if (rateCol !== -1) {
    sheet.getRange(rowNumber, rateCol + 1).setFormula('=IFERROR(ROUND(' + I + '/' + H + '*100,1),"")');
  }
  if (totalCol !== -1) {
    sheet.getRange(rowNumber, totalCol + 1).setFormula('=IFERROR(ROUND(' + G + '/' + H + '*' + I + ',1),"")');
  }
  if (judgeCol !== -1) {
    sheet.getRange(rowNumber, judgeCol + 1).setFormula(
      '=IF(OR($' + F + '="",$' + H + '="",$' + I + '=""),"",' +
      'IF($' + F + '="RTD",IF(AND($' + I + '/$' + H + '*100>=3,$' + I + '/$' + H + '*100<=12),"OK","要確認"),' +
      'IF(AND($' + I + '/$' + H + '*100>=40,$' + I + '/$' + H + '*100<=90),"OK","要確認")))'
    );
  }
}

/**
 * 一時関数（1回きりの修正）。
 * addDnsFlavorVariants で追加した5行は row.slice()+setValues() で複製したため、
 * タンパク質含有率%・1袋の総タンパク質g・判定が数式ではなく固定値のまま入っている。
 * correctDnsWhey100Protein でタンパク質g/食を直しても、この3列は再計算されていない。
 * 正しい数式に差し替える。
 */
function fixDnsComputedColumns() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const productIdCol = header.indexOf('商品ID');

  const targetIds = [
    'dns-whey100-richvanilla-630',
    'dns-whey100-premiumchoco-630',
    'dns-whey100-ichigomilk-630',
    'dns-whey100-bananaore-630',
    'dns-whey100-mango-630'
  ];

  const fixed = [];

  for (let i = 1; i < values.length; i++) {
    const productId = String(values[i][productIdCol]).trim();
    if (targetIds.indexOf(productId) === -1) continue;

    setDerivedFormulas_(sheet, header, i + 1);
    fixed.push(productId);
  }

  const message = fixed.length + '行の数式を修正しました。\n' + fixed.join('\n');
  Logger.log(message);
  return message;
}


/**
 * ビーレジェンド・マイプロテインの検証済み追加候補をマスタに反映する。
 *   1. myp-impact-milktea-1000 … ステータスを「停止」→「公開」に戻す（既存データそのまま）
 *   2. マイプロテイン バナナ 1kg … myp-impact-milktea-1000 の行を複製（copyToで数式ごと）
 *   3. ビーレジェンド ネクターピーチ 900g … belegend-berry-1000 の行を複製（copyToで数式ごと）
 *      栄養成分はOIC限定フレーバーのページに記載がなかったため、
 *      同じWPC標準ラインの実測値（30g/21.5g）を流用し、備考にその旨を明記する。
 *
 * 複製は Range.copyTo を使う。行を丸ごとコピーすると、タンパク質含有率%等の
 * 数式も行番号がずれた形で正しく複製される（値コピーだと固定値になって壊れる）。
 */
function addVerifiedFlavors() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) {
    const index = header.indexOf(name);
    if (index === -1) throw new Error('列が見つかりません: ' + name);
    return index;
  }

  function findRow(productId) {
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][col('商品ID')]).trim() === productId) {
        return i + 1;
      }
    }
    throw new Error('行が見つかりません: ' + productId);
  }

  const lastCol = header.length;
  const lines = [];

  // 1. マイプロテイン ミルクティー(黒糖) を公開に戻す
  const milkteaRow = findRow('myp-impact-milktea-1000');
  sheet.getRange(milkteaRow, col('ステータス') + 1).setValue('公開');
  lines.push('myp-impact-milktea-1000: 公開に変更');

  // 2. マイプロテイン バナナ 1kg を複製
  const bananaTargetRow = sheet.getLastRow() + 1;
  sheet.getRange(milkteaRow, 1, 1, lastCol).copyTo(sheet.getRange(bananaTargetRow, 1, 1, lastCol));
  sheet.getRange(bananaTargetRow, col('商品ID') + 1).setValue('myp-impact-banana-1000');
  sheet.getRange(bananaTargetRow, col('味') + 1).setValue('バナナ');
  sheet.getRange(bananaTargetRow, col('検索キーワード') + 1).setValue('マイプロテイン Impact ホエイプロテイン バナナ 1kg');
  sheet.getRange(bananaTargetRow, col('ステータス') + 1).setValue('準備中');
  sheet.getRange(bananaTargetRow, col('画像URL') + 1).setValue('');
  if (col('備考') !== -1) sheet.getRange(bananaTargetRow, col('備考') + 1).setValue('');
  setDerivedFormulas_(sheet, header, bananaTargetRow);
  lines.push('myp-impact-banana-1000: 追加（ミルクティー行を複製、準備中）');

  // 3. ビーレジェンド ネクターピーチ 900g を複製
  const berryRow = findRow('belegend-berry-1000');
  const peachTargetRow = sheet.getLastRow() + 1;
  sheet.getRange(berryRow, 1, 1, lastCol).copyTo(sheet.getRange(peachTargetRow, 1, 1, lastCol));
  sheet.getRange(peachTargetRow, col('商品ID') + 1).setValue('belegend-peach-900');
  sheet.getRange(peachTargetRow, col('味') + 1).setValue('ネクターピーチ');
  sheet.getRange(peachTargetRow, col('検索キーワード') + 1).setValue('ビーレジェンド プロテイン ネクターピーチ 900g');
  sheet.getRange(peachTargetRow, col('ステータス') + 1).setValue('準備中');
  sheet.getRange(peachTargetRow, col('画像URL') + 1).setValue('');
  if (col('備考') !== -1) {
    sheet.getRange(peachTargetRow, col('備考') + 1).setValue(
      '栄養成分はOIC限定フレーバーのページに記載なし。標準WPCライン（ベリベリベリー）の実測値を流用。'
    );
  }
  setDerivedFormulas_(sheet, header, peachTargetRow);
  lines.push('belegend-peach-900: 追加（ベリベリベリー行を複製、準備中、栄養成分は流用と備考に明記）');

  const message = lines.join('\n') +
    '\n\n次の手順: collectImages() で2件の画像候補を確認 → 画像URLを反映 → ステータスを公開に変更。';

  Logger.log(message);
  return message;
}


/**
 * マイプロテイン バナナ・ビーレジェンド ネクターピーチの2件について、
 * 画像確認シートの順位1位の画像をマスタに反映し、公開に切り替えたうえで
 * runPriceFetch() と buildAllPages() まで一括で行う。
 */
function publishNewFlavors() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const imageSheet = spreadsheet.getSheetByName(CONFIG.IMAGE_CHECK_SHEET_NAME);
  const masterSheet = spreadsheet.getSheetByName(CONFIG.MASTER_SHEET_NAME);

  const targetIds = ['myp-impact-banana-1000', 'belegend-peach-900'];

  const imgValues = imageSheet.getDataRange().getValues();
  const imgHeader = imgValues[0];
  const imgIdCol = imgHeader.indexOf('商品ID');
  const imgRankCol = imgHeader.indexOf('順位');
  const imgImageCol = imgHeader.indexOf('画像');

  const found = {};

  for (let i = 1; i < imgValues.length; i++) {
    const productId = String(imgValues[i][imgIdCol]).trim();
    const rank = Number(imgValues[i][imgRankCol]);

    if (targetIds.indexOf(productId) === -1 || rank !== 1) continue;

    const formula = imageSheet.getRange(i + 1, imgImageCol + 1).getFormula();
    const match = formula.match(/=IMAGE\("([^"]+)"/);
    if (match) found[productId] = match[1];
  }

  const masterValues = masterSheet.getDataRange().getValues();
  const header = masterValues[0];
  const productIdCol = header.indexOf('商品ID');
  const imageUrlCol = header.indexOf('画像URL');
  const statusCol = header.indexOf('ステータス');

  const lines = [];

  targetIds.forEach(function (productId) {
    for (let i = 1; i < masterValues.length; i++) {
      if (String(masterValues[i][productIdCol]).trim() === productId) {
        if (found[productId]) {
          masterSheet.getRange(i + 1, imageUrlCol + 1).setValue(found[productId]);
        }
        masterSheet.getRange(i + 1, statusCol + 1).setValue('公開');
        lines.push(productId + ': 画像=' + (found[productId] || '(見つからず)') + ' / 公開に変更');
        return;
      }
    }
    lines.push(productId + ': マスタに行が見つかりませんでした');
  });

  Logger.log('--- runPriceFetch 開始 ---');
  const fetchResult = runPriceFetch();
  Logger.log(fetchResult);

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = lines.join('\n') + '\n\n' + fetchResult + '\n\nサイトへの反映も完了しました。';
  Logger.log(message);
  return message;
}


/**
 * ザバス ホエイプロテイン100 の追加候補フレーバーを、本番と同じ判定ロジックで検証する。
 * 既存の3フレーバー（ココア・バニラアイスクリーム・リッチショコラ）と同じ
 * 1食28g・タンパク質20gを使う（キャラメル味の楽天ページで実測値が完全一致することを確認済み）。
 * マスタにもシートにも書き込まない。
 */
function testSavasFlavorCandidates() {
  const credentials = getCredentials_();

  const candidates = [
    { flavor: 'キャラメル', capacity: 980, keyword: 'ザバス ホエイプロテイン100 980g キャラメル' },
    { flavor: 'ミルクティー', capacity: 980, keyword: 'ザバス ホエイプロテイン100 980g ミルクティー' },
    { flavor: 'ストロベリー', capacity: 980, keyword: 'ザバス ホエイプロテイン100 980g ストロベリー' },
    { flavor: '抹茶', capacity: 800, keyword: 'ザバス ホエイプロテイン100 800g 抹茶' },
    { flavor: 'バナナ', capacity: 980, keyword: 'ザバス ホエイプロテイン100 980g バナナ' }
  ];

  const lines = [];

  candidates.forEach(function (c) {
    const product = {
      productId: 'test-savas-' + c.flavor,
      brand: 'ザバス',
      series: '',
      flavor: c.flavor,
      method: 'wpc',
      form: 'パウダー',
      capacity: c.capacity,
      servingSize: 28,
      proteinPerServing: 20,
      keyword: c.keyword,
      status: '公開',
      totalProtein: (c.capacity / 28) * 20
    };

    let items;
    try {
      items = searchRakuten_(credentials, c.keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      lines.push(c.flavor + ' [' + c.keyword + ']: エラー ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    if (items.length === 0) {
      lines.push(c.flavor + ' [' + c.keyword + ']: ヒット0件');
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    const reasons = {};
    let best = null;

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);
      if (!evaluated.rejectReason) {
        if (!best || item.itemPrice < best.item.itemPrice) {
          best = { item: item, evaluated: evaluated };
        }
      } else {
        reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
      }
    });

    if (best) {
      lines.push(
        c.flavor + ' [' + c.keyword + ']: 採用可 — ' + best.item.itemPrice + '円 / ' +
        best.item.shopName + ' / 20gあたり' + best.evaluated.pricePer20g + '円' +
        '\n      ' + best.item.cleanName
      );
    } else {
      const reasonSummary = Object.keys(reasons)
        .map(function (r) { return r + ':' + reasons[r] + '件'; })
        .join(' / ');
      lines.push(c.flavor + ' [' + c.keyword + ']: 採用できる結果が0件（' + items.length + '件中 ' + reasonSummary + '）');
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  });

  const out = lines.join('\n\n');
  Logger.log(out);
  return out;
}


/**
 * ザバス ホエイプロテイン100 の検証済み追加候補5件をマスタに反映する。
 * 既存の sav-whey-cocoa-980 の行を複製し（copyToで数式ごと）、商品ID・味・
 * 検索キーワードだけ差し替える。抹茶だけ容量800g・タンパク質19.1gと実測値が
 * 違ったため、複製後に個別に上書きする。
 */
function addSavasFlavors() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const lastCol = header.length;

  function col(name) {
    const index = header.indexOf(name);
    if (index === -1) throw new Error('列が見つかりません: ' + name);
    return index;
  }

  let baseRow = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][col('商品ID')]).trim() === 'sav-whey-cocoa-980') {
      baseRow = i + 1;
      break;
    }
  }
  if (baseRow === -1) throw new Error('複製元の行が見つかりません: sav-whey-cocoa-980');

  const candidates = [
    { id: 'sav-whey-caramel-980', flavor: 'キャラメル', keyword: 'ザバス ホエイプロテイン100 980g キャラメル', capacity: 980, serving: 28, protein: 20 },
    { id: 'sav-whey-milktea-980', flavor: 'ミルクティー', keyword: 'ザバス ホエイプロテイン100 980g ミルクティー', capacity: 980, serving: 28, protein: 20 },
    { id: 'sav-whey-strawberry-980', flavor: 'ストロベリー', keyword: 'ザバス ホエイプロテイン100 980g ストロベリー', capacity: 980, serving: 28, protein: 20 },
    { id: 'sav-whey-banana-980', flavor: 'バナナ', keyword: 'ザバス ホエイプロテイン100 980g バナナ', capacity: 980, serving: 28, protein: 20 },
    { id: 'sav-whey-matcha-800', flavor: '抹茶', keyword: 'ザバス ホエイプロテイン100 800g 抹茶', capacity: 800, serving: 28, protein: 19.1 }
  ];

  const lines = [];

  candidates.forEach(function (c) {
    const targetRow = sheet.getLastRow() + 1;
    sheet.getRange(baseRow, 1, 1, lastCol).copyTo(sheet.getRange(targetRow, 1, 1, lastCol));

    sheet.getRange(targetRow, col('商品ID') + 1).setValue(c.id);
    sheet.getRange(targetRow, col('味') + 1).setValue(c.flavor);
    sheet.getRange(targetRow, col('検索キーワード') + 1).setValue(c.keyword);
    sheet.getRange(targetRow, col('容量g') + 1).setValue(c.capacity);
    sheet.getRange(targetRow, col('1食あたりg') + 1).setValue(c.serving);
    sheet.getRange(targetRow, col('タンパク質g/食') + 1).setValue(c.protein);
    sheet.getRange(targetRow, col('ステータス') + 1).setValue('準備中');
    sheet.getRange(targetRow, col('画像URL') + 1).setValue('');
    if (col('備考') !== -1) sheet.getRange(targetRow, col('備考') + 1).setValue('');

    setDerivedFormulas_(sheet, header, targetRow);

    lines.push(c.id + ' / ' + c.flavor + ' 追加（準備中）');
  });

  const message = lines.join('\n') +
    '\n\n次の手順: collectImages() で画像候補を確認 → 画像URLを反映 → ステータスを公開に変更。';

  Logger.log(message);
  return message;
}


/**
 * ザバス追加5件について、画像確認シートの順位1位の画像をマスタに反映し、
 * 公開に切り替えたうえで runPriceFetch() と buildAllPages() まで一括で行う。
 */
function publishSavasFlavors() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const imageSheet = spreadsheet.getSheetByName(CONFIG.IMAGE_CHECK_SHEET_NAME);
  const masterSheet = spreadsheet.getSheetByName(CONFIG.MASTER_SHEET_NAME);

  const targetIds = [
    'sav-whey-caramel-980',
    'sav-whey-milktea-980',
    'sav-whey-strawberry-980',
    'sav-whey-banana-980',
    'sav-whey-matcha-800'
  ];

  const imgValues = imageSheet.getDataRange().getValues();
  const imgHeader = imgValues[0];
  const imgIdCol = imgHeader.indexOf('商品ID');
  const imgRankCol = imgHeader.indexOf('順位');
  const imgImageCol = imgHeader.indexOf('画像');

  const found = {};

  for (let i = 1; i < imgValues.length; i++) {
    const productId = String(imgValues[i][imgIdCol]).trim();
    const rank = Number(imgValues[i][imgRankCol]);

    if (targetIds.indexOf(productId) === -1 || rank !== 1) continue;

    const formula = imageSheet.getRange(i + 1, imgImageCol + 1).getFormula();
    const match = formula.match(/=IMAGE\("([^"]+)"/);
    if (match) found[productId] = match[1];
  }

  const masterValues = masterSheet.getDataRange().getValues();
  const header = masterValues[0];
  const productIdCol = header.indexOf('商品ID');
  const imageUrlCol = header.indexOf('画像URL');
  const statusCol = header.indexOf('ステータス');

  const lines = [];

  targetIds.forEach(function (productId) {
    for (let i = 1; i < masterValues.length; i++) {
      if (String(masterValues[i][productIdCol]).trim() === productId) {
        if (found[productId]) {
          masterSheet.getRange(i + 1, imageUrlCol + 1).setValue(found[productId]);
        }
        masterSheet.getRange(i + 1, statusCol + 1).setValue('公開');
        lines.push(productId + ': 画像=' + (found[productId] || '(見つからず)') + ' / 公開に変更');
        return;
      }
    }
    lines.push(productId + ': マスタに行が見つかりませんでした');
  });

  Logger.log('--- runPriceFetch 開始 ---');
  const fetchResult = runPriceFetch();
  Logger.log(fetchResult);

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = lines.join('\n') + '\n\n' + fetchResult + '\n\nサイトへの反映も完了しました。';
  Logger.log(message);
  return message;
}


/**
 * belegend-peach-900 の栄養成分を、ユーザーが確認した正しい値に修正する。
 * 標準WPCライン（ベリベリベリー）の実測値（30g/21.5g）を流用していたが、
 * OICネクターピーチは実際には1食35gあたりタンパク質20.2gだった。
 */
function fixBelegendPeachProtein() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) {
    const index = header.indexOf(name);
    if (index === -1) throw new Error('列が見つかりません: ' + name);
    return index;
  }

  let targetRow = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][col('商品ID')]).trim() === 'belegend-peach-900') {
      targetRow = i + 1;
      break;
    }
  }
  if (targetRow === -1) throw new Error('行が見つかりません: belegend-peach-900');

  sheet.getRange(targetRow, col('1食あたりg') + 1).setValue(35);
  sheet.getRange(targetRow, col('タンパク質g/食') + 1).setValue(20.2);
  if (col('備考') !== -1) {
    sheet.getRange(targetRow, col('備考') + 1).setValue('');
  }

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = 'belegend-peach-900 を 1食35g/タンパク質20.2g に修正しました。ランキングを再計算しました。';
  Logger.log(message);
  return message;
}


/**
 * オイコスPRO リッチチョコの追加候補を、本番と同じ判定ロジックで検証する。
 * 既存の oikos-pro-vanilla と同じ 240ml/25gタンパク質を使う
 * （どちらも「高吸収タンパク質25g」と表記されており、同じPROラインの値）。
 * マスタにもシートにも書き込まない。
 */
function testOikosProChoco() {
  const credentials = getCredentials_();

  const product = {
    productId: 'test-oikos-pro-choco',
    brand: 'オイコス',
    series: '',
    flavor: 'リッチチョコ',
    method: 'mix',
    form: 'RTD',
    capacity: 240,
    servingSize: 240,
    proteinPerServing: 25,
    keyword: 'オイコス PRO プロテインドリンク リッチチョコ 240ml',
    status: '公開',
    totalProtein: 25
  };

  const items = searchRakuten_(credentials, product.keyword, CONFIG.FETCH_HITS, {
    pages: CONFIG.FETCH_PAGES,
    ngKeyword: buildNgKeyword_(product.form)
  });

  const lines = [];

  if (items.length === 0) {
    lines.push('ヒット0件');
  } else {
    items.forEach(function (item, index) {
      const evaluated = evaluateItem_(product, item);
      lines.push(
        (index + 1) + '位 | ' + item.itemPrice + '円 | ' + (evaluated.rejectReason || '★採用可') +
        '\n      ' + item.cleanName + ' / ' + item.shopName
      );
    });
  }

  const out = lines.join('\n');
  Logger.log(out);
  return out;
}


/**
 * オイコスPRO リッチチョコをマスタに追加する。
 * 既存の oikos-pro-vanilla の行を複製（copyToで数式ごと）、
 * 商品ID・味・検索キーワードだけ差し替える。
 */
function addOikosProChoco() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const lastCol = header.length;

  function col(name) {
    const index = header.indexOf(name);
    if (index === -1) throw new Error('列が見つかりません: ' + name);
    return index;
  }

  let baseRow = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][col('商品ID')]).trim() === 'oikos-pro-vanilla') {
      baseRow = i + 1;
      break;
    }
  }
  if (baseRow === -1) throw new Error('複製元の行が見つかりません: oikos-pro-vanilla');

  const targetRow = sheet.getLastRow() + 1;
  sheet.getRange(baseRow, 1, 1, lastCol).copyTo(sheet.getRange(targetRow, 1, 1, lastCol));

  sheet.getRange(targetRow, col('商品ID') + 1).setValue('oikos-pro-choco');
  sheet.getRange(targetRow, col('味') + 1).setValue('リッチチョコ');
  sheet.getRange(targetRow, col('検索キーワード') + 1).setValue('オイコス PRO プロテインドリンク リッチチョコ 240ml');
  sheet.getRange(targetRow, col('ステータス') + 1).setValue('準備中');
  sheet.getRange(targetRow, col('画像URL') + 1).setValue('');
  if (col('備考') !== -1) sheet.getRange(targetRow, col('備考') + 1).setValue('');

  setDerivedFormulas_(sheet, header, targetRow);

  const message = 'oikos-pro-choco / リッチチョコ 追加（準備中）\n\n次の手順: collectImages() → 画像確認 → 公開に変更。';
  Logger.log(message);
  return message;
}


/**
 * オイコスPRO リッチチョコの画像を反映し、公開に切り替えて
 * runPriceFetch() と buildAllPages() まで一括で行う。
 */
function publishOikosProChoco() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const imageSheet = spreadsheet.getSheetByName(CONFIG.IMAGE_CHECK_SHEET_NAME);
  const masterSheet = spreadsheet.getSheetByName(CONFIG.MASTER_SHEET_NAME);

  const targetId = 'oikos-pro-choco';

  const imgValues = imageSheet.getDataRange().getValues();
  const imgHeader = imgValues[0];
  const imgIdCol = imgHeader.indexOf('商品ID');
  const imgRankCol = imgHeader.indexOf('順位');
  const imgImageCol = imgHeader.indexOf('画像');

  let imageUrl = '';

  for (let i = 1; i < imgValues.length; i++) {
    const productId = String(imgValues[i][imgIdCol]).trim();
    const rank = Number(imgValues[i][imgRankCol]);

    if (productId !== targetId || rank !== 1) continue;

    const formula = imageSheet.getRange(i + 1, imgImageCol + 1).getFormula();
    const match = formula.match(/=IMAGE\("([^"]+)"/);
    if (match) imageUrl = match[1];
    break;
  }

  const masterValues = masterSheet.getDataRange().getValues();
  const header = masterValues[0];
  const productIdCol = header.indexOf('商品ID');
  const imageUrlCol = header.indexOf('画像URL');
  const statusCol = header.indexOf('ステータス');

  let found = false;
  for (let i = 1; i < masterValues.length; i++) {
    if (String(masterValues[i][productIdCol]).trim() === targetId) {
      if (imageUrl) masterSheet.getRange(i + 1, imageUrlCol + 1).setValue(imageUrl);
      masterSheet.getRange(i + 1, statusCol + 1).setValue('公開');
      found = true;
      break;
    }
  }

  const line = found
    ? targetId + ': 画像=' + (imageUrl || '(見つからず)') + ' / 公開に変更'
    : targetId + ': マスタに行が見つかりませんでした';

  Logger.log('--- runPriceFetch 開始 ---');
  const fetchResult = runPriceFetch();
  Logger.log(fetchResult);

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = line + '\n\n' + fetchResult + '\n\nサイトへの反映も完了しました。';
  Logger.log(message);
  return message;
}


/**
 * DNS プロエックス(Pro-X)のRTDドリンク追加候補を、本番と同じ判定ロジックで検証する。
 * 楽天の商品ページで確認した実測値: 1本350mlあたり たんぱく質28.8g、WPI。
 * マスタにもシートにも書き込まない。
 */
function testDnsProX() {
  const credentials = getCredentials_();

  const candidates = [
    { flavor: 'アップル', keyword: 'DNS プロエックス アップル 350ml' },
    { flavor: 'マンゴー', keyword: 'DNS プロエックス マンゴー 350ml' }
  ];

  const lines = [];

  candidates.forEach(function (c) {
    const product = {
      productId: 'test-dns-prox-' + c.flavor,
      brand: 'DNS',
      series: 'プロエックス',
      flavor: c.flavor,
      method: 'wpi',
      form: 'RTD',
      capacity: 350,
      servingSize: 350,
      proteinPerServing: 28.8,
      keyword: c.keyword,
      status: '公開',
      totalProtein: 28.8
    };

    let items;
    try {
      items = searchRakuten_(credentials, c.keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      lines.push(c.flavor + ' [' + c.keyword + ']: エラー ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    if (items.length === 0) {
      lines.push(c.flavor + ' [' + c.keyword + ']: ヒット0件');
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    const reasons = {};
    let best = null;

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);
      if (!evaluated.rejectReason) {
        if (!best || (evaluated.pricePer20g !== null && evaluated.pricePer20g < (best.evaluated.pricePer20g || Infinity))) {
          best = { item: item, evaluated: evaluated };
        }
      } else {
        reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
      }
    });

    if (best) {
      lines.push(
        c.flavor + ' [' + c.keyword + ']: 採用可 — ' + best.item.itemPrice + '円 / ' +
        best.item.shopName + ' / 入数' + best.evaluated.quantity + ' / 20gあたり' + best.evaluated.pricePer20g + '円' +
        '\n      ' + best.item.cleanName
      );
    } else {
      const reasonSummary = Object.keys(reasons)
        .map(function (r) { return r + ':' + reasons[r] + '件'; })
        .join(' / ');
      lines.push(c.flavor + ' [' + c.keyword + ']: 採用できる結果が0件（' + items.length + '件中 ' + reasonSummary + '）');
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  });

  const out = lines.join('\n\n');
  Logger.log(out);
  return out;
}


/**
 * DNS プロエックス(Pro-X)のRTDドリンク2件をマスタに追加する。
 * dns-whey100-630 の行を複製（copyToで数式ごと）し、ブランド関連の項目は
 * そのまま流用、形態・シリーズ・製法・容量・味・検索キーワードは
 * プロエックス用に上書きする。
 */
function addDnsProX() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const lastCol = header.length;

  function col(name) {
    const index = header.indexOf(name);
    if (index === -1) throw new Error('列が見つかりません: ' + name);
    return index;
  }

  let baseRow = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][col('商品ID')]).trim() === 'dns-whey100-630') {
      baseRow = i + 1;
      break;
    }
  }
  if (baseRow === -1) throw new Error('複製元の行が見つかりません: dns-whey100-630');

  const candidates = [
    { id: 'dns-prox-apple-350', flavor: 'アップル', keyword: 'DNS プロエックス アップル 350ml' },
    { id: 'dns-prox-mango-350', flavor: 'マンゴー', keyword: 'DNS プロエックス マンゴー 350ml' }
  ];

  // 前回の実行が列名エラーで途中で止まった際にできた不完全な行が
  // 残っていれば、重複IDにならないよう先に削除してから作り直す。
  candidates.forEach(function (c) {
    for (let i = sheet.getLastRow(); i > baseRow; i--) {
      const idCell = sheet.getRange(i, col('商品ID') + 1).getValue();
      if (String(idCell).trim() === c.id) {
        sheet.deleteRow(i);
      }
    }
  });

  const lines = [];

  candidates.forEach(function (c) {
    const targetRow = sheet.getLastRow() + 1;
    sheet.getRange(baseRow, 1, 1, lastCol).copyTo(sheet.getRange(targetRow, 1, 1, lastCol));

    sheet.getRange(targetRow, col('商品ID') + 1).setValue(c.id);
    sheet.getRange(targetRow, col('形態') + 1).setValue('RTD');
    sheet.getRange(targetRow, col('シリーズ') + 1).setValue('プロエックス');
    sheet.getRange(targetRow, col('製法') + 1).setValue('WPI');
    sheet.getRange(targetRow, col('味') + 1).setValue(c.flavor);
    sheet.getRange(targetRow, col('容量g') + 1).setValue(350);
    sheet.getRange(targetRow, col('1食あたりg') + 1).setValue(350);
    sheet.getRange(targetRow, col('タンパク質g/食') + 1).setValue(28.8);
    sheet.getRange(targetRow, col('検索キーワード') + 1).setValue(c.keyword);
    sheet.getRange(targetRow, col('ステータス') + 1).setValue('準備中');
    sheet.getRange(targetRow, col('画像URL') + 1).setValue('');
    const experienceCol = header.indexOf('体験メモ');
    if (experienceCol !== -1) sheet.getRange(targetRow, experienceCol + 1).setValue('');
    const noteCol = header.indexOf('備考');
    if (noteCol !== -1) sheet.getRange(targetRow, noteCol + 1).setValue('');

    setDerivedFormulas_(sheet, header, targetRow);

    lines.push(c.id + ' / ' + c.flavor + ' 追加（準備中）');
  });

  const message = lines.join('\n') +
    '\n\n次の手順: collectImages() で画像候補を確認 → 画像URLを反映 → ステータスを公開に変更。';

  Logger.log(message);
  return message;
}


/**
 * DNS プロエックス2件について、画像確認シートの順位1位の画像をマスタに反映し、
 * 公開に切り替えたうえで runPriceFetch() と buildAllPages() まで一括で行う。
 */
function publishDnsProX() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const imageSheet = spreadsheet.getSheetByName(CONFIG.IMAGE_CHECK_SHEET_NAME);
  const masterSheet = spreadsheet.getSheetByName(CONFIG.MASTER_SHEET_NAME);

  const targetIds = ['dns-prox-apple-350', 'dns-prox-mango-350'];

  const imgValues = imageSheet.getDataRange().getValues();
  const imgHeader = imgValues[0];
  const imgIdCol = imgHeader.indexOf('商品ID');
  const imgRankCol = imgHeader.indexOf('順位');
  const imgImageCol = imgHeader.indexOf('画像');

  const found = {};

  for (let i = 1; i < imgValues.length; i++) {
    const productId = String(imgValues[i][imgIdCol]).trim();
    const rank = Number(imgValues[i][imgRankCol]);

    if (targetIds.indexOf(productId) === -1 || rank !== 1) continue;

    const formula = imageSheet.getRange(i + 1, imgImageCol + 1).getFormula();
    const match = formula.match(/=IMAGE\("([^"]+)"/);
    if (match) found[productId] = match[1];
  }

  const masterValues = masterSheet.getDataRange().getValues();
  const header = masterValues[0];
  const productIdCol = header.indexOf('商品ID');
  const imageUrlCol = header.indexOf('画像URL');
  const statusCol = header.indexOf('ステータス');

  const lines = [];

  targetIds.forEach(function (productId) {
    for (let i = 1; i < masterValues.length; i++) {
      if (String(masterValues[i][productIdCol]).trim() === productId) {
        if (found[productId]) {
          masterSheet.getRange(i + 1, imageUrlCol + 1).setValue(found[productId]);
        }
        masterSheet.getRange(i + 1, statusCol + 1).setValue('公開');
        lines.push(productId + ': 画像=' + (found[productId] || '(見つからず)') + ' / 公開に変更');
        return;
      }
    }
    lines.push(productId + ': マスタに行が見つかりませんでした');
  });

  Logger.log('--- runPriceFetch 開始 ---');
  const fetchResult = runPriceFetch();
  Logger.log(fetchResult);

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = lines.join('\n') + '\n\n' + fetchResult + '\n\nサイトへの反映も完了しました。';
  Logger.log(message);
  return message;
}


/**
 * DNS プロエックス2件の「タグ」列を修正する。
 * dns-whey100-630 の行を複製した際、タグ列の「WPC」がそのまま残っており、
 * 実際はWPIなのにページの製法バッジが「WPC」と誤表示されていた。
 */
function fixDnsProXTags() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const productIdCol = header.indexOf('商品ID');
  const tagCol = header.indexOf('タグ');

  const targetIds = ['dns-prox-apple-350', 'dns-prox-mango-350'];
  const lines = [];

  for (let i = 1; i < values.length; i++) {
    const productId = String(values[i][productIdCol]).trim();
    if (targetIds.indexOf(productId) === -1) continue;

    const before = String(values[i][tagCol]);
    const after = before.replace(/WPC/g, 'WPI');
    sheet.getRange(i + 1, tagCol + 1).setValue(after);
    lines.push(productId + ': ' + before + ' → ' + after);
  }

  Logger.log(lines.join('\n'));

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = lines.join('\n') + '\n\nサイトへの反映も完了しました。';
  Logger.log(message);
  return message;
}


/**
 * マスタ全体の「停止」「準備中」商品を一覧化する。
 * 今日いくつかの判定ロジックの不具合（容量誤認・タンパク質量誤認）を
 * 直したので、以前は失敗していた商品が今なら拾えるかもしれない。
 * 再テストの対象を選ぶための一覧。
 */
function listStoppedAndPending() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) { return header.indexOf(name); }

  const idCol = col('商品ID');
  const brandCol = col('ブランド');
  const flavorCol = col('味');
  const formCol = col('形態');
  const capCol = col('容量g');
  const statusCol = col('ステータス');
  const keywordCol = col('検索キーワード');
  const noteCol = col('備考');

  const stopped = [];
  const pending = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const status = String(row[statusCol]).trim();
    const line = row[idCol] + ' | ' + row[brandCol] + ' | ' + row[flavorCol] + ' | ' +
      row[formCol] + ' | ' + row[capCol] + 'g | [' + row[keywordCol] + '] | 備考:' + row[noteCol];

    if (status === '停止') stopped.push(line);
    if (status === '準備中') pending.push(line);
  }

  const out = '=== 停止 (' + stopped.length + '件) ===\n' + stopped.join('\n') +
    '\n\n=== 準備中 (' + pending.length + '件) ===\n' + pending.join('\n');

  Logger.log(out);
  return out;
}


/**
 * 今日の修正（容量誤認・タンパク質量誤認・小規模詰め合わせセット検出）で
 * 拾えるようになったかもしれない、既存の停止/準備中商品をまとめて再テストする。
 * 既存のマスタ行（栄養成分は入力済み）をそのまま使い、検索キーワードも既存のものを使う。
 * マスタにもシートにも書き込まない。
 */
function retestKnownFailures() {
  const targetIds = [
    'belegend-berry-1000', 'belegend-banana-1000', 'grong-whey-basic-1000',
    'ult-whey-choco-1000', 'myp-impact-choco-1000', 'valx-whey-choco-1000',
    'alpron-whey-choco-1000', 'on-goldstandard-choco', 'bulk-bigwhey-1000',
    'in-protein-musclefitplus-cafelate-840', 'in-protein-musclefit-vanilla-840',
    'in-protein-musclefit-cocoa-840', 'in-protein-musclefit-ramune-840',
    'in-protein-musclefit-caramel-840', 'in-protein-soyprotein-660',
    'tanpact-milk', 'sav-protein-lychee-430', 'in-protein-cafeole-350',
    'kentai-power-protein', 'dns-whey100-cafeole', 'dns-whey100-1000'
  ];

  const credentials = getCredentials_();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) { return header.indexOf(name); }

  const lines = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const productId = String(row[col('商品ID')]).trim();

    if (targetIds.indexOf(productId) === -1) continue;

    const capacity = Number(row[col('容量g')]) || null;
    const servingSize = Number(row[col('1食あたりg')]) || null;
    const proteinPerServing = Number(row[col('タンパク質g/食')]) || null;
    const keyword = String(row[col('検索キーワード')]).trim();
    const form = String(row[col('形態')]).trim();

    if (!keyword) {
      lines.push(productId + ': 検索キーワード未入力のためスキップ');
      continue;
    }
    if (!capacity || !servingSize || !proteinPerServing) {
      lines.push(productId + ': 容量/1食あたり/タンパク質のいずれか未入力のためスキップ（' + keyword + '）');
      continue;
    }

    const product = {
      productId: productId,
      brand: String(row[col('ブランド')]).trim(),
      series: String(row[col('シリーズ')]).trim(),
      flavor: String(row[col('味')]).trim(),
      method: String(row[col('製法')]).trim().toLowerCase(),
      form: form,
      capacity: capacity,
      servingSize: servingSize,
      proteinPerServing: proteinPerServing,
      keyword: keyword,
      status: '公開',
      totalProtein: (capacity / servingSize) * proteinPerServing
    };

    let items;
    try {
      items = searchRakuten_(credentials, keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(form)
      });
    } catch (e) {
      lines.push(productId + ' [' + keyword + ']: エラー ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      continue;
    }

    if (items.length === 0) {
      lines.push(productId + ' [' + keyword + ']: ヒット0件');
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      continue;
    }

    const reasons = {};
    let best = null;

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);
      if (!evaluated.rejectReason) {
        if (!best || item.itemPrice < best.item.itemPrice) {
          best = { item: item, evaluated: evaluated };
        }
      } else {
        reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
      }
    });

    if (best) {
      lines.push(
        productId + ' [' + keyword + ']: 採用可 — ' + best.item.itemPrice + '円 / ' + best.item.shopName +
        (best.evaluated.pricePer20g ? ' / 20gあたり' + best.evaluated.pricePer20g + '円' : '') +
        '\n      ' + best.item.cleanName
      );
    } else {
      const reasonSummary = Object.keys(reasons)
        .map(function (r) { return r + ':' + reasons[r] + '件'; })
        .join(' / ');
      lines.push(productId + ' [' + keyword + ']: 採用できる結果が0件（' + items.length + '件中 ' + reasonSummary + '）');
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  }

  const out = lines.join('\n\n');
  Logger.log(out);
  return out;
}


/**
 * 再テストで採用可だった3件を復活させる。
 *   - dns-whey100-cafeole: 1食あたりg/タンパク質g/食が未入力だったので補完
 *     （35gの使い切りパックなので1食=35g、タンパク質はwhey100の実測値24.2gと同じ）
 *   - valx-whey-choco-1000 / on-goldstandard-choco: 栄養成分は既に正しく入力済みで、
 *     コード側の不具合（容量誤認・小規模詰め合わせセット検出漏れ）だけが原因だったので
 *     ステータスを変えるだけでよい。
 * いずれも画像URLが古い/無い可能性があるため、準備中にしてcollectImagesで選び直す。
 */
function reviveThreeFixedProducts() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) { return header.indexOf(name); }

  const targetIds = ['dns-whey100-cafeole', 'valx-whey-choco-1000', 'on-goldstandard-choco'];
  const lines = [];

  for (let i = 1; i < values.length; i++) {
    const productId = String(values[i][col('商品ID')]).trim();
    if (targetIds.indexOf(productId) === -1) continue;

    if (productId === 'dns-whey100-cafeole') {
      sheet.getRange(i + 1, col('1食あたりg') + 1).setValue(35);
      sheet.getRange(i + 1, col('タンパク質g/食') + 1).setValue(24.2);
      setDerivedFormulas_(sheet, header, i + 1);
    }

    sheet.getRange(i + 1, col('ステータス') + 1).setValue('準備中');
    sheet.getRange(i + 1, col('画像URL') + 1).setValue('');
    lines.push(productId + ': 準備中に変更');
  }

  const message = lines.join('\n') + '\n\n次の手順: collectImages() → 画像確認 → 公開に変更。';
  Logger.log(message);
  return message;
}


/**
 * 復活させた3件について、画像確認シートの順位1位の画像をマスタに反映し、
 * 公開に切り替えたうえで runPriceFetch() と buildAllPages() まで一括で行う。
 */
function publishThreeFixedProducts() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const imageSheet = spreadsheet.getSheetByName(CONFIG.IMAGE_CHECK_SHEET_NAME);
  const masterSheet = spreadsheet.getSheetByName(CONFIG.MASTER_SHEET_NAME);

  const targetIds = ['dns-whey100-cafeole', 'valx-whey-choco-1000', 'on-goldstandard-choco'];

  const imgValues = imageSheet.getDataRange().getValues();
  const imgHeader = imgValues[0];
  const imgIdCol = imgHeader.indexOf('商品ID');
  const imgRankCol = imgHeader.indexOf('順位');
  const imgImageCol = imgHeader.indexOf('画像');

  const found = {};

  for (let i = 1; i < imgValues.length; i++) {
    const productId = String(imgValues[i][imgIdCol]).trim();
    const rank = Number(imgValues[i][imgRankCol]);

    if (targetIds.indexOf(productId) === -1 || rank !== 1) continue;

    const formula = imageSheet.getRange(i + 1, imgImageCol + 1).getFormula();
    const match = formula.match(/=IMAGE\("([^"]+)"/);
    if (match) found[productId] = match[1];
  }

  const masterValues = masterSheet.getDataRange().getValues();
  const header = masterValues[0];
  const productIdCol = header.indexOf('商品ID');
  const imageUrlCol = header.indexOf('画像URL');
  const statusCol = header.indexOf('ステータス');

  const lines = [];

  targetIds.forEach(function (productId) {
    for (let i = 1; i < masterValues.length; i++) {
      if (String(masterValues[i][productIdCol]).trim() === productId) {
        if (found[productId]) {
          masterSheet.getRange(i + 1, imageUrlCol + 1).setValue(found[productId]);
        }
        masterSheet.getRange(i + 1, statusCol + 1).setValue('公開');
        lines.push(productId + ': 画像=' + (found[productId] || '(見つからず)') + ' / 公開に変更');
        return;
      }
    }
    lines.push(productId + ': マスタに行が見つかりませんでした');
  });

  Logger.log('--- runPriceFetch 開始 ---');
  const fetchResult = runPriceFetch();
  Logger.log(fetchResult);

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = lines.join('\n') + '\n\n' + fetchResult + '\n\nサイトへの反映も完了しました。';
  Logger.log(message);
  return message;
}


/**
 * 孤立した古いページを削除する。
 *
 * bulk-bigwhey-1000 / kentai-power-protein / oikos-milk-vanilla は
 * マスタ上ではすでに停止/存在しないが、過去に一度ビルドされた
 * ページファイルがGitHubに残ったままだった（buildAllPagesは追加・更新は
 * するが削除はしないため）。どこからもリンクされていないのに
 * Googleにはクロールされ得る状態で、しかも価格が3週間以上前のまま
 * 更新されないという実害があったため削除する。
 */
function cleanupOrphanedPages() {
  const paths = [
    'items/bulk-bigwhey-1000/index.html',
    'items/kentai-power-protein/index.html',
    'items/oikos-milk-vanilla/index.html'
  ];

  const lines = paths.map(function (path) {
    try {
      const deleted = deleteFromGithub_(path);
      return path + ': ' + (deleted ? '削除しました' : 'そもそも存在しませんでした');
    } catch (e) {
      return path + ': エラー ' + e.message;
    }
  });

  // sitemap.xmlや絞り込みページに残っている可能性があるビルド記録をクリアし、
  // 次回のbuildAllPagesで正しい状態に作り直させる。
  const record = loadBuildRecord_();
  paths.forEach(function (path) { delete record[path]; });
  saveBuildRecord_(record);

  const message = lines.join('\n');
  Logger.log(message);
  return message;
}


/**
 * 記事一覧を href/タイトル/説明で確認する。
 * 「あわせて読みたい」に使える記事の全体像を把握するため。
 */
function dumpArticleList() {
  const articles = listArticles_();
  const lines = articles.map(function (a) {
    return a.href + ' | ' + a.title + ' | ' + (a.description || '');
  });
  const out = lines.join('\n') + '\n\n件数: ' + articles.length;
  Logger.log(out);
  return out;
}


/**
 * 指定した記事の本文（Markdown原文）をそのままログに出す。
 * 既存記事を部分修正する前に、正確な文字列を確認するため。
 */
function dumpArticleBody() {
  const targetSlug = 'tsuzukanakatta';
  const articles = readArticles_();
  const article = articles.filter(function (a) { return a.slug === targetSlug; })[0];

  if (!article) {
    return '見つかりません: ' + targetSlug;
  }

  Logger.log(article.body);
  return article.body;
}


/**
 * 5時間ほど席を外している間に裏取りした3件を検証する。
 *   - belegend-banana-1000: マスタの「そんなバナナ」は現行ラインナップに無く、
 *     後継の「ハンパないバナナ・オレ」(700g)に置き換え。1食30g/タンパク質20.4g。
 *   - grong-whey-basic-1000: 味が未入力だったのでチョコレート風味で確認。
 *     1000g、タンパク質は100gあたり72gという表記から1食30gで21.6gと算出。
 *   - myp-impact-choco-1000: ナチュラルチョコレート、1000g。商品ページに
 *     栄養成分表示が無かったため、同ラインのmyp-impact-milktea-1000の
 *     実測値(30g/20.6g)を流用する想定。
 * ULTORAのチョコレートは、公式ページが11種類から選ぶ形式で、他に単品固定
 * ページも見つからなかったため、今回は対象外（停止のまま）。
 * マスタにもシートにも書き込まない。
 */
function testAwayFindings() {
  const credentials = getCredentials_();

  const candidates = [
    { id: 'belegend-banana-1000', brand: 'ビーレジェンド', method: 'wpc', flavor: 'ハンパないバナナ・オレ',
      capacity: 700, servingSize: 30, proteinPerServing: 20.4,
      keyword: 'ビーレジェンド ホエイプロテイン ハンパないバナナオレ 700g' },
    { id: 'grong-whey-basic-1000', brand: 'グロング', method: 'wpc', flavor: 'チョコレート',
      capacity: 1000, servingSize: 30, proteinPerServing: 21.6,
      keyword: 'グロング ホエイプロテイン ベーシック チョコレート 1kg' },
    { id: 'myp-impact-choco-1000', brand: 'マイプロテイン', method: 'wpc', flavor: 'ナチュラルチョコレート',
      capacity: 1000, servingSize: 30, proteinPerServing: 20.6,
      keyword: 'マイプロテイン Impact ホエイプロテイン ナチュラルチョコレート 1kg' }
  ];

  const lines = [];

  candidates.forEach(function (c) {
    const product = {
      productId: c.id,
      brand: c.brand,
      series: '',
      flavor: c.flavor,
      method: c.method,
      form: 'パウダー',
      capacity: c.capacity,
      servingSize: c.servingSize,
      proteinPerServing: c.proteinPerServing,
      keyword: c.keyword,
      status: '公開',
      totalProtein: (c.capacity / c.servingSize) * c.proteinPerServing
    };

    let items;
    try {
      items = searchRakuten_(credentials, c.keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(product.form)
      });
    } catch (e) {
      lines.push(c.id + ' [' + c.keyword + ']: エラー ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    if (items.length === 0) {
      lines.push(c.id + ' [' + c.keyword + ']: ヒット0件');
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      return;
    }

    const reasons = {};
    let best = null;

    items.forEach(function (item) {
      const evaluated = evaluateItem_(product, item);
      if (!evaluated.rejectReason) {
        if (!best || item.itemPrice < best.item.itemPrice) {
          best = { item: item, evaluated: evaluated };
        }
      } else {
        reasons[evaluated.rejectReason] = (reasons[evaluated.rejectReason] || 0) + 1;
      }
    });

    if (best) {
      lines.push(
        c.id + ' [' + c.keyword + ']: 採用可 — ' + best.item.itemPrice + '円 / ' + best.item.shopName +
        (best.evaluated.pricePer20g ? ' / 20gあたり' + best.evaluated.pricePer20g + '円' : '') +
        '\n      ' + best.item.cleanName
      );
    } else {
      const reasonSummary = Object.keys(reasons)
        .map(function (r) { return r + ':' + reasons[r] + '件'; })
        .join(' / ');
      lines.push(c.id + ' [' + c.keyword + ']: 採用できる結果が0件（' + items.length + '件中 ' + reasonSummary + '）');
    }

    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  });

  const out = lines.join('\n\n');
  Logger.log(out);
  return out;
}


/**
 * belegend-banana-1000 の再テスト。前回はキーワードの表記(「バナナオレ」)が
 * 実際の商品名「バナナ・オレ」と違っていたため、「・」を入れて再確認する。
 */
function retestBelegendBanana() {
  const credentials = getCredentials_();

  const product = {
    productId: 'belegend-banana-1000',
    brand: 'ビーレジェンド',
    series: '',
    flavor: 'ハンパないバナナ・オレ',
    method: 'wpc',
    form: 'パウダー',
    capacity: 700,
    servingSize: 30,
    proteinPerServing: 20.4,
    keyword: 'ビーレジェンド ホエイプロテイン ハンパないバナナ・オレ 700g',
    status: '公開',
    totalProtein: (700 / 30) * 20.4
  };

  const items = searchRakuten_(credentials, product.keyword, CONFIG.FETCH_HITS, {
    pages: CONFIG.FETCH_PAGES,
    ngKeyword: buildNgKeyword_(product.form)
  });

  const lines = [];

  if (items.length === 0) {
    lines.push('ヒット0件');
  } else {
    items.forEach(function (item, index) {
      const evaluated = evaluateItem_(product, item);
      lines.push(
        (index + 1) + '位 | ' + item.itemPrice + '円 | ' + (evaluated.rejectReason || '★採用可') +
        '\n      ' + item.cleanName + ' / ' + item.shopName
      );
    });
  }

  const out = lines.join('\n');
  Logger.log(out);
  return out;
}


/**
 * cleanItemName_ の【】容量保持修正で採用可となった3件を、既存の停止行に反映する。
 * 3件とも商品ID自体はマスタに既存（栄養成分の再確認・キーワード修正が必要だっただけ）。
 *   - belegend-banana-1000: 旧フレーバー「そんなバナナ」→後継「ハンパないバナナ・オレ」(700g)。
 *     1食30g/タンパク質20.4g。
 *   - grong-whey-basic-1000: 味が未入力だったのでチョコレート風味で確定。
 *     1000g、1食30g/タンパク質21.6g（100gあたり72gの表記から算出）。
 *   - myp-impact-choco-1000: ナチュラルチョコレート、1000g。商品ページに栄養成分表示が
 *     無かったため、同ラインmyp-impact-milktea-1000の実測値(30g/20.6g)を流用、備考に明記。
 * 更新前の値をログに残してから上書きする。ステータスは準備中にし、画像URLは空にして
 * collectImages() で選び直す前提。
 */
function addThreeAwayFindingsFlavors() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) {
    const index = header.indexOf(name);
    if (index === -1) throw new Error('列が見つかりません: ' + name);
    return index;
  }

  const updates = {
    'belegend-banana-1000': {
      '味': 'ハンパないバナナ・オレ',
      '検索キーワード': 'ビーレジェンド ホエイプロテイン ハンパないバナナ・オレ 700g',
      '容量g': 700,
      '1食あたりg': 30,
      'タンパク質g/食': 20.4
    },
    'grong-whey-basic-1000': {
      '味': 'チョコレート',
      '検索キーワード': 'グロング ホエイプロテイン ベーシック チョコレート 1kg',
      '容量g': 1000,
      '1食あたりg': 30,
      'タンパク質g/食': 21.6
    },
    'myp-impact-choco-1000': {
      '味': 'ナチュラルチョコレート',
      '検索キーワード': 'マイプロテイン Impact ホエイプロテイン ナチュラルチョコレート 1kg',
      '容量g': 1000,
      '1食あたりg': 30,
      'タンパク質g/食': 20.6,
      '備考': '商品ページに栄養成分表示なし。同ラインmyp-impact-milktea-1000の実測値(30g/20.6g)を流用。'
    }
  };

  const lines = [];

  for (let i = 1; i < values.length; i++) {
    const productId = String(values[i][col('商品ID')]).trim();
    const fields = updates[productId];
    if (!fields) continue;

    const rowNum = i + 1;
    const before = [];
    const after = [];

    Object.keys(fields).forEach(function (name) {
      if (col(name) === -1) return;
      before.push(name + ':' + values[i][col(name)]);
      sheet.getRange(rowNum, col(name) + 1).setValue(fields[name]);
      after.push(name + ':' + fields[name]);
    });

    sheet.getRange(rowNum, col('ステータス') + 1).setValue('準備中');
    sheet.getRange(rowNum, col('画像URL') + 1).setValue('');
    setDerivedFormulas_(sheet, header, rowNum);

    lines.push(productId + ':\n  変更前 ' + before.join(' / ') + '\n  変更後 ' + after.join(' / ') + '\n  ステータス→準備中、画像URLクリア');
  }

  const message = lines.join('\n\n') + '\n\n次の手順: collectImages() で3件の画像候補を確認 → publishThreeAwayFindings() で画像反映・公開・runPriceFetch・buildAllPagesまで一括実行。';
  Logger.log(message);
  return message;
}


/**
 * addThreeAwayFindingsFlavors() で準備中にした3件について、
 * 画像確認シートの順位1位の画像をマスタに反映し、公開に切り替えたうえで
 * runPriceFetch() と buildAllPages() まで一括で行う。
 */
function publishThreeAwayFindings() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const imageSheet = spreadsheet.getSheetByName(CONFIG.IMAGE_CHECK_SHEET_NAME);
  const masterSheet = spreadsheet.getSheetByName(CONFIG.MASTER_SHEET_NAME);

  const targetIds = ['belegend-banana-1000', 'grong-whey-basic-1000', 'myp-impact-choco-1000'];

  const imgValues = imageSheet.getDataRange().getValues();
  const imgHeader = imgValues[0];
  const imgIdCol = imgHeader.indexOf('商品ID');
  const imgRankCol = imgHeader.indexOf('順位');
  const imgImageCol = imgHeader.indexOf('画像');

  const found = {};

  for (let i = 1; i < imgValues.length; i++) {
    const productId = String(imgValues[i][imgIdCol]).trim();
    const rank = Number(imgValues[i][imgRankCol]);

    if (targetIds.indexOf(productId) === -1 || rank !== 1) continue;

    const formula = imageSheet.getRange(i + 1, imgImageCol + 1).getFormula();
    const match = formula.match(/=IMAGE\("([^"]+)"/);
    if (match) found[productId] = match[1];
  }

  const masterValues = masterSheet.getDataRange().getValues();
  const header = masterValues[0];
  const productIdCol = header.indexOf('商品ID');
  const imageUrlCol = header.indexOf('画像URL');
  const statusCol = header.indexOf('ステータス');

  const lines = [];

  targetIds.forEach(function (productId) {
    for (let i = 1; i < masterValues.length; i++) {
      if (String(masterValues[i][productIdCol]).trim() === productId) {
        if (found[productId]) {
          masterSheet.getRange(i + 1, imageUrlCol + 1).setValue(found[productId]);
        }
        masterSheet.getRange(i + 1, statusCol + 1).setValue('公開');
        lines.push(productId + ': 画像=' + (found[productId] || '(見つからず)') + ' / 公開に変更');
        return;
      }
    }
    lines.push(productId + ': マスタに行が見つかりませんでした');
  });

  Logger.log('--- runPriceFetch 開始 ---');
  const fetchResult = runPriceFetch();
  Logger.log(fetchResult);

  Logger.log('--- buildAllPages 開始 ---');
  buildAllPages();
  Logger.log('buildAllPages 完了');

  const message = lines.join('\n') + '\n\n' + fetchResult + '\n\nサイトへの反映も完了しました。';
  Logger.log(message);
  return message;
}


/**
 * 2026-09-22 の runPriceFetch() で「検索0件」になった4件を再テストする。
 * grong-whey-basic-1000 / myp-impact-choco-1000 は前日追加したばかりで、
 * 追加時には普通に検索できていた。ult-whey-milktea-810 / valx-whey-choco-1000
 * も含めて4件同時に0件になったのは、個々の商品が同時に廃盤になったというより
 * 楽天API側の一時的な問題（レート制限・瞬断）を疑う方が自然。
 * マスタの既存キーワードをそのまま使い、書き込みは一切しない。
 */
function retestZeroHitProducts() {
  const targetIds = [
    'grong-whey-basic-1000',
    'myp-impact-choco-1000',
    'ult-whey-milktea-810',
    'valx-whey-choco-1000'
  ];

  const credentials = getCredentials_();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) { return header.indexOf(name); }

  const lines = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const productId = String(row[col('商品ID')]).trim();
    if (targetIds.indexOf(productId) === -1) continue;

    const keyword = String(row[col('検索キーワード')]).trim();
    const form = String(row[col('形態')]).trim();

    if (!keyword) {
      lines.push(productId + ': 検索キーワード未入力');
      continue;
    }

    let items;
    try {
      items = searchRakuten_(credentials, keyword, CONFIG.FETCH_HITS, {
        pages: CONFIG.FETCH_PAGES,
        ngKeyword: buildNgKeyword_(form)
      });
    } catch (e) {
      lines.push(productId + ' [' + keyword + ']: エラー ' + e.message);
      Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
      continue;
    }

    lines.push(productId + ' [' + keyword + ']: ' + items.length + '件ヒット');
    Utilities.sleep(CONFIG.REQUEST_INTERVAL_MS);
  }

  const out = lines.join('\n');
  Logger.log(out);
  return out;
}


/**
 * grong-whey-basic-1000 が API では0件になる件の生データ確認用。
 * NGKeyword無し/有りの両方で、HTTPステータスと生レスポンス（先頭部分）を
 * そのままログに出す。楽天のWeb検索では150件ヒットしているのに、
 * APIだけ0件になる原因を切り分けるため。
 */
function debugZeroHitRawResponse() {
  const credentials = getCredentials_();
  const keyword = 'グロング ホエイプロテイン ベーシック チョコレート 1kg';

  function raw(ngKeyword) {
    const url = CONFIG.API_ENDPOINT +
      '?applicationId=' + encodeURIComponent(credentials.appId) +
      '&accessKey=' + encodeURIComponent(credentials.accessKey) +
      (credentials.affiliateId ? '&affiliateId=' + encodeURIComponent(credentials.affiliateId) : '') +
      '&keyword=' + encodeURIComponent(keyword) +
      (ngKeyword ? '&NGKeyword=' + encodeURIComponent(ngKeyword) : '') +
      '&hits=' + CONFIG.FETCH_HITS +
      '&page=1' +
      '&sort=' + encodeURIComponent('+itemPrice') +
      '&format=json' +
      '&formatVersion=2';

    const response = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: {
        'Origin': CONFIG.ORIGIN,
        'Referer': CONFIG.ORIGIN + '/'
      },
      muteHttpExceptions: true
    });

    return 'URL: ' + url +
      '\nHTTPステータス: ' + response.getResponseCode() +
      '\nレスポンス冒頭600字: ' + response.getContentText().slice(0, 600);
  }

  const withNg = buildNgKeyword_('パウダー');

  const out =
    '=== NGKeywordなし ===\n' + raw('') +
    '\n\n=== NGKeywordあり（' + withNg + '）===\n' + raw(withNg);

  Logger.log(out);
  return out;
}


/**
 * 「価格ログには今日の行が追加されているのに、サイトの更新日時が
 * 前日のまま」という不具合の切り分け用。価格ログシートの末尾10行の
 * 取得日時が本当にDate型として読めているかを確認する。
 * 書き込みは一切しない。
 */
function debugPriceLogLatestRows() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.PRICE_LOG_SHEET_NAME);
  const lastRow = sheet.getLastRow();
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const idCol = header.indexOf('商品ID');
  const atCol = header.indexOf('取得日時');

  const start = Math.max(2, lastRow - 9);
  const values = sheet.getRange(start, 1, lastRow - start + 1, sheet.getLastColumn()).getValues();

  const lines = values.map(function (row, i) {
    const at = row[atCol];
    return '行' + (start + i) + ': ' + row[idCol] +
      ' / 取得日時=' + at +
      ' / typeof=' + (typeof at) +
      ' / instanceof Date=' + (at instanceof Date);
  });

  const out = '最終行: ' + lastRow + '\n' + lines.join('\n');
  Logger.log(out);
  return out;
}


/**
 * サイトの「◯月◯日 更新」ラベルが古いまま止まっている件の切り分け用。
 * buildAllPages() と全く同じ材料（readMasterFull_ / readPriceHistory_ /
 * buildEntries_ / buildUpdatedLabel_）を使って、今この瞬間に計算したら
 * 何が出るかを見る。書き込みは一切しない。
 */
function debugUpdatedLabel() {
  const products = readMasterFull_();
  const published = products.filter(function (p) { return p.status === '公開'; });
  const history = readPriceHistory_();
  const entries = buildEntries_(published, history);

  const label = buildUpdatedLabel_(entries);

  // entries の中で at が一番新しい上位5件も見せる
  const sorted = entries
    .filter(function (e) { return e.price && e.price.at instanceof Date; })
    .sort(function (a, b) { return b.price.at.getTime() - a.price.at.getTime(); })
    .slice(0, 5)
    .map(function (e) {
      return e.product.productId + ': ' + e.price.at;
    });

  const out = '今計算したら: ' + label +
    '\n公開商品数: ' + published.length + ' / entries数: ' + entries.length +
    '\n最新5件:\n' + sorted.join('\n');

  Logger.log(out);
  return out;
}


/**
 * 「サイトが今日も更新されていない」の切り分け用。
 * 価格ログの中で、今日（Asia/Tokyo基準）の取得日時を持つ行が
 * 何件あるかを商品IDごとに数える。0件なら今朝の自動実行
 * （jobFetchAndBuild内のrunPriceFetch）がまるごと失敗している疑い。
 * 書き込みは一切しない。
 */
function debugTodayFetchCoverage() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.PRICE_LOG_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const idCol = header.indexOf('商品ID');
  const atCol = header.indexOf('取得日時');

  const todayStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');

  const todayIds = {};
  let todayCount = 0;
  let latestAt = null;

  for (let i = 1; i < values.length; i++) {
    const at = values[i][atCol];
    if (!(at instanceof Date)) continue;

    if (!latestAt || at > latestAt) latestAt = at;

    const dStr = Utilities.formatDate(at, 'Asia/Tokyo', 'yyyy-MM-dd');
    if (dStr === todayStr) {
      todayIds[String(values[i][idCol]).trim()] = true;
      todayCount++;
    }
  }

  const masterSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const masterValues = masterSheet.getDataRange().getValues();
  const masterHeader = masterValues[0];
  const mIdCol = masterHeader.indexOf('商品ID');
  const mStatusCol = masterHeader.indexOf('ステータス');

  const missing = [];
  for (let i = 1; i < masterValues.length; i++) {
    if (String(masterValues[i][mStatusCol]).trim() !== '公開') continue;
    const id = String(masterValues[i][mIdCol]).trim();
    if (!todayIds[id]) missing.push(id);
  }

  const out = '今日（' + todayStr + '）の取得件数: ' + todayCount + '行\n' +
    'シート全体の最新取得日時: ' + latestAt +
    '\n\n公開商品のうち今日のデータが無いもの（' + missing.length + '件）:\n' + missing.join('\n');

  Logger.log(out);
  return out;
}


/**
 * 「公式・楽天・コンビニで選べるものも値段も違う」系の、買う場所についての
 * 記事本文をダンプする。ゼビオでDNSを買った実体験を追記する場所を探すため。
 */
function dumpBuyingPlaceArticle() {
  const articles = readArticles_();
  const target = articles.filter(function (a) {
    return a.title.indexOf('公式') !== -1 || a.title.indexOf('楽天') !== -1 || a.title.indexOf('買う場所') !== -1;
  });

  const out = target.map(function (a) {
    return '--- ' + a.slug + ' / ' + a.title + ' ---\n' + a.body;
  }).join('\n\n');

  Logger.log(out || '該当する記事が見つかりませんでした。');
  return out;
}


/**
 * 「プロテイン値上げ」の記事を書くための、価格ログの集計。
 * 価格ログを読むだけで、シートにも商品マスタにも一切書き込まない。
 *
 * 見るもの:
 *   1. 価格ログの期間（最初と最後の日付、記録のある日数）
 *   2. 商品ごとの、最初の日と最新の日の価格と変化率
 *      （1日に複数行あるときは、その日の最後の1行を使う）
 *   3. 全体の動き（パウダーの20gあたりの中央値を、最初の日と最新の日で比べる）
 *
 * 注意: 価格ログには「その日に採用した1件」しか入らない。ショップが
 * 変わった商品は、値上げではなく店の入れ替わりで価格が動いている可能性が
 * あるので、「ショップ変更あり」と表示する。記事に使うときは、変更なしの
 * 商品だけを根拠にすること。
 */
function summarizePriceTrend() {
  const history = readPriceHistory_();
  const products = readMasterFull_().filter(function (p) { return p.status === '公開'; });
  const tz = 'Asia/Tokyo';

  function day(at) { return Utilities.formatDate(at, tz, 'yyyy-MM-dd'); }
  function pct(a, b) { return a ? Math.round((b - a) / a * 1000) / 10 : null; }
  function median(list) {
    if (!list.length) return null;
    const s = list.slice().sort(function (x, y) { return x - y; });
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // 商品ごとに「1日1件（その日の最後）」へ畳む。
  const perProduct = [];
  const allDays = {};

  products.forEach(function (p) {
    const rows = (history[p.productId] || []).filter(function (r) { return r.at instanceof Date; });
    if (!rows.length) return;

    const byDay = {};
    rows.forEach(function (r) { byDay[day(r.at)] = r; });
    const days = Object.keys(byDay).sort();
    days.forEach(function (d) { allDays[d] = true; });

    const first = byDay[days[0]];
    const last = byDay[days[days.length - 1]];
    const shops = {};
    days.forEach(function (d) { shops[byDay[d].shopName] = true; });

    perProduct.push({
      p: p,
      name: [p.brand, p.series, p.flavor].filter(Boolean).join(' ') + ' ' + (p.capacity || '') + (p.form === 'RTD' ? 'ml' : 'g'),
      days: days.length,
      firstDay: days[0],
      lastDay: days[days.length - 1],
      first: first,
      last: last,
      shopChanged: Object.keys(shops).length > 1
    });
  });

  const dayList = Object.keys(allDays).sort();
  const out = [];
  out.push('価格ログの期間: ' + (dayList[0] || '(なし)') + ' 〜 ' + (dayList[dayList.length - 1] || '(なし)') +
    ' / 記録のある日数: ' + dayList.length + ' / 商品数: ' + perProduct.length);
  out.push('');
  out.push('--- 商品ごと（最初の日 → 最新の日） ---');

  perProduct.sort(function (a, b) {
    return Math.abs(pct(b.first.price, b.last.price) || 0) - Math.abs(pct(a.first.price, a.last.price) || 0);
  });

  perProduct.forEach(function (x) {
    const priceChange = pct(x.first.price, x.last.price);
    const per20Change = pct(x.first.pricePer20g, x.last.pricePer20g);
    out.push(
      x.p.productId + ' | ' + x.name +
      ' | 日数' + x.days + ' (' + x.firstDay + '→' + x.lastDay + ')' +
      ' | 価格 ' + x.first.price + '→' + x.last.price + '円 (' + (priceChange === null ? '-' : priceChange + '%') + ')' +
      ' | 20g ' + (x.first.pricePer20g || '-') + '→' + (x.last.pricePer20g || '-') + '円 (' + (per20Change === null ? '-' : per20Change + '%') + ')' +
      (x.shopChanged ? ' | ※ショップ変更あり' : '')
    );
  });

  // 全体の動き。ショップ変更のない商品だけ、パウダーに限って中央値を比べる。
  const stable = perProduct.filter(function (x) {
    return !x.shopChanged && x.days >= 2 && x.p.form !== 'RTD' && x.first.pricePer20g && x.last.pricePer20g;
  });

  out.push('');
  out.push('--- 全体の動き（パウダー・ショップ変更なし・2日以上の記録がある ' + stable.length + ' 商品） ---');

  if (stable.length) {
    const m1 = median(stable.map(function (x) { return x.first.pricePer20g; }));
    const m2 = median(stable.map(function (x) { return x.last.pricePer20g; }));
    const up = stable.filter(function (x) { return x.last.pricePer20g > x.first.pricePer20g; }).length;
    const down = stable.filter(function (x) { return x.last.pricePer20g < x.first.pricePer20g; }).length;
    out.push('20gあたりの中央値: ' + Math.round(m1 * 10) / 10 + '円 → ' + Math.round(m2 * 10) / 10 + '円 (' + pct(m1, m2) + '%)');
    out.push('値上がり ' + up + ' 商品 / 値下がり ' + down + ' 商品 / 変化なし ' + (stable.length - up - down) + ' 商品');
  } else {
    out.push('比較できる商品がありません（記録が1日分しかない、またはショップが変わっている）。');
  }

  // 1行ずつ出す（ログが長いと途中で切れることがあるため）。
  out.forEach(function (line) { Logger.log(line); });
  return out.join('\n');
}


/**
 * 価格ログの「急に動いた日」を洗い出す診断。価格ログも商品マスタも読むだけで、
 * 一切書き込まない。
 *
 * 背景: summarizePriceTrend() で、ドリンクの「価格」が1日で数倍になっている
 * 商品が見つかった（例: 1,987円→6,046円）。ドリンクは「その日の1本あたりが
 * 最安の出品」を採用するので、日によって6本・12本・24本入りなど入数の違う
 * 出品に入れ替わると、総額は大きく動くが1本あたりは動かない。つまり
 * 総額の変化は価格の動きではない可能性が高い。それを確かめる。
 *
 * 比べる値:
 *   ドリンク … 1本あたり / パウダー … 20gあたり（無ければ総額）
 * 前の記録日と比べて THRESHOLD 以上動いた日を1行ずつ出す。
 * 各行に、総額・入数・ショップ・商品名の前後も添える。
 *
 * 判定ラベル:
 *   入数違い … 入数が変わっていて、1本あたりの動きは小さい（総額の変化は見かけだけ）
 *   別ショップ … ショップが変わって、比べる値が動いた
 *   要確認 … 上のどちらでもなく、比べる値が大きく動いた（誤マッチの疑い）
 */
function debugPriceJumps() {
  const THRESHOLD = 0.25;
  const history = readPriceHistory_();
  const products = readMasterFull_().filter(function (p) { return p.status === '公開'; });
  const tz = 'Asia/Tokyo';

  function day(at) { return Utilities.formatDate(at, tz, 'yyyy-MM-dd'); }
  function short(s) { s = String(s || ''); return s.length > 46 ? s.slice(0, 46) + '…' : s; }

  const lines = [];
  const tally = { '入数違い': 0, '別ショップ': 0, '要確認': 0 };

  products.forEach(function (p) {
    const rows = (history[p.productId] || []).filter(function (r) { return r.at instanceof Date; });
    if (rows.length < 2) return;

    const byDay = {};
    rows.forEach(function (r) { byDay[day(r.at)] = r; });
    const days = Object.keys(byDay).sort();

    function metric(r) {
      if (p.form === 'RTD') return r.pricePerUnit || null;
      return r.pricePer20g || r.price || null;
    }

    for (let i = 1; i < days.length; i++) {
      const a = byDay[days[i - 1]];
      const b = byDay[days[i]];
      const ma = metric(a);
      const mb = metric(b);
      if (!ma || !mb) continue;

      const change = (mb - ma) / ma;
      if (Math.abs(change) < THRESHOLD) continue;

      let label = '要確認';
      if (a.shopName !== b.shopName) {
        label = '別ショップ';
      } else if (a.quantity !== b.quantity) {
        label = '入数違い';
      }
      tally[label]++;

      lines.push(
        '[' + label + '] ' + p.productId + ' ' + days[i - 1] + '→' + days[i] +
        ' | ' + (p.form === 'RTD' ? '1本' : '20g') + ' ' + ma + '→' + mb + '円 (' + Math.round(change * 100) + '%)' +
        ' | 総額 ' + a.price + '→' + b.price +
        ' | 入数 ' + (a.quantity || '-') + '→' + (b.quantity || '-') +
        ' | 店 ' + short(a.shopName) + '→' + short(b.shopName) +
        ' | 名 ' + short(a.itemName) + '→' + short(b.itemName)
      );
    }
  });

  const out = [
    '急に動いた日（前の記録日と比べて ' + Math.round(THRESHOLD * 100) + '% 以上）: ' + lines.length + ' 件',
    '内訳: 入数違い ' + tally['入数違い'] + ' / 別ショップ ' + tally['別ショップ'] + ' / 要確認 ' + tally['要確認'],
    ''
  ].concat(lines.sort());

  out.forEach(function (line) { Logger.log(line); });
  return out.join('\n');
}


// ============================================================
// 価格ログの見出し行のずれ（調査と修正）
// ============================================================

/** 価格ログの正しい列の並び。runPriceFetch が追記する順番と同じ。 */
const PRICE_LOG_HEADER_ = [
  '商品ID', 'モール', '形態', '価格', '送料', '入数', '1本あたり', '20gあたり',
  '取得日時', 'URL', '画像URL', '楽天での商品名', 'ショップ名'
];

/**
 * 価格ログの見出し行が、実際に追記されているデータの並びと合っているかを調べる。
 * 読むだけで、何も書き込まない。
 *
 * 背景: debugPriceJumps() の結果で、「ショップ名」として読み込んだ値が
 * 商品名、「楽天での商品名」として読み込んだ値が画像URLになっていた。
 * 画像URLの列が見出し行から抜けている（見出しが1つ少ない）疑いがある。
 *
 * データ行の10列目（J）〜13列目（M）を見て、
 *   新しい並び … J=URL, K=画像URL(http…), L=商品名, M=ショップ名
 * になっている行が全部かを数える。
 */
function checkPriceLogHeader() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.PRICE_LOG_SHEET_NAME);
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  const values = sheet.getRange(1, 1, lastRow, Math.max(lastCol, 13)).getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });

  const out = [];
  out.push('最終行: ' + lastRow + ' / 最終列: ' + lastCol);
  out.push('--- 現在の見出し行 ---');
  header.forEach(function (h, i) { out.push((i + 1) + '列目: ' + (h || '(空)')); });

  function short(v) { v = String(v === null || v === undefined ? '' : v); return v.length > 42 ? v.slice(0, 42) + '…' : v; }
  function isImageUrl(v) { return /^https?:\/\/.*(thumbnail|image)/i.test(String(v)); }

  let newLayout = 0, oldLayout = 0, other = 0;
  const otherRows = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (!row[0]) continue;
    const imageInK = isImageUrl(row[10]);
    const shopInM = String(row[12] || '').trim() !== '';
    if (imageInK && shopInM) newLayout++;
    else if (!imageInK && !shopInM) oldLayout++;
    else { other++; if (otherRows.length < 5) otherRows.push(i + 1); }
  }

  out.push('');
  out.push('--- データ行の並び ---');
  out.push('新しい並び（K列に画像URL、M列にショップ名）: ' + newLayout + ' 行');
  out.push('古い並び（K列が画像URLでなく、M列が空）: ' + oldLayout + ' 行');
  out.push('どちらでもない: ' + other + ' 行' + (otherRows.length ? '（例: ' + otherRows.join(', ') + '行目）' : ''));

  out.push('');
  out.push('--- 見本（2行目 / 真ん中 / 最終行）のJ〜M列 ---');
  [2, Math.floor((lastRow + 2) / 2), lastRow].forEach(function (r) {
    const row = values[r - 1];
    out.push(r + '行目: J=' + short(row[9]) + ' | K=' + short(row[10]) + ' | L=' + short(row[11]) + ' | M=' + short(row[12]));
  });

  const same = PRICE_LOG_HEADER_.every(function (h, i) { return header[i] === h; });
  const safe = !same && newLayout > 0 && oldLayout === 0 && other === 0;

  out.push('');
  out.push('見出し行は正しい並びか: ' + (same ? 'はい（直す必要なし）' : 'いいえ'));
  out.push('fixPriceLogHeader() で直して安全か: ' + (safe ? 'はい（全データ行が新しい並び）' : (same ? '不要' : 'いいえ（古い並びの行が混ざっている。先に相談）')));

  out.forEach(function (line) { Logger.log(line); });
  return out.join('\n');
}


/**
 * 価格ログの並びを直す。次の2つだけを書き換え、ほかの行には触らない。
 *
 *   1. 古い並びの行（画像URLの列が無かった頃に追記された行）を、新しい並びに直す。
 *      K列（商品名）とL列（ショップ名）を1列右へずらし、K列は空にする。
 *      対象は「K列が画像URLではなく、L列が入っていて、M列が空」の行だけ。
 *   2. 見出し行（1行目）を、正しい13列の並びに書き直す。
 *
 * 新しい並びでも古い並びでもない行が1行でもあれば、何も変更せずに中止する。
 * 直したあとは、続けて buildAllPages() を実行するとサイトのショップ名の表示が直る。
 * 何を直したかは、行番号と変更前の値をログに残す。
 */
function fixPriceLogHeader() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.PRICE_LOG_SHEET_NAME);
  const lastRow = sheet.getLastRow();
  const values = sheet.getRange(1, 1, lastRow, Math.max(sheet.getLastColumn(), 13)).getValues();

  function isImageUrl(v) { return /^https?:\/\/.*(thumbnail|image)/i.test(String(v)); }
  function has(v) { return String(v === null || v === undefined ? '' : v).trim() !== ''; }

  const oldRows = [];
  const badRows = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (!row[0]) continue;

    const isNew = isImageUrl(row[10]) && has(row[12]);
    const isOld = !isImageUrl(row[10]) && has(row[10]) && has(row[11]) && !has(row[12]);

    if (isNew) continue;
    if (isOld) oldRows.push(i + 1);
    else badRows.push(i + 1);
  }

  if (badRows.length > 0) {
    const message = '中止しました: 新しい並びでも古い並びでもない行があります（' + badRows.slice(0, 10).join(', ') + '行目など）。何も変更していません。';
    Logger.log(message);
    return message;
  }

  const lines = [];

  oldRows.forEach(function (r) {
    const row = values[r - 1];
    lines.push(r + '行目: ' + row[0] + ' 変更前 K=' + String(row[10]).slice(0, 30) + ' | L=' + String(row[11]).slice(0, 30));
    sheet.getRange(r, 11, 1, 3).setValues([['', row[10], row[11]]]);
  });

  const before = values[0].slice(0, 13).map(function (v) { return String(v).trim(); }).join(' / ');

  sheet.getRange(1, 1, 1, PRICE_LOG_HEADER_.length).setValues([PRICE_LOG_HEADER_]);
  sheet.getRange(1, 1, 1, PRICE_LOG_HEADER_.length).setFontWeight('bold');

  const message = '価格ログを直しました。\n' +
    '古い並びの行を直した数: ' + oldRows.length + '\n' + lines.join('\n') +
    '\n見出し 変更前: ' + before + '\n見出し 変更後: ' + PRICE_LOG_HEADER_.join(' / ') +
    '\n次に buildAllPages() を実行してください。';
  Logger.log(message);
  return message;
}


/**
 * エクスプロージョン3kg（exp-whey-milkchoco-3000）の価格ログから、
 * 別商品（スキムミルクプロテイン「SMP」）を拾っていた初期の行を探す。読むだけ。
 *
 * 8月27〜28日は、検索で「エクスプロージョン スキムミルクプロテイン SMP 3kg」を
 * 誤って採用しており、総額5,499円（20gあたり52.6円）が記録されている。
 * 8月29日から正しいWPCの出品に替わった。この誤った行が残っていると、
 * 商品ページの価格推移グラフが「52.6円→131.3円」と急に跳ねて見える。
 *
 * 削除するときは applyCleanExpSmpRows() を使う。先にこの関数で対象を確認すること。
 */
function listExpSmpRows() {
  return cleanExpSmpRows_(false);
}

/** 上の listExpSmpRows() で確認した行を、価格ログから削除する。 */
function applyCleanExpSmpRows() {
  return cleanExpSmpRows_(true);
}

function cleanExpSmpRows_(apply) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.PRICE_LOG_SHEET_NAME);
  const lastRow = sheet.getLastRow();
  const values = sheet.getRange(1, 1, lastRow, 13).getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('商品ID');
  const nameCol = header.indexOf('楽天での商品名');
  const atCol = header.indexOf('取得日時');

  if (idCol === -1 || nameCol === -1 || header.indexOf('画像URL') === -1) {
    const message = '中止しました: 見出し行が正しい並びではありません。先に fixPriceLogHeader() を実行してください。';
    Logger.log(message);
    return message;
  }

  const targets = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (String(row[idCol]) !== 'exp-whey-milkchoco-3000') continue;
    const name = String(row[nameCol]);
    if (/スキムミルク|SMP/i.test(name)) targets.push(i + 1);
  }

  const lines = targets.map(function (r) {
    const row = values[r - 1];
    const at = row[atCol] instanceof Date ? Utilities.formatDate(row[atCol], 'Asia/Tokyo', 'yyyy-MM-dd HH:mm') : row[atCol];
    return r + '行目: ' + at + ' | 価格 ' + row[header.indexOf('価格')] + ' | ' + String(row[nameCol]).slice(0, 50);
  });

  if (!apply) {
    const message = '削除の対象（まだ削除していません）: ' + targets.length + ' 行\n' + lines.join('\n') +
      '\n問題なければ applyCleanExpSmpRows() を実行してください。';
    Logger.log(message);
    return message;
  }

  // 行番号がずれないよう、下の行から消す。
  targets.slice().sort(function (a, b) { return b - a; }).forEach(function (r) { sheet.deleteRow(r); });

  const message = '削除しました: ' + targets.length + ' 行\n' + lines.join('\n') + '\n次に buildAllPages() を実行してください。';
  Logger.log(message);
  return message;
}
