/**
 * 07_Article.gs
 * 記事を書いて公開するための処理。
 *
 * 原稿は「記事」シートに置く。スマホからでも書けるようにするため、
 * ファイルではなくスプレッドシートを原稿の置き場にしている。
 *
 * URL は https://proteinzukan.com/<記事ID>/ になる。
 *
 * 【本文に書ける埋め込み】
 *   {{item:exp-whey-milkchoco-3000}}   … 商品カードを1枚
 *   {{list:RTD}}                       … ドリンクを安い順に（最大6件）
 *   {{list:パウダー:3}}                … パウダーを3件だけ
 *   {{pr:商品名|https://...|一言}}     … PR表示付きのアフィリエイトリンク
 *
 * 埋め込みは生成のたびに最新の価格で描き直される。
 * 記事本文に価格を直接書くと古くなるが、埋め込みなら古くならない。
 *
 * 【PRカードについて】
 * {{pr:...}} だけは区切りが「|」になる。リンクに「:」が入るため。
 * 商品カードとは見た目を分け、「PR」の表示と rel="sponsored" を必ず付ける。
 * 実際に使っていない商品には貼らないこと。
 *
 * 【並び順】
 * 一覧に出すときは公開日の新しい順。同じ日付ならシートの下の行を新しいものとして扱う。
 * トップページには先頭の数本だけを出し、残りは /articles/ へ送る。
 *
 * 【使い方】
 * 1. setupArticleSheet()  … 「記事」シートを作る
 * 2. シートに原稿を書く（ステータスを「公開」にする）
 * 3. buildAllPages()      … 記事も一緒に生成される
 */

const ARTICLE = {
  SHEET_NAME: '記事',

  // {{list:...}} で出す既定の件数
  DEFAULT_LIST_COUNT: 5,

  // 一覧に出す件数の上限
  MAX_LIST_COUNT: 8
};

const ARTICLE_HEADERS = [
  '記事ID', 'タイトル', '説明（検索結果に出る文）', '公開日', '更新日', 'ステータス', '本文'
];

// ============================================================
// 公開関数
// ============================================================

/**
 * 記事シートを作る。既にあれば何もしない。
 */
function setupArticleSheet() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = spreadsheet.getSheetByName(ARTICLE.SHEET_NAME);

  if (sheet) {
    Logger.log('シートは既にあります: ' + ARTICLE.SHEET_NAME);
    return 'シートは既にあります。';
  }

  sheet = spreadsheet.insertSheet(ARTICLE.SHEET_NAME);
  sheet.getRange(1, 1, 1, ARTICLE_HEADERS.length).setValues([ARTICLE_HEADERS]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 200);
  sheet.setColumnWidth(2, 300);
  sheet.setColumnWidth(3, 320);
  sheet.setColumnWidth(7, 640);

  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['公開', '下書き'], true)
    .build();
  sheet.getRange(2, 6, 200, 1).setDataValidation(rule);

  Logger.log('記事シートを作りました。');
  return '記事シートを作りました。A列に記事ID（URLになる半角英数字）、G列に本文を書いてください。';
}

/**
 * 記事ページを生成する。
 * buildAllPages から呼ばれる。単体でも実行できる。
 *
 * @return {Array} [{path, html}] 生成したページ
 */
function buildArticlePages_(entriesById) {
  const articles = readArticles_();
  const pages = [];

  articles.forEach(function (article) {
    const bodyHtml = renderArticleBody_(article.body, entriesById) + powderGateHtml_(article.slug, entriesById);
    pages.push({
      path: article.slug + '/index.html',
      html: buildArticleHtml_(article, bodyHtml)
    });
  });

  return pages;
}

/**
 * 「導入窓口」: ドリンク・コンビニ価格の記事の最後に、粉プロテインの入口を出す。
 *
 * 検索から来る人の多くは、コンビニやドリンクの値段を調べに来ている。
 * その人たちが「毎日飲むなら粉」と比べられる場所を、記事の末尾に1つ置く。
 * 中身は記事ごとに書かず、その日の楽天の最安から自動で作る（古くならない）。
 *
 * 出す記事は SLUGS だけ（粉の記事・体験の記事には出さない）。
 * 増やしたい記事があれば SLUGS に足す。
 * CSS は足さない（足すと全ページが再生成になるため、インラインで指定している）。
 */
const POWDER_GATE = {
  SLUGS: [
    'conbini-430', 'seven-savas-nedan', 'seven-protein-drink', 'famima-myprotein-banana',
    'oikos', 'oikos-nedan', 'oikos-yogurt-drink', 'ultora-shake-nedan',
    'shokuba-protein', 'shucchou-protein'
  ],
  // 試しやすい大きさ（500g〜1.2kg）に絞る。3kgの大袋が最安でも、最初の1袋には向かないため。
  MIN_G: 500,
  MAX_G: 1200,
  COUNT: 3
};

/** 試しやすい大きさ（POWDER_GATE の範囲）の粉を、20gあたりの安い順に count 件。byForm は形態ごとに安い順に並んだもの。 */
function cheapestTrialPowders_(byForm, count) {
  return (byForm['パウダー'] || [])
    .filter(function (e) {
      const cap = Number(e.product.capacity);
      return Number(e.unitValue) > 0 && cap >= POWDER_GATE.MIN_G && cap <= POWDER_GATE.MAX_G;
    })
    .slice(0, count);
}

function powderGateHtml_(slug, entriesById) {
  if (POWDER_GATE.SLUGS.indexOf(slug) < 0) return '';

  const list = Object.keys(entriesById || {})
    .map(function (id) { return entriesById[id]; })
    .filter(function (e) {
      const cap = Number(e.product.capacity);
      return e.product.form === 'パウダー' && Number(e.unitValue) > 0 && cap >= POWDER_GATE.MIN_G && cap <= POWDER_GATE.MAX_G;
    })
    .sort(function (a, b) { return a.unitValue - b.unitValue; })
    .slice(0, POWDER_GATE.COUNT);

  // 2つ未満なら「並べる」意味がないので出さない
  if (list.length < 2) return '';

  const low = Math.round(Number(list[0].unitValue));
  const high = Math.round(Number(list[list.length - 1].unitValue));
  const range = low === high ? low + '円' : low + '〜' + high + '円';

  return [
    '<div class="embed">',
    '<div class="ttl">毎日飲むなら、粉で比べると</div>',
    '<p style="margin:12px 0 4px">同じタンパク質20gあたりに直して並べるための、粉プロテインの最安です。楽天市場の価格（毎日更新）で、いまは1杯' + range + '。500g〜1.2kgの袋だけに絞っています。</p>',
    list.map(function (e) { return renderItemCard_(toCard_(e)); }).join('\n'),
    '<p style="margin:10px 0 0;font-size:12px"><a href="/hajimete-protein/" style="text-decoration:underline">はじめての1袋の選び方</a>　／　<a href="/naze-20g/" style="text-decoration:underline">なぜ「20gあたり」で比べるのか</a>　／　<a href="/methods/wpc/" style="text-decoration:underline">粉プロテイン（WPC）を安い順に全部見る</a></p>',
    '</div>'
  ].join('\n');
}

/**
 * 記事の一覧（トップページと /articles/ に出す用）。
 * 公開日の新しい順に並べる。
 */
function listArticles_() {
  return sortArticlesNewestFirst_(readArticles_()).map(function (a) {
    return {
      title: a.title,
      description: a.description,
      href: '/' + a.slug + '/'
    };
  });
}

/**
 * 新しい順に並べ替える。
 * 公開日が入っていない、または同じ日付のときは、
 * シートで下にある行のほうを新しいものとして扱う。
 */
function sortArticlesNewestFirst_(articles) {
  return articles.slice().sort(function (a, b) {
    const at = a.publishedAt ? a.publishedAt.getTime() : 0;
    const bt = b.publishedAt ? b.publishedAt.getTime() : 0;

    if (at !== bt) return bt - at;

    return b.order - a.order;
  });
}

/**
 * 記事だけを作り直す。文章を直したときの確認用。
 *
 * 注意: この関数はトップページと /articles/ を作り直さない。
 * 記事を増やしたときは buildAllPages を実行すること。
 */
function buildArticlesOnly() {
  const products = readMasterFull_();
  const history = readPriceHistory_();
  const entries = buildEntries_(products.filter(function (p) { return p.status === '公開'; }), history);

  const entriesById = {};
  entries.forEach(function (e) { entriesById[e.product.productId] = e; });

  const pages = buildArticlePages_(entriesById);

  if (pages.length === 0) {
    return 'ステータスが「公開」の記事がありません。';
  }

  const record = loadBuildRecord_();
  let uploaded = 0;

  pages.forEach(function (page) {
    putTextToGithub_(page.path, page.html);
    record[page.path] = md5_(page.html);
    uploaded++;
    Utilities.sleep(350);
  });

  saveBuildRecord_(record);

  const message = '記事を更新しました: ' + uploaded + '件\n' +
    '※ トップページと読みもの一覧は更新していません。記事を追加したときは buildAllPages を実行してください。\n' +
    pages.map(function (p) { return siteUrl_(p.path); }).join('\n');
  Logger.log(message);
  return message;
}

// ============================================================
// 読み込み
// ============================================================

// 08 repo_articles の readArticles_ に置き換えた（シート＋リポジトリの _articles/）。これは元の版で、どこからも呼ばれない。
function readArticlesSheetOnly_old_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet || sheet.getLastRow() < 2) {
    return [];
  }

  const values = sheet.getDataRange().getValues();
  const col = {};

  values[0].forEach(function (name, index) {
    const key = String(name).trim();
    if (key && col[key] === undefined) col[key] = index;
  });

  function text(row, name) {
    return col[name] === undefined ? '' : String(row[col[name]] || '').trim();
  }

  function dateLabel(row, name) {
    if (col[name] === undefined) return '';
    const value = row[col[name]];
    if (value instanceof Date) {
      return Utilities.formatDate(value, 'Asia/Tokyo', 'yyyy年M月d日');
    }
    return String(value || '').trim();
  }

  // 並べ替えに使うので、表示用の文字列とは別に日付そのものも持っておく
  function rawDate(row, name) {
    if (col[name] === undefined) return null;
    const value = row[col[name]];
    return value instanceof Date ? value : null;
  }

  const articles = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const slug = text(row, '記事ID');

    if (!slug) continue;
    if (text(row, 'ステータス') !== '公開') continue;

    articles.push({
      slug: slug,
      title: text(row, 'タイトル'),
      description: text(row, '説明（検索結果に出る文）'),
      publishedLabel: dateLabel(row, '公開日'),
      updatedLabel: dateLabel(row, '更新日'),
      publishedAt: rawDate(row, '公開日'),
      order: i,
      body: col['本文'] === undefined ? '' : String(row[col['本文']] || '')
    });
  }

  return articles;
}

// ============================================================
// 本文の変換
// ============================================================

/**
 * 本文（Markdown＋埋め込み記法）をHTMLにする。
 *
 * 埋め込みの結果は複数行のHTMLになるため、先にHTML化すると
 * Markdown変換が途中の行を本文として扱ってしまう。
 * そこで、埋め込みをいったん目印に置き換えてから変換し、
 * 変換が終わったあとで戻す。
 */
function renderArticleBody_(body, entriesById) {
  const byId = entriesById || {};

  // 一覧で使えるよう、形態ごとに安い順で並べておく
  const byForm = {};

  Object.keys(byId).forEach(function (id) {
    const e = byId[id];
    const form = e.product.form || 'その他';
    if (!byForm[form]) byForm[form] = [];
    byForm[form].push(e);
  });

  Object.keys(byForm).forEach(function (form) {
    byForm[form].sort(function (a, b) { return a.unitValue - b.unitValue; });
  });

  const blocks = [];

  const withTokens = String(body || '').replace(/\{\{(item|list|pr|img|small):([^}]+)\}\}/g, function (whole, kind, rest) {
    blocks.push(renderEmbed_(kind, rest, byId, byForm));
    return '\n\n' + embedToken_(blocks.length - 1) + '\n\n';
  });

  let html = markdownToHtml_(withTokens);

  blocks.forEach(function (block, index) {
    const token = embedToken_(index);
    // 目印が段落に包まれている場合と、そのまま残っている場合の両方を戻す
    html = html.split('<p>' + token + '</p>').join(block).split(token).join(block);
  });

  return html;
}

/** 埋め込みの目印。本文に現れない文字列にする。 */
function embedToken_(index) {
  return '@@PZ_EMBED_' + index + '@@';
}

/**
 * {{item:...}} または {{list:...}} 1つぶんのHTMLを作る。
 */
function renderEmbed_(kind, rest, byId, byForm) {
  // PRカードだけは区切りを「|」にする。
  // リンクに「https://」が含まれるので、「:」で分けられないため。
  // 4つ目（画像URL）は省略可。無ければ画像なしのカードになる。
  if (kind === 'pr') {
    const parts = String(rest).split('|').map(function (s) { return s.trim(); });

    return renderPrCard_({
      name: parts[0] || '',
      url: parts[1] || '',
      note: parts[2] || '',
      image: parts[3] || ''
    });
  }

  // 画像（スクリーンショット）。{{img:ファイル名|代替テキスト|幅|高さ|キャプション}}
  // ファイルは /assets/articles/ に置く。幅と高さは、読み込み中にレイアウトが
  // ずれないよう実寸を書く。キャプションは省略可。
  if (kind === 'img') {
    const parts = String(rest).split('|').map(function (s) { return s.trim(); });
    const file = parts[0] || '';
    const width = parseInt(parts[2], 10) || 0;
    const height = parseInt(parts[3], 10) || 0;

    if (!/^[A-Za-z0-9._-]+$/.test(file)) {
      return '<p class="nodata">画像のファイル名が正しくありません。</p>';
    }

    return [
      '<figure class="shot">',
      '<img src="/assets/articles/' + esc_(file) + '" alt="' + esc_(parts[1] || '') + '"' +
        (width && height ? ' width="' + width + '" height="' + height + '"' : '') +
        ' loading="lazy" decoding="async">',
      parts[4] ? '<figcaption>' + esc_(parts[4]) + '</figcaption>' : '',
      '</figure>'
    ].filter(Boolean).join('\n');
  }

  // {{small:3}} … 試しやすい大きさ（500g〜1.2kg）の粉を、20gあたりの安い順に3件。
  if (kind === 'small') {
    const count = Math.min(5, Math.max(1, parseInt(rest, 10) || 3));
    const list = cheapestTrialPowders_(byForm, count);

    if (list.length === 0) {
      return '<p class="nodata">500g〜1.2kgの粉は、いま価格を取得できていないため表示していません。</p>';
    }

    return [
      '<div class="embed">',
      '<div class="ttl">パウダー（500g〜1.2kg）　タンパク質20gあたりの安い順</div>',
      list.map(function (e) { return renderItemCard_(toCard_(e)); }).join('\n'),
      '</div>'
    ].join('\n');
  }

  const args = String(rest).split(':').map(function (s) { return s.trim(); });

  if (kind === 'item') {
    const entry = byId[args[0]];

    if (!entry) {
      return '<p class="nodata">商品「' + esc_(args[0]) + '」は現在価格を取得できていないため表示していません。</p>';
    }

    return '<div class="embed">' + renderItemCard_(toCard_(entry)) + '</div>';
  }

  const form = args[0];
  const count = Math.min(
    ARTICLE.MAX_LIST_COUNT,
    Math.max(1, parseInt(args[1], 10) || ARTICLE.DEFAULT_LIST_COUNT)
  );
  const list = (byForm[form] || []).slice(0, count);

  if (list.length === 0) {
    return '<p class="nodata">「' + esc_(form) + '」に表示できる商品がありません。</p>';
  }

  const label = form === 'RTD' ? 'ドリンク' : form;

  return [
    '<div class="embed">',
    '<div class="ttl">' + esc_(label) + '　' + (form === 'RTD' ? '1本あたりの安い順' : 'タンパク質20gあたりの安い順') + '</div>',
    list.map(function (e) { return renderItemCard_(toCard_(e)); }).join('\n'),
    '</div>'
  ].join('\n');
}

/** entry を商品カード用の形に直す */
function toCard_(entry) {
  const p = entry.product;

  return {
    productId: p.productId,
    maker: p.maker,
    brand: p.brand,
    series: p.series,
    flavor: p.flavor,
    form: p.form,
    capacity: p.capacity,
    method: p.method,
    imageUrl: p.imageUrl,
    proteinPerServing: p.proteinPerServing,
    unitValue: entry.unitValue,
    per20g: entry.per20g,
    price: entry.price ? entry.price.price : '',
    href: entry.href
  };
}

/**
 * 記事に使う範囲だけのMarkdown変換。
 * 見出し、段落、強調、リンク、箇条書き、表、区切り線に対応する。
 * 既にHTMLになっている行（埋め込みの結果）はそのまま通す。
 */
function markdownToHtml_(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const out = [];

  let paragraph = [];
  let listBuffer = null;
  let tableBuffer = null;

  function flushParagraph() {
    if (paragraph.length) {
      out.push('<p>' + inline_(paragraph.join('<br>')) + '</p>');
      paragraph = [];
    }
  }

  function flushList() {
    if (listBuffer) {
      out.push('<ul>' + listBuffer.map(function (li) {
        return '<li>' + inline_(li) + '</li>';
      }).join('') + '</ul>');
      listBuffer = null;
    }
  }

  function flushTable() {
    if (!tableBuffer) return;

    const rows = tableBuffer.filter(function (r) {
      return !/^\s*\|?[\s:\-|]+\|?\s*$/.test(r);
    });

    const cells = rows.map(function (r) {
      return r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(function (c) {
        return inline_(c.trim());
      });
    });

    if (cells.length) {
      const head = '<tr>' + cells[0].map(function (c) { return '<th>' + c + '</th>'; }).join('') + '</tr>';
      const body = cells.slice(1).map(function (row) {
        return '<tr>' + row.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>';
      }).join('');
      out.push('<table>' + head + body + '</table>');
    }

    tableBuffer = null;
  }

  function flushAll() {
    flushParagraph();
    flushList();
    flushTable();
  }

  lines.forEach(function (raw) {
    const line = raw.replace(/\s+$/, '');

    // 埋め込みなど、すでにHTMLになっている行はそのまま出す
    if (/^\s*<(div|p|table|section|ul|ol)/.test(line)) {
      flushAll();
      out.push(line);
      return;
    }

    if (line.trim() === '') {
      flushAll();
      return;
    }

    if (/^\|/.test(line.trim())) {
      flushParagraph();
      flushList();
      if (!tableBuffer) tableBuffer = [];
      tableBuffer.push(line.trim());
      return;
    }

    flushTable();

    if (/^###\s+/.test(line)) {
      flushAll();
      out.push('<h3>' + inline_(line.replace(/^###\s+/, '')) + '</h3>');
      return;
    }

    if (/^##\s+/.test(line)) {
      flushAll();
      out.push('<h2>' + inline_(line.replace(/^##\s+/, '')) + '</h2>');
      return;
    }

    if (/^#\s+/.test(line)) {
      // 記事タイトルは見出しとして別に出しているので、本文中の H1 は H2 に落とす
      flushAll();
      out.push('<h2>' + inline_(line.replace(/^#\s+/, '')) + '</h2>');
      return;
    }

    if (/^---+$/.test(line.trim())) {
      flushAll();
      out.push('<hr>');
      return;
    }

    if (/^[-*]\s+/.test(line)) {
      flushParagraph();
      if (!listBuffer) listBuffer = [];
      listBuffer.push(line.replace(/^[-*]\s+/, ''));
      return;
    }

    if (/^※/.test(line.trim())) {
      flushAll();
      out.push('<p class="cap">' + inline_(line.trim()) + '</p>');
      return;
    }

    flushList();
    paragraph.push(line.trim());
  });

  flushAll();

  return out.join('\n');
}

/** 行内の記法（強調・リンク）を処理する */
function inline_(text) {
  return escapeExceptTags_(String(text))
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
}

/**
 * HTMLエスケープ。ただし <br> だけは通す。
 * 本文に書かれた < > をそのまま出すと表示が壊れるため。
 */
function escapeExceptTags_(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;br&gt;/g, '<br>')
    .replace(/"/g, '&quot;');
}

/**
 * 投稿用の一時関数。「wpi-ya-mizu-no-ryou」記事を「記事」シートに追加する。
 * 実行後はこの関数を消してよい。
 */
function addArticle_wpiYaMizuNoRyou() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const body = [
    '筋トレを始めた当初、WPCのプロテインを飲むとお腹を下すことがよくあった。',
    '',
    '## WPIを勧められた',
    '',
    '知り合いのパーソナルトレーナーに相談したところ、「乳糖不耐症かもしれない」と言われ、乳糖の少ないWPIを勧められた。',
    '',
    '言われた通りWPIに変えて飲んでみた。**ただ、当時はあまり変わらなかった。**',
    '',
    '## 原因は、飲む水の量だったかもしれない',
    '',
    '粉の種類を変えても改善しなかったので、他に原因があるはずだと考えるようになった。',
    '',
    '振り返ると、当時は1回につき300mlくらいの水で飲んでいた。プロテインの量は変えていないが、試しに150〜200mlに減らしてみたところ、お腹を下すことが減った。',
    '',
    '## WPCに戻しても、下さなくなった',
    '',
    '決め手になったのは、その後の話だ。**水の量を150〜200mlに保ったまま、WPCに戻してみた。**',
    '',
    '今もエクスプロージョンのWPCを、150〜200mlで飲んでいる。**それ以来、下すことはなくなった。**',
    '',
    '副産物もあった。**水が少ないぶん味が濃くなって、単純に美味い。** お腹の調子だけでなく、味の面でもこちらのほうが良かった。',
    '',
    '乳糖の少ないWPIに変えても症状が変わらず、粉の種類を戻しても水の量さえ変えなければ症状が出ていない。少なくとも自分の場合は、乳糖よりも一度に飲む水分量のほうが関係していたようだ。',
    '',
    '## これは個人の記録であって、医学的な助言ではない',
    '',
    '乳糖不耐症の検査を受けたわけではないし、他に体調や条件が変わっていた可能性もある。**自分の場合はこうだった、という記録以上のものではない。** お腹の不調が続く場合は、自己判断で済ませず医師に相談したほうがいい。',
    '',
    '## 人に勧めるなら、今はエクスプロージョン',
    '',
    '余談だが、色々な商品を飲んできて、今人に勧めるなら価格と味のバランスでエクスプロージョンを選ぶ。レイズやDNSのカフェオレ味も評判がよく、実際に美味しいと思うが、値段は高め。このあたりは別の記事にも書いた通りだ。',
    '',
    '## まとめ',
    '',
    '- WPCでお腹を下していたが、WPIに変えても当時は改善しなかった',
    '- 原因は乳糖ではなく、1回に飲む水の量（300ml→150〜200ml）だったらしい',
    '- 水の量を保ったままWPCに戻しても、下さなくなった。味も濃くなって美味い',
    '- これは個人の記録で、医学的な助言ではない'
  ].join('\n');

  sheet.appendRow([
    'wpi-ya-mizu-no-ryou',
    'お腹を下していた原因は、プロテインの種類ではなく水の量だった',
    '筋トレを始めた頃、WPCでよくお腹を下していた。トレーナーにWPIを勧められて試したが変わらず、実際の原因は飲む水の量だった、という記録。',
    new Date(2026, 8, 16),
    new Date(2026, 8, 16),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: wpi-ya-mizu-no-ryou。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}

/**
 * 投稿用の一時関数。「sale-wo-matanai」記事を「記事」シートに追加する。
 * 手で貼り付けるとGoogleスプレッドシート側で改行が崩れることがあるため、
 * コードから直接1行追加する。実行後はこの関数を消してよい。
 */
function addArticle_saleWoMatanai() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const body = [
    'プロテインの価格比較サイトをやっていると、セール情報にも詳しいと思われることがある。',
    '',
    '正直に言うと、**セールを待って買った記憶がほとんどない。**',
    '',
    '## 消費されたタイミングで買っている',
    '',
    '理由は単純で、セールの周期より先に、手元のプロテインが切れるからだ。',
    '',
    'パウダーは1袋を数ヶ月かけて飲む。切れそうになったら注文する。そのタイミングがたまたまセールと重なることはあるが、セールに合わせて早めに買ったり、逆に我慢して待ったりしたことはない。',
    '',
    '**待っている間に本当に切れたら困る。** 安く買えることより、切らさないことのほうが自分には優先度が高い。',
    '',
    '## ポイントで安くなったことはある',
    '',
    'セールとは別に、結果的に安く買えたことはある。理由はポイントだ。',
    '',
    '生活費のほとんどを楽天カードで払っていて、月にだいたい10万円ほどの決済がある。プロテインのために貯めているわけではなく、他の支払いのついでに溜まっているだけなのだが、そのポイントを使うと、1回の購入で1,000円くらい安くなることがある。',
    '',
    'これは楽天スーパーSALEやお買い物マラソンとは関係ない。**セールを狙った結果ではなく、カードを1枚にまとめているだけの副産物だ。**',
    '',
    '## 損した記憶も、得した記憶も特にない',
    '',
    'セールを逃して後悔したことも、たまたま当たってラッキーだったこともない。',
    '',
    '楽天スーパーSALEの存在は知っている。ただ、それに合わせて買い物のタイミングを変えたことは一度もない。',
    '',
    '## まとめ',
    '',
    '- セールの周期より先に、手元のプロテインが切れる。だから待たない',
    '- ポイントで安くなることはあるが、狙って貯めているわけではない',
    '- セールを逃して後悔した記憶も、得した記憶も特にない',
    '',
    'セール情報を求めてこのページに来た人には申し訳ないが、これが自分の実際の買い方だ。'
  ].join('\n');

  sheet.appendRow([
    'sale-wo-matanai',
    'セール情報サイトのようですが、セールを待って買ったことはありません',
    '楽天スーパーSALEは知っていますが、狙って買った記憶がありません。プロテインを買うタイミングと、ポイントで安くなった経験についての記録。',
    new Date(2026, 8, 7),
    new Date(2026, 8, 7),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: sale-wo-matanai。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 一時関数。tsuzukanakatta記事の「1年ほど」を正確な「1年9か月ほど」に修正する。
 * 新しい保管記事で同じ転職の話を扱うにあたり、ユーザーに確認したところ
 * 正確な期間は1年9か月だったため、既存記事側も合わせる。
 * 実行後はこの関数を消してよい。
 */
function fixTsuzukanakattaDuration() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  const idCol = header.indexOf('記事ID');
  const bodyCol = header.indexOf('本文');

  let targetRow = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'tsuzukanakatta') {
      targetRow = i + 1;
      break;
    }
  }

  if (targetRow === -1) {
    throw new Error('記事が見つかりません: tsuzukanakatta');
  }

  let body = sheet.getRange(targetRow, bodyCol + 1).getValue();

  const replacements = [
    ['## 1年やめていた時期がある', '## 1年9か月ほどやめていた時期がある'],
    ['そのまま**1年ほどジムを休会した。**', 'そのまま**1年9か月ほどジムを休会した。**'],
    ['- 1年やめていた時期がある。理由は転職で、商品とは関係なかった', '- 1年9か月ほどやめていた時期がある。理由は転職で、商品とは関係なかった']
  ];

  const missing = [];
  replacements.forEach(function (pair) {
    if (body.indexOf(pair[0]) === -1) {
      missing.push(pair[0]);
    } else {
      body = body.split(pair[0]).join(pair[1]);
    }
  });

  if (missing.length > 0) {
    throw new Error('本文中に見つからない文字列があります:\n' + missing.join('\n'));
  }

  sheet.getRange(targetRow, bodyCol + 1).setValue(body);

  Logger.log('修正しました: tsuzukanakatta（1年ほど → 1年9か月ほど、3箇所）');
  return '修正しました。次に buildAllPages() を実行してください。';
}

/**
 * 投稿用の一時関数。「hokan-basho」記事を「記事」シートに追加する。
 * 実行後はこの関数を消してよい。
 */
function addArticle_hokanBasho() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const body = [
    'プロテインを飲む生活を続けるうえで、地味に効いてくるのが保管場所だった。',
    '',
    '一時期、完全に手放したことがある。',
    '',
    '## 保管場所がなくて、処分した',
    '',
    '[転職でジムを1年9か月ほど休会していた時期がある](/tsuzukanakatta/)。',
    '',
    '離れている間、プロテインの使用頻度はほぼ0になった。置き場所を確保できないまま粉だけが残っている状態が続き、結局処分してしまった。',
    '',
    'もったいなかったとは思うが、当時は再開する見込みも立っていなかったので、**場所だけ取っている状態を続けるよりはと判断した。**',
    '',
    '## 今はニトリの洗えるレバーキャニスターを使っている',
    '',
    '筋トレを再開してからは、[洗えるレバーキャニスター（L・4,500mL）](https://www.nitori-net.jp/ec/product/8931117/)というニトリの容器に落ち着いている。透明の樹脂ケースで、いちばん大きいサイズを選んだ。',
    '',
    '良かった点は3つある。',
    '',
    '**透明なので残量が一目でわかる。** 袋のままだと減り具合が掴みにくいが、これなら補充のタイミングを逃さない。',
    '',
    '**しっかり密閉される。** レバー式の蓋で、湿気や匂い移りが気にならない。',
    '',
    '**洗いやすい。** 口が大きく開くので、袋からの移し替えも内部を洗うのも手間がかからない。',
    '',
    '## 3kgの袋はそのまま入りきらない',
    '',
    '注意点もある。**このキャニスターに3kgの袋はそのままでは入らない。**',
    '',
    '{{item:exp-whey-milkchoco-3000}}',
    '',
    'まとめ買いをする場合は、容器のサイズに合わせて購入量を調整するか、複数の容器に分けるなどの工夫が必要になる。',
    '',
    '## 見た目や置き場所を気にする人には向いている',
    '',
    'パッケージのまま棚に置くのが気にならない人は、袋のままでも困らないと思う。',
    '',
    'ただ、キッチンに置くものの見た目を揃えたい人や、保管場所をきちんと決めておきたい人には、このキャニスターはおすすめできる。',
    '',
    '## まとめ',
    '',
    '- 転職でジムを1年9か月ほど休会していた間、保管場所がなくプロテインを処分したことがある',
    '- 再開後はニトリの洗えるレバーキャニスター（L・4,500mL）を使っている',
    '- 透明で残量がわかりやすく、密閉性・洗いやすさも良い',
    '- 3kgの袋はそのままでは入らないので、購入量や容器の使い方を調整する必要がある'
  ].join('\n');

  sheet.appendRow([
    'hokan-basho',
    'プロテインを一度手放したのは、保管場所を決めていなかったせいだった',
    '転職でジムを1年9か月ほど離れていた間、保管場所がなくプロテインを処分した。今はニトリの洗えるキャニスターで解決している記録。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: hokan-basho。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * doko-de-kau 記事に、スーパースポーツゼビオでDNSを買った実体験を
 * 具体的に書き足す。もともと「スポーツ用品の量販店」とだけ書いていた
 * 部分を実名にし、アクセストレード経由のPRリンクを追加する。
 * HMBプレミアムマッスルボディアは未使用のため、こちらは組み込まない
 * （実際に使っていない商品には貼らない、という記事の方針に従う）。
 */
function addZebioMentionToDokoDeKau() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  function col(name) {
    const index = header.indexOf(name);
    if (index === -1) throw new Error('列が見つかりません: ' + name);
    return index;
  }

  let targetRow = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][col('記事ID')]).trim() === 'doko-de-kau') {
      targetRow = i + 1;
      break;
    }
  }

  if (targetRow === -1) {
    throw new Error('doko-de-kau が見つかりませんでした。');
  }

  const bodyCol = col('本文');
  let body = String(sheet.getRange(targetRow, bodyCol + 1).getValue());

  const oldSentence = 'そういうときは、スポーツ用品の量販店やドンキホーテ、ドラッグストアで買ったことがある。';
  const newSentence = 'そういうときは、スポーツ用品の量販店やドンキホーテ、ドラッグストアで買ったことがある。DNSのホエイプロテインを、スーパースポーツゼビオの店舗で買ったのがそれだ。';

  if (body.indexOf(oldSentence) === -1) {
    throw new Error('置き換え対象の文が見つかりませんでした。本文が変わっている可能性があります。');
  }

  body = body.replace(oldSentence, newSentence);

  const anchor = 'その日のうちに手に入るかわりに、選べる幅は狭くなる。切らさないように買っておくのが一番だが、間に合わなかったときの選択肢としては覚えておいていい。';
  if (body.indexOf(anchor) === -1) {
    throw new Error('PR埋め込みの挿入位置が見つかりませんでした。');
  }

  const prEmbed = '{{pr:スーパースポーツゼビオ|https://h.accesstrade.net/sp/cc?rk=0100o9gh00zkd|プロテインだけでなく、スポーツ用品全般を扱う量販店。実際にDNSを買ったのもここ。店舗で受け取れるので、通販が間に合わないときの選択肢になる。}}';

  body = body.replace(anchor, anchor + '\n\n' + prEmbed);

  sheet.getRange(targetRow, bodyCol + 1).setValue(body);

  const message = 'doko-de-kau を更新しました。\n・スーパースポーツゼビオでDNSを買った話を具体化\n・PRリンクを追加\n\n次の手順: buildAllPages() を実行してサイトに反映。';
  Logger.log(message);
  return message;
}


/**
 * 新しい記事「プロテインが溶け残るのは、季節のせいではなく水道水の温度
 * だった」を追加する。ペットのため年中エアコン稼働で室温差がほぼ無い
 * こと、そのかわり水道水の温度が季節で変わり、冬だけ溶け残りやすい
 * こと、対策として冷水とぬるま湯・お湯を2段階で入れていること、
 * という実体験に基づく。
 */
function addArticle_tokenokori() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const body = [
    'うちはペットを飼っている関係で、エアコンが年中稼働している。だから「夏は暑くて」「冬は寒くて」というような、部屋の気温がプロテインに影響することはほとんどない。',
    '',
    'ただ、季節で変わるものが一つだけある。**水道水の温度だ。**',
    '',
    '夏はぬるい水が出るし、冬は冷たい水が出る。プロテインを溶かすとき、実はここが一番効いている。',
    '',
    '## 冬だけ、シェイカーの振りが甘いと玉が残る',
    '',
    '夏や春、秋は、適当にシェイカーを振ってもだいたい溶ける。ところが冬場だけ、振り方が甘いと粉が固まって残ることがある。',
    '',
    '原因ははっきりしていて、**水が冷たいほどプロテインは溶けにくい。** 気温の話ではなく、コップに注ぐ水そのものの温度の話だった。',
    '',
    '## 冬は、水を2段階に分けて入れている',
    '',
    '対策として、冬場は水の入れ方を変えている。',
    '',
    '先に冷たい水道水を100mlくらい入れて、残りの50〜100mlをぬるま湯かお湯で足す。全部お湯にしないのは、たぶん熱すぎるとタンパク質の風味や粉の溶け方に影響しそうな気がして、なんとなく避けている（試して比較したわけではない）。',
    '',
    'この2段階にしてから、冬でも玉が残ることはほとんどなくなった。',
    '',
    '## まとめ',
    '',
    '- 部屋の気温よりも、水道水そのものの温度がプロテインの溶けやすさに影響している',
    '- 冬は水が冷たいので、振りが甘いと溶け残りやすい',
    '- 冷たい水100ml＋ぬるま湯・お湯50〜100mlの2段階にすると、冬でも溶けやすい'
  ].join('\n');

  sheet.appendRow([
    'tokenokori',
    'プロテインが溶け残るのは、季節のせいではなく水道水の温度だった',
    '部屋はペットのため年中エアコンで気温差がほぼ無い。それでも冬だけプロテインが溶け残るのは、水道水の温度が原因だった。冷水とぬるま湯を2段階に分けて入れる工夫の記録。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: tokenokori。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 新しい記事「飲み終えたシェイカーは、空だと思って油断していた」を
 * 追加する。飲み終えたつもりのシェイカーに底にわずかにプロテインが
 * 残っていて、蓋の閉め方が甘く漏れてベタついた・匂いが残った実体験と、
 * それ以来蓋をギチギチに閉める習慣がついた話。
 */
function addArticle_yudan() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const body = [
    '飲み終えたシェイカーは、普段通り蓋を閉めたと思っていた。飲み終えたと思っていたが、実際は底にわずかにプロテインが残っていた。',
    '',
    '## 蓋が甘くて、少し漏れた',
    '',
    'その状態でシェイカーをそのまま持ち運んでいたら、蓋の閉め方が甘かったらしく、残っていた分がわずかに漏れた。内側がベタついているのに気づいたのは、持ち運んだ後だった。',
    '',
    '量としてはごくわずかだったが、触るとはっきり分かるくらいにはベタついていた。',
    '',
    '## 拭いても、匂いが残った',
    '',
    'すぐに拭いたが、匂いまでは取り切れなかった。プロテインの匂いは、液体をふき取ったくらいでは消えないらしい。',
    '',
    '結局、その日はベタつきと匂いが気になったまま過ごすことになった。',
    '',
    '## それ以来、蓋はギチギチに閉めている',
    '',
    'この件があってから、**空に近いシェイカーでも、蓋はギチギチに閉めるようになった。笑** 「もう空だから」という油断が原因だったので、残量に関係なく同じように閉める、というだけの話だが、効果はあった。あれ以来、同じことは起きていない。',
    '',
    '## まとめ',
    '',
    '- 飲み終えたシェイカーでも、底にわずかにプロテインが残っていることがある',
    '- 蓋の閉め方が甘いと、わずかな残量でも漏れて内側がベタつく',
    '- 拭いても匂いは残りやすい',
    '- 残量に関係なく、蓋はしっかり閉める習慣にしてから同じことは起きていない'
  ].join('\n');

  sheet.appendRow([
    'yudan',
    '飲み終えたシェイカーは、空だと思って油断していた',
    '飲み終えたつもりのシェイカーに、実は底にわずかにプロテインが残っていた。蓋の閉め方が甘く漏れてベタついた・匂いが残った話と、それ以来蓋をギチギチに閉めるようになった記録。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: yudan。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 新しい記事「プロテインの飲むタイミングは、いろいろ調べた末に気にしなく
 * なった」を追加する。筋トレ1〜2年目に回数・タイミング・量を調べたこと、
 * 今は朝か昼・筋トレ後・オフの日は寝る前の1日2〜3回であること、
 * 筋トレを何十年も続けたいので細かく気にしていないこと、という実体験に基づく。
 */
function addArticle_timing() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const body = [
    'プロテインを飲むタイミングは、今は決めすぎないようにしている。',
    '',
    '## 今の飲み方',
    '',
    '基本は、朝か昼に1回、筋トレ後に1回。オフの日は、これに寝る前を加える。1日2〜3回になる。',
    '',
    '筋トレをしている人は、1日に体重1kgあたり1.5〜2gのタンパク質が目安とされているらしい。ただ、今はそこまで気にしていない。',
    '',
    '## 筋トレ1〜2年目は、かなり調べていた',
    '',
    '筋トレを始めて1〜2年目のころは、飲む回数、タイミング、量を、いろいろ調べていた。',
    '',
    '口にするものは、今でもできるだけ成分表を見るようにしている。ただ、**大きなストレスがかからない範囲にとどめている。**',
    '',
    '## 「今すぐ」ではなく「いつか」でやっている',
    '',
    '気にしなくなったのは、筋トレの考え方が根っこにあるからだ。',
    '',
    'ジムでの筋トレは、この先も何十年と続けていきたい。だから、「今すぐバキバキの身体になる」ことではなく、**時間をかけて、いつか理想の良い身体になること**を目指している。そう考えると、プロテインの飲み方で細かく悩むより、続けられることのほうが大事だと思った。',
    '',
    '## 結果、大きな変化はない',
    '',
    '細かく気にしなくなって、何か大きく変わったかというと、変わっていない。',
    '',
    '上がる重量は落ちていないし、維持できている。少なくとも自分の場合は、タイミングを細かく詰めなくても困っていない。',
    '',
    '## まとめ',
    '',
    '- 今は、朝か昼、筋トレ後、オフの日は寝る前の1日2〜3回',
    '- 筋トレ向けの目安（1日に体重1kgあたり1.5〜2g）は聞くが、今はそこまで気にしていない',
    '- 1〜2年目は調べていたが、「いつか理想の身体に」という考えで、今はストレスなく続けている',
    '- 気にしなくなっても、上がる重量は落ちず、維持できている'
  ].join('\n');

  sheet.appendRow([
    'timing',
    'プロテインの飲むタイミングは、いろいろ調べた末に気にしなくなった',
    '筋トレ1〜2年目はプロテインの回数・タイミング・量を調べた。今は朝か昼、筋トレ後、オフの日は寝る前の2〜3回に落ち着き、ストレスなく続けている記録。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: timing。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 新しい記事「2023年のマイプロテインの購入履歴を見返したら、安かったのは
 * 『割引』のおかげだった」を追加する。2023年9月1日（51%オフ・合計12,338円）と
 * 12月22日（60%オフ・合計10,948円）の購入履歴のスクリーンショットを使う。
 * 画像は事前に注文番号を伏せ、/assets/articles/ に置いてあること。
 * 割引前の価格は、割引額と支払額からの逆算（推定）として書いている。
 */
function addArticle_nedan2023() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const body = [
    'プロテインが高くなったというニュースを最近よく見る。自分でも確かめたくなって、2023年のマイプロテインの購入履歴を見返してみた。',
    '',
    '## 2023年に買ったもの',
    '',
    '**2023年9月1日**',
    '',
    '- Impact ホエイ 2.5kg（チョコミント）6,169円',
    '- Impact ホエイ 2.5kg（ナチュラルストロベリー）6,169円',
    '- お試し用のプロテインクッキー（0円）',
    '- 合計12,338円（送料無料）',
    '',
    '5kgとクッキーで12,338円だった。いまのエクスプロージョン3kg（13,280円、10月15日時点）より安い。',
    '',
    '{{img:order-2023-09-items.webp|2023年9月の注文内容。Impact ホエイ2.5kgが2袋とお試し用クッキー|640|1174|2023年9月1日の注文内容}}',
    '',
    '**2023年12月22日**',
    '',
    '- Impact ホエイ 2.5kg（チョコミント）5,838円',
    '- Impact ホエイ 1kg（ヨーグルト）2,555円',
    '- Impact ホエイ 1kg（ナチュラルストロベリー）2,555円',
    '- 合計10,948円（送料無料）',
    '',
    '{{img:order-2023-12-items.webp|2023年12月の注文内容。Impact ホエイ2.5kgが1袋と1kgが2袋|640|1098|2023年12月22日の注文内容}}',
    '',
    '## 安かったのは、割引が大きかったから',
    '',
    'どちらの注文にも、大きな割引がかかっていた。',
    '',
    '- 9月1日は「ほぼ全商品51%オフ」で、割引額は12,842円',
    '- 12月22日は「60%オフ」で、割引額は16,422円',
    '',
    '{{img:order-2023-09-summary.webp|2023年9月1日の注文詳細。51%オフで割引額12,842円、合計12,338円|640|905|2023年9月1日の注文詳細（注文番号は伏せています）}}',
    '',
    '{{img:order-2023-12-summary.webp|2023年12月22日の注文詳細。60%オフで割引額16,422円、合計10,948円|640|926|2023年12月22日の注文詳細（注文番号は伏せています）}}',
    '',
    '割引前の価格に戻すと、2.5kg1袋はおよそ12,600円〜14,600円、1kgあたり約5,000〜5,800円になる（割引額と支払額から逆算した推定）。実際に払ったのは、1kgあたり約2,300〜2,600円だった。',
    '',
    '**安かったのは、値段が低かったからではなく、割引が大きかったからだ。** 当時は、このクーポンが使えるのがマイプロテインの良いところだった。今は買っていないので、同じ割引が今も使えるのかは分からない。',
    '',
    '## 今のエクスプロージョン3kgと比べると',
    '',
    '10月15日の時点で、このサイトの価格ログでは、エクスプロージョンのホエイ3kg（ミルクチョコレート）が13,280円になっている。1kgあたり約4,400円で、割引はない通常の販売価格だ。',
    '',
    '2023年の割引前の価格（1kgあたり約5,000〜5,800円）と比べると、特別に高くなったわけではない。ただ、実際に払った金額（1kgあたり約2,300〜2,600円）と比べると、約1.7〜1.9倍になる。',
    '',
    'なお、買う場所（公式サイトと楽天）も商品も違うので、あくまで自分の購入履歴と今の価格を並べた目安だ。',
    '',
    '## 値上げは、公式にも発表されていた',
    '',
    '明治（ザバス）は2026年4月16日に、6月1日出荷分から、粉末プロテイン17品とプロテインバー4品の価格を引き上げると発表した。出荷価格で約6〜28%の引き上げで、理由はたんぱく原料の価格が急激に上がっていることだ。',
    '',
    '## このサイトの価格ログでは',
    '',
    'このサイトの価格ログは、8月27日から始まっている。ザバスの6月の値上げより後なので、値上げそのものは記録に写っていない。',
    '',
    '価格ログには、その日の最安の出品だけを記録している。ショップが入れ替わった商品は、値上げなのか店の違いなのか区別できないので、集計から外した。',
    '',
    '56商品のうち、ショップが変わらずに記録を追えたパウダーは9商品。記録を始めてから10月15日までで、20gあたりの価格の中央値は214.7円から220.9円で、+2.9%だった。値上がりが2商品、値下がりが1商品、変化なしが6商品。動いたのは、マイプロテインのImpact ミルクティー1kgが7,370円から8,380円（+13.7%、9月17日から10月8日の記録）、同じくバナナ1kgが9,400円から9,500円（+1.1%）。',
    '',
    '## まとめ',
    '',
    '- 2023年に買ったマイプロテインは、51〜60%オフが効いて、1kgあたり約2,300〜2,600円だった',
    '- 割引前に戻すと、1kgあたり約5,000〜5,800円（逆算した推定）。今のエクスプロージョン3kgの約4,400円と、大きくは変わらない',
    '- 実際に払う金額が上がったと感じるのは、割引が効かなくなったぶんが大きいのかもしれない（今も同じ割引があるかは未確認）',
    '- 明治は2026年6月1日出荷分から約6〜28%の値上げを発表している',
    '- ショップが変わらずに追えたパウダー9商品では、記録を始めてから10月15日までの20gあたりの中央値は+2.9%で、大きくは動いていなかった'
  ].join('\n');

  sheet.appendRow([
    'nedan-2023',
    '2023年のマイプロテインの購入履歴を見返したら、安かったのは「割引」のおかげだった',
    '2023年にマイプロテインで買った履歴を見返すと、5kg＋クッキーが12,338円。51%オフと60%オフのセールが効いていた。値上げの話題とあわせて整理した。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: nedan-2023。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 記事 nedan-2023 の本文が、いまどうなっているかを確認する。読むだけ。
 * 古い文言（10商品・GronG・13,790円など）が残っているかを調べ、
 * 「価格ログでは」の節を表示する。
 */
function checkNedan2023Body() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const bodyCol = header.indexOf('本文');
  const statusCol = header.indexOf('ステータス');

  const rows = [];
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'nedan-2023') rows.push(i + 1);
  }

  const out = ['nedan-2023 の行: ' + (rows.length ? rows.join(', ') + ' 行目' : 'なし')];

  rows.forEach(function (r) {
    const body = String(values[r - 1][bodyCol]);
    out.push('--- ' + r + '行目（ステータス: ' + values[r - 1][statusCol] + '） ---');
    ['10商品', 'GronG', '13,790円', '約4,600円', '約6週間', '9商品', '最安の出品だけ', '13,280円'].forEach(function (k) {
      out.push(k + ': ' + (body.indexOf(k) !== -1 ? 'あり' : 'なし'));
    });
    const i = body.indexOf('## このサイトの価格ログでは');
    out.push('「このサイトの価格ログでは」の節:\n' + (i === -1 ? '(見つからない)' : body.slice(i, i + 700)));
  });

  out.forEach(function (line) { Logger.log(line); });
  return out.join('\n');
}


/**
 * 公開済みの記事 nedan-2023 の、価格ログの集計部分とエクスプロージョンの価格を直す。
 * 価格ログの見出し行のずれを直したあとで集計し直したところ、
 * 「同じショップの同じ商品」として数えていた商品が10商品から9商品に変わり、
 * 数字も変わったため。あわせて、エクスプロージョン3kgの価格（13,790円→13,280円）が
 * 動いたので、日付つきの書き方に直す。該当する箇所だけを置き換える。
 * すでに直してあれば「すでに反映済み」、文言が見つからなければ「変更なし」とログに出す。
 * 何度実行しても重複しない。
 */
function fixNedan2023Numbers() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const bodyCol = header.indexOf('本文');
  const updatedCol = header.indexOf('更新日');

  let rowIndex = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'nedan-2023') { rowIndex = i; break; }
  }

  if (rowIndex === -1) {
    const message = '記事 nedan-2023 が見つかりません。何も変更していません。';
    Logger.log(message);
    return message;
  }

  let body = String(values[rowIndex][bodyCol]);

  const replacements = [
    {
      label: '価格ログの集計の段落',
      from: '8月27日から10月12日までに、同じショップの同じ商品を追えたパウダー10商品で見ると、20gあたりの価格の中央値は229.3円から223.9円で、−2.3%だった。値上がりが3商品、値下がりが1商品、変化なしが6商品。GronGのホエイ ベーシック1kgは、9月21日から10月12日までの3週間で約10%上がっていた。',
      to: '価格ログには、その日の最安の出品だけを記録している。ショップが入れ替わった商品は、値上げなのか店の違いなのか区別できないので、集計から外した。\n\n' +
        '56商品のうち、ショップが変わらずに記録を追えたパウダーは9商品。記録を始めてから10月15日までで、20gあたりの価格の中央値は214.7円から220.9円で、+2.9%だった。値上がりが2商品、値下がりが1商品、変化なしが6商品。動いたのは、マイプロテインのImpact ミルクティー1kgが7,370円から8,380円（+13.7%、9月17日から10月8日の記録）、同じくバナナ1kgが9,400円から9,500円（+1.1%）。'
    },
    {
      label: 'まとめの1行',
      from: '- 価格ログで見た、8月末からの約6週間は、大きくは動いていなかった',
      to: '- ショップが変わらずに追えたパウダー9商品では、記録を始めてから10月15日までの20gあたりの中央値は+2.9%で、大きくは動いていなかった'
    },
    {
      label: '1つ目の注文の比較（エクスプロージョンの価格）',
      from: 'いまのエクスプロージョン3kg（13,790円）より安い。',
      to: 'いまのエクスプロージョン3kg（13,280円、10月15日時点）より安い。'
    },
    {
      label: 'エクスプロージョン3kgの今の価格',
      from: '今、このサイトの価格ログでは、エクスプロージョンのホエイ3kg（ミルクチョコレート）が13,790円になっている。1kgあたり約4,600円で、割引はない通常の販売価格だ。',
      to: '10月15日の時点で、このサイトの価格ログでは、エクスプロージョンのホエイ3kg（ミルクチョコレート）が13,280円になっている。1kgあたり約4,400円で、割引はない通常の販売価格だ。'
    },
    {
      label: '実際に払った金額との倍率',
      from: 'と比べると、約2倍近い。',
      to: 'と比べると、約1.7〜1.9倍になる。'
    },
    {
      label: 'まとめの1kgあたりの価格',
      from: '今のエクスプロージョン3kgの約4,600円と、大きくは変わらない',
      to: '今のエクスプロージョン3kgの約4,400円と、大きくは変わらない'
    }
  ];

  const lines = [];
  replacements.forEach(function (r) {
    if (body.indexOf(r.from) !== -1) {
      // 関数で置き換える（置き換え文字列中の「$」を特別扱いさせないため）。
      body = body.replace(r.from, function () { return r.to; });
      lines.push('置き換えました: ' + r.label);
    } else if (body.indexOf(r.to) !== -1) {
      lines.push('すでに反映済み: ' + r.label);
    } else {
      lines.push('見つからないため変更なし: ' + r.label);
    }
  });

  sheet.getRange(rowIndex + 1, bodyCol + 1).setValue(body);
  if (updatedCol !== -1) sheet.getRange(rowIndex + 1, updatedCol + 1).setValue(new Date());

  const message = lines.join('\n') + '\n次に buildAllPages() を実行してください。';
  Logger.log(message);
  return message;
}


/**
 * 記事シートで、同じ記事IDの行が2行以上あるものを探す。読むだけ。
 * 「addArticle_…」を2回実行すると、同じ記事が重複して並ぶ（読みもの一覧に
 * 同じ記事が2つ出る）。どの行を残し、どの行を消すかを一覧にする。
 *
 * 残す行: 更新日が最も新しい行。同じ日付なら、上にある（先に追加された）行。
 * 実際に消すときは applyRemoveDuplicateArticles() を使う。
 */
function listDuplicateArticles() {
  return removeDuplicateArticles_(false);
}

/** 上の listDuplicateArticles() で確認した、残さない行を記事シートから削除する。 */
function applyRemoveDuplicateArticles() {
  return removeDuplicateArticles_(true);
}

function removeDuplicateArticles_(apply) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const titleCol = header.indexOf('タイトル');
  const updatedCol = header.indexOf('更新日');
  const bodyCol = header.indexOf('本文');
  const statusCol = header.indexOf('ステータス');

  const groups = {};
  for (let i = 1; i < values.length; i++) {
    const id = String(values[i][idCol] || '').trim();
    if (!id) continue;
    if (!groups[id]) groups[id] = [];
    groups[id].push(i + 1);
  }

  function time(r) {
    const v = updatedCol === -1 ? null : values[r - 1][updatedCol];
    return v instanceof Date ? v.getTime() : 0;
  }

  const lines = [];
  const toDelete = [];

  Object.keys(groups).forEach(function (id) {
    const rows = groups[id];
    if (rows.length < 2) return;

    // 更新日が新しい行を残す。同じなら上の行。
    let keep = rows[0];
    rows.forEach(function (r) { if (time(r) > time(keep)) keep = r; });

    lines.push('記事ID ' + id + '（' + String(values[keep - 1][titleCol]).slice(0, 30) + '）: ' + rows.length + ' 行');
    rows.forEach(function (r) {
      const upd = values[r - 1][updatedCol] instanceof Date
        ? Utilities.formatDate(values[r - 1][updatedCol], 'Asia/Tokyo', 'yyyy-MM-dd HH:mm') : String(values[r - 1][updatedCol]);
      lines.push('  ' + r + '行目: 更新日 ' + upd + ' / ステータス ' + values[r - 1][statusCol] +
        ' / 本文 ' + String(values[r - 1][bodyCol]).length + '文字 → ' + (r === keep ? '残す' : '削除'));
      if (r !== keep) toDelete.push(r);
    });
  });

  if (toDelete.length === 0) {
    const message = '重複している記事はありません。';
    Logger.log(message);
    return message;
  }

  if (!apply) {
    const message = '重複している記事（まだ削除していません）:\n' + lines.join('\n') +
      '\n問題なければ applyRemoveDuplicateArticles() を実行してください。';
    Logger.log(message);
    return message;
  }

  // 行番号がずれないよう、下の行から消す。
  toDelete.slice().sort(function (a, b) { return b - a; }).forEach(function (r) { sheet.deleteRow(r); });

  const message = '削除しました: ' + toDelete.length + ' 行\n' + lines.join('\n') + '\n次に buildAllPages() を実行してください。';
  Logger.log(message);
  return message;
}


/**
 * 新しい記事「オイコスは全フレーバー飲んだ。個人的においしい順と、PROを選ぶ日」を
 * 追加する。全フレーバーを飲んだこと、個人的な好みの順（バナナ・ストロベリー、
 * 次にカカオ、カフェラテ）、PRO（タンパク質25g）はとろっとしていて好みでないが
 * その日のタンパク質が足りないときに選ぶこと、という実体験に基づく。
 * 価格は、このサイトの価格ログの2026年10月20日時点の値。
 *
 * 同じ記事IDの行がすでにあるときは、何も追加しない（2回実行しても重複しない）。
 */
function addArticle_oikos() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const values = sheet.getDataRange().getValues();
  const idCol = values[0].map(function (v) { return String(v).trim(); }).indexOf('記事ID');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'oikos') {
      const message = '記事ID「oikos」はすでに ' + (i + 1) + ' 行目にあります。何も追加していません。';
      Logger.log(message);
      return message;
    }
  }

  const body = [
    'オイコスは、全フレーバーを飲んだ。どれもおいしいが、好みはある。',
    '',
    '## 個人的においしい順',
    '',
    'あくまで個人の好みだが、おおよそ次の順番になる。',
    '',
    '- いちばんおいしい: バナナ、ストロベリー',
    '- 次: カカオ',
    '- その次: カフェラテ',
    '',
    '## PROは、とろっとしていて好みではない',
    '',
    'タンパク質25gのPROは、バニラもチョコレートも、あまり好みではない。質感がとろっとしている。',
    '',
    '通常のオイコスはタンパク質18gで、PROは25gになる。',
    '',
    '## それでも、PROを選ぶ日がある',
    '',
    'PROを飲むかどうかは、その日のタンパク質の摂取量で決めている。昼ごはんでタンパク質が少なかったときや、晩ご飯の内容が決まっているときに、PROを選ぶことがある。',
    '',
    '## 値段で比べると',
    '',
    'このサイトの価格ログ（10月20日時点）で、1本あたりの値段とタンパク質20gあたりの値段を並べた。',
    '',
    '- カカオ・カフェラテ（18g）: 1本250円、20gあたり278円',
    '- ストロベリー・ヘーゼルナッツ（18g）: 1本280円、20gあたり311円',
    '- バナナ（18g）: 1本378円、20gあたり420円。いま取れている最安の出品が6本入りのため',
    '- PRO（25g）: 1本316円、20gあたり253円',
    '',
    'タンパク質20gあたりで見ると、PROのほうが安い。ただ、自分がPROを選ぶ理由は、値段ではなく、その日に足りないタンパク質を補うためだ。',
    '',
    '{{item:oikos-milk-banana}}',
    '',
    '{{item:oikos-milk-strawberry}}',
    '',
    '{{item:oikos-pro-vanilla}}',
    '',
    '## まとめ',
    '',
    '- オイコスは全フレーバーを飲んだ。個人的には、バナナとストロベリーが一番おいしい',
    '- PROは、バニラもチョコレートも、とろっとしていて好みではない',
    '- それでも、その日のタンパク質が足りないときは、PROを選ぶ',
    '- 値段では、タンパク質20gあたりはPROが一番安い（10月20日時点）',
    '',
    'オイコスの価格は、[ブランド別の一覧](/brands/oikos/)でまとめて見られる。'
  ].join('\n');

  sheet.appendRow([
    'oikos',
    'オイコスは全フレーバー飲んだ。個人的においしい順と、PROを選ぶ日',
    'オイコスの全フレーバーを飲んだ個人的な感想。バナナとストロベリーが一番おいしく、PRO（タンパク質25g）は好みでないが、その日のタンパク質が足りないときに選んでいる。価格も比べた。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: oikos。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 新しい記事「ザバス ミルクプロテイン430mlの値段｜コンビニとネットで比べてみた」を
 * 追加する。430mlは買ったことがないため、体験談ではなく「調べた結果」として書く。
 * セブン-イレブン公式ページの税込価格（ココア味343円・ヨーグルト風味211円、
 * 2026年10月26日確認）と、このサイトの価格ログの楽天最安（同日）を並べる。
 * 20gあたりは、1本のタンパク質量（ココア30g・ヨーグルト15g）からの概算。
 *
 * 同じ記事IDの行がすでにあるときは、何も追加しない（2回実行しても重複しない）。
 */
function addArticle_conbini430() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const values = sheet.getDataRange().getValues();
  const idCol = values[0].map(function (v) { return String(v).trim(); }).indexOf('記事ID');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'conbini-430') {
      const message = '記事ID「conbini-430」はすでに ' + (i + 1) + ' 行目にあります。何も追加していません。';
      Logger.log(message);
      return message;
    }
  }

  const body = [
    '平日の昼にコンビニでプロテインドリンクを買っているが、ザバスの430mlは買ったことがない。値段が気になったので、買った感想ではなく、**調べた結果**として書く。',
    '',
    '## 調べたもの',
    '',
    '- セブン-イレブンの公式商品ページ（[ココア味](https://www.sej.co.jp/products/a/item/210125/)、[ヨーグルト風味](https://www.sej.co.jp/products/a/item/210022/)）に載っている税込価格',
    '- このサイトの価格ログにある、楽天市場の最安の出品（どちらも20本入り）',
    '',
    'どちらも2026年10月26日に確認した。価格は店や地域、時期で変わる。ファミリーマートとローソンの430mlは、公式で確認できなかったので載せていない。',
    '',
    '## ココア風味: 店頭343円、ネット335円',
    '',
    '- セブン-イレブン: 税込343円（本体318円）',
    '- 楽天市場の最安: 20本入り6,690円、1本335円。送料別',
    '',
    'ココア風味は1本でタンパク質30g。20gあたりに直すと、セブンが約229円、ネットが約223円になる。ほとんど差がない。送料を入れると、ネットのほうが高くなる。',
    '',
    '{{item:sav-milk-cocoa-430}}',
    '',
    '## ヨーグルト風味: 1本は安いが、タンパク質は半分',
    '',
    '- セブン-イレブン: 税込211円（本体196円）',
    '- 楽天市場の最安: 20本入り4,320円、1本216円。送料別',
    '',
    'ヨーグルト風味は、1本でタンパク質15g。20gあたりに直すと、セブンが約282円、ネットが約288円になる。',
    '',
    'ココア風味より1本は130円ほど安いが、タンパク質が半分なので、20gあたりではヨーグルト風味のほうが高い（セブンの店頭同士で、約229円と約282円）。',
    '',
    '{{item:sav-milk-yogurt-430}}',
    '',
    '## 前に書いた記事との関係',
    '',
    '[職場で飲むプロテイン、ケース買いをやめた理由](/shokuba-protein/)で、コンビニの店頭価格が特別に高いわけではないらしい、と書いた。430mlでも、店頭とネットの最安は、ほぼ同じだった。',
    '',
    '## まとめ',
    '',
    '- ココア風味 430ml: セブンは343円、楽天の最安は1本335円（送料別）。ほぼ同じ',
    '- ヨーグルト風味 430ml: セブンは211円、楽天は1本216円（送料別）。1本は安いが、タンパク質は15gで、20gあたりは割高',
    '- 価格は店・地域・時期で変わる。この記事は10月26日時点',
    '- 430mlは買ったことがないため、味や飲みごたえは書いていない'
  ].join('\n');

  sheet.appendRow([
    'conbini-430',
    'ザバス ミルクプロテイン430mlの値段｜コンビニとネットで比べてみた',
    '430mlは買ったことがないので、買った感想ではなく調べた記録。セブン-イレブン公式のココア味は343円、ネットの最安は1本335円（送料別）。ヨーグルト風味は1本は安いが、タンパク質は半分だった。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: conbini-430。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 新しい記事「DNSのカフェオレを半年〜1年飲んだ」を追加する。
 * 実体験は、DNSをお試しで飲んだこと、そのあとカフェオレを半年〜1年ほど飲んだこと、
 * やめた理由が「他を試したかった」と「値段」であること、今はエクスプロージョンを飲んでいること、
 * スーパースポーツゼビオの店舗で買ったこと（既存記事 doko-de-kau と同じ内容）だけ。
 * 価格は、このサイトの価格ログ（楽天市場の最安、2026年11月4日時点）の数字で、体験ではない。
 * 20gあたりの差（約68円）は、194.4円と126.5円の差。1か月は1日1杯×30日の計算。
 *
 * 同じ記事IDの行がすでにあるときは、何も追加しない（2回実行しても重複しない）。
 */
function addArticle_dnsCafeole() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const values = sheet.getDataRange().getValues();
  const idCol = values[0].map(function (v) { return String(v).trim(); }).indexOf('記事ID');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'dns-cafeole') {
      const message = '記事ID「dns-cafeole」はすでに ' + (i + 1) + ' 行目にあります。何も追加していません。';
      Logger.log(message);
      return message;
    }
  }

  const body = [
    'DNSのプロテインは、お試しで飲んだことがある。一時期は、カフェオレが好きで、半年から1年ぐらい飲んでいた。ただ、他を試したかったのと、値段で、やめた。今はエクスプロージョンを飲んでいる。',
    '',
    '## カフェオレが好きで、半年〜1年飲んだ',
    '',
    'お試しで飲んだときに、おいしくて、溶けやすかった。そのまま、カフェオレを続けて飲んだ。不満があって、やめたわけではない。',
    '',
    '## やめた理由は、他を試したかったのと、値段',
    '',
    'ひとつは、他のプロテインも試したくなったこと。もうひとつは、値段だった。',
    '',
    'このサイトの価格（楽天市場の最安、11月4日時点）を、タンパク質20gあたりに揃えて並べた。',
    '',
    '- DNS カフェオレ 630g: 4,233円、20gあたり194円',
    '- DNS カフェオレ 2kg: 13,506円、20gあたり195円',
    '- DNS カフェオレ 315g: 2,533円、20gあたり233円',
    '- エクスプロージョン ミルクチョコレート 3kg: 13,280円、20gあたり127円',
    '',
    'DNSのカフェオレ630gとエクスプロージョンの3kgを比べると、20gあたり約68円の差になる。1日1杯なら、1か月で約2,000円の差だ（計算）。',
    '',
    'DNSの2kgは13,506円で、エクスプロージョンの3kgは13,280円。ほぼ同じ金額で、容量は1kg違う。',
    '',
    '{{item:dns-whey100-630}}',
    '',
    '{{item:exp-whey-milkchoco-3000}}',
    '',
    '## 大容量が、いつも安いとは限らない',
    '',
    'DNSのカフェオレは、630gが20gあたり194円、2kgが195円。ほぼ同じで、大きい袋を選んでも安くならなかった。容量で選ぶ前に、20gあたりで見たほうがいい。',
    '',
    '## 買う場所について',
    '',
    'このサイトの価格は、楽天市場の最安だ。公式サイトや店頭の値段は、自動で取れないので、載せていない。',
    '',
    'DNSはスーパースポーツゼビオの店舗で買ったこともある。値段は覚えていないが、公式と同じくらいか、やや割高だった印象がある（[買う場所の話](/doko-de-kau/)）。',
    '',
    '{{pr:スーパースポーツゼビオ|https://h.accesstrade.net/sp/cc?rk=0100o9gh00zkd|プロテインだけでなく、スポーツ用品全般を扱う量販店。実際にDNSを買ったのもここ。}}',
    '',
    '## まとめ',
    '',
    '- DNSのカフェオレを、半年〜1年飲んだ。他を試したかったのと、値段でやめた',
    '- 20gあたりでは、DNSのカフェオレ630gが194円、エクスプロージョン3kgが127円（11月4日時点）',
    '- 大容量が安いとは限らない。20gあたりで比べる',
    '',
    '[DNSの価格一覧](/brands/dns/)'
  ].join('\n');

  sheet.appendRow([
    'dns-cafeole',
    'DNSのカフェオレを半年〜1年飲んだ｜おいしかったけど、他を試したくて、値段もあってやめた',
    'DNSのプロテインは、お試しで飲んでから、カフェオレを半年〜1年飲んだ。やめた理由は、他を試したかったことと、値段。いま飲んでいるエクスプロージョンと、20gあたりの値段を並べた。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: dns-cafeole。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 新しい記事「オイコス プロテインドリンクの値段と最安値｜セブンの店頭とネットを比べた」を追加する。
 * 調べた記録として書く（体験の記事ではない）。使った事実:
 *   - セブン-イレブン公式ページ（2026-11-08確認）: カフェラテ風味 248円（税込267.84円）、
 *     PRO リッチバニラ風味 298円（税込321.84円）。ほかの味は公式ページで見つからなかった
 *   - このサイトの価格ログ（楽天市場の最安、2026-11-08 5:12）
 *   - 本人の話: オイコスはコンビニとスーパーで買う。コンビニによってはザバスはあってもオイコスはない
 * 20gあたり: セブン カフェラテ 267.84÷18×20＝約298円、PRO 321.84÷25×20＝約257円。
 *
 * 同じ記事IDの行がすでにあるときは、何も追加しない（2回実行しても重複しない）。
 */
function addArticle_oikosNedan() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const values = sheet.getDataRange().getValues();
  const idCol = values[0].map(function (v) { return String(v).trim(); }).indexOf('記事ID');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'oikos-nedan') {
      const message = '記事ID「oikos-nedan」はすでに ' + (i + 1) + ' 行目にあります。何も追加していません。';
      Logger.log(message);
      return message;
    }
  }

  const sej = 'https://www.sej.co.jp/products/a/item/';
  const body = [
    'オイコスのプロテインドリンクは、コンビニとスーパーで買っている。値段が気になったので、セブン-イレブンの公式ページの値段と、このサイトのネット価格を並べた。買った感想ではなく、調べた記録として書く。',
    '',
    '## 調べたもの',
    '',
    '- セブン-イレブンの公式商品ページ（[カフェラテ風味](' + sej + '210084/)、[PRO リッチバニラ風味](' + sej + '210391/)）に載っている税込価格',
    '- このサイトの価格ログにある、楽天市場の最安の出品',
    '',
    'セブンの値段は11月8日に確認した。ネットの値段は、このサイトの11月8日5:12時点。価格は店や地域、時期で変わる。公式で確認できたのは、この2つだけ。ほかの味は、セブンの公式ページで見つけられなかった。スーパーの値段は、調べていない。',
    '',
    '## カフェラテ風味（タンパク質18g）',
    '',
    '- セブン-イレブン: 248円（税込267.84円）',
    '- 楽天市場の最安: 12本入り2,999円、1本250円。送料別',
    '',
    '20gあたりに直すと、セブンが約298円、ネットが約278円になる。1本で比べると、ネットのほうが18円ほど安い。ただし送料別なので、送料を入れると逆になることもある。',
    '',
    '{{item:oikos-milk-cafetratte}}',
    '',
    '## PRO リッチバニラ風味（タンパク質25g）',
    '',
    '- セブン-イレブン: 298円（税込321.84円）',
    '- 楽天市場の最安: 24本入り7,586円、1本316円。送料別',
    '',
    '20gあたりに直すと、セブンが約257円、ネットが約253円になる。1本で比べると、6円ほどの差で、ほぼ同じだ。',
    '',
    '{{item:oikos-pro-vanilla}}',
    '',
    '## 20gあたりで、いちばん安いのは',
    '',
    'ネットの最安（11月8日時点）を、20gあたりで並べた。',
    '',
    '- PRO（25g）: 1本316円、20gあたり253円',
    '- カフェラテ（18g）: 1本250円、20gあたり278円',
    '- ストロベリー・ヘーゼルナッツ（18g）: 1本280円、20gあたり311円',
    '- カカオ（18g）: 1本283円（24本入り、送料込み）、20gあたり314円',
    '- バナナ（18g）: 1本378円（6本入り、送料別）、20gあたり420円',
    '',
    'タンパク質を20gに揃えると、PROが一番安い。バナナは、今取れている最安の出品が6本入りのため、高く出る。',
    '',
    '## 置いてあるかどうか',
    '',
    'コンビニによっては、ザバスは置いてあるのに、オイコスは置いていないことがある。そういう店では、ザバスのミルクプロテインにしている。ネットなら、いつでも買えるが、送料と本数の条件が出品によって違う。',
    '',
    '## まとめ',
    '',
    '- カフェラテ風味: セブンは248円（税込267.84円）、ネットの最安は1本250円（送料別）',
    '- PRO リッチバニラ風味: セブンは298円（税込321.84円）、ネットの最安は1本316円（送料別）。ほぼ同じ',
    '- 20gあたりで一番安いのは、PRO（ネット最安で253円）',
    '- 価格は店・地域・時期で変わる。セブンの値段もネットの値段も、11月8日時点',
    '',
    '味の感想は、[オイコスはどれが美味しい？](/oikos/)に書いた。ブランド別の一覧は、[オイコスの価格一覧](/brands/oikos/)。'
  ].join('\n');

  sheet.appendRow([
    'oikos-nedan',
    'オイコス プロテインドリンクの値段と最安値｜セブンの店頭とネットを比べた',
    'オイコスのプロテインドリンクを、コンビニとスーパーで買っている。セブンの公式ページの値段と、ネットの最安を、1本あたりと20gあたりで並べた。調べた記録。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: oikos-nedan。次に updateOikosPriceSection() と buildAllPages() を実行してください。');
  return '記事を追加しました。次に updateOikosPriceSection() と buildAllPages() を実行してください。';
}


/**
 * 記事 oikos の「値段で比べると」の節を、短い案内に置き換える。
 * 10月20日の固定の数字が古くなっていた（カカオ・カフェラテ「250円」など）ため、
 * 値段の話は記事 oikos-nedan に任せ、こちらは味の話に絞る。
 * 置き換えは、すべての場所が見つかったときだけ書き込む。何度実行しても同じ結果になる。
 */
function updateOikosPriceSection() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const bodyCol = header.indexOf('本文');
  const updatedCol = header.indexOf('更新日');

  const oldSection = [
    '## 値段で比べると',
    '',
    'このサイトの価格ログ（10月20日時点）で、1本あたりの値段とタンパク質20gあたりの値段を並べた。',
    '',
    '- カカオ・カフェラテ（18g）: 1本250円、20gあたり278円',
    '- ストロベリー・ヘーゼルナッツ（18g）: 1本280円、20gあたり311円',
    '- バナナ（18g）: 1本378円、20gあたり420円。いま取れている最安の出品が6本入りのため',
    '- PRO（25g）: 1本316円、20gあたり253円',
    '',
    'タンパク質20gあたりで見ると、PROのほうが安い。ただ、自分がPROを選ぶ理由は、値段ではなく、その日に足りないタンパク質を補うためだ。'
  ].join('\n');
  const newSection = [
    '## 値段は',
    '',
    'タンパク質20gあたりで見ると、PROのほうが安い。ただ、自分がPROを選ぶ理由は、値段ではなく、その日に足りないタンパク質を補うためだ。',
    '',
    'セブンの店頭とネットの値段は、別の記事にまとめた。→ [オイコス プロテインドリンクの値段と最安値](/oikos-nedan/)'
  ].join('\n');
  const oldBullet = '- 値段では、タンパク質20gあたりはPROが一番安い（10月20日時点）';
  const newBullet = '- 値段では、タンパク質20gあたりはPROが一番安い（くわしくは[値段の記事](/oikos-nedan/)）';

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() !== 'oikos') continue;

    let body = String(values[i][bodyCol]);

    if (body.indexOf('/oikos-nedan/') !== -1) {
      const message = 'すでに反映済み: ' + (i + 1) + '行目の本文は変更済みです。';
      Logger.log(message);
      return message;
    }

    const missing = [];
    [oldSection, oldBullet].forEach(function (s, idx) {
      const count = body.split(s).length - 1;
      if (count !== 1) missing.push((idx + 1) + '番目（見つかった数: ' + count + '）');
    });
    if (missing.length) {
      const message = '本文の置き換え場所が1か所に決まらないため、何も変更していません: ' + missing.join('、');
      Logger.log(message);
      return message;
    }

    body = body.replace(oldSection, function () { return newSection; });
    body = body.replace(oldBullet, function () { return newBullet; });
    sheet.getRange(i + 1, bodyCol + 1).setValue(body);
    if (updatedCol !== -1) sheet.getRange(i + 1, updatedCol + 1).setValue(new Date());

    const message = (i + 1) + '行目の本文を変更しました（値段の節を案内に置き換え）。次に buildAllPages() を実行してください。';
    Logger.log(message);
    return message;
  }

  const message = '記事ID「oikos」が見つかりません。何も変更していません。';
  Logger.log(message);
  return message;
}


/**
 * 記事 oikos のタイトルを、検索されている言葉に合わせる。
 * Search Console（2026-09-29〜10-26）で「オイコス どれが美味しい」
 * 「オイコス ドリンク どれ が 美味しい」が表示されていて、この記事が
 * すでに平均5.8位に出ているため。内容は変えず、タイトルだけ「どれが美味しい？」の
 * 形にする。何度実行しても同じ結果になる。
 */
function updateOikosArticleTitle() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const titleCol = header.indexOf('タイトル');
  const updatedCol = header.indexOf('更新日');
  const newTitle = 'オイコスはどれが美味しい？全フレーバーを飲んだ個人的な順位と、PROを選ぶ日';

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() !== 'oikos') continue;

    if (String(values[i][titleCol]) === newTitle) {
      const message = 'すでに反映済み: ' + (i + 1) + '行目のタイトルは変更済みです。';
      Logger.log(message);
      return message;
    }

    const before = String(values[i][titleCol]);
    sheet.getRange(i + 1, titleCol + 1).setValue(newTitle);
    if (updatedCol !== -1) sheet.getRange(i + 1, updatedCol + 1).setValue(new Date());

    const message = (i + 1) + '行目のタイトルを変更しました。\n変更前: ' + before + '\n変更後: ' + newTitle +
      '\n次に buildAllPages() を実行してください。';
    Logger.log(message);
    return message;
  }

  const message = '記事ID「oikos」が見つかりません。何も変更していません。';
  Logger.log(message);
  return message;
}


/**
 * 記事 conbini-430 のタイトルと説明文を、検索されている言葉に合わせる。
 * Search Console（2026-10-02〜10-29）で「セブンイレブン ザバス 値段」「ザバス コンビニ 値段」
 * などが26種類出ていて、この記事は平均6.1位だが、タイトルに「セブンイレブン」が入っていない。
 * 内容は変えない。何度実行しても同じ結果になる。
 */
function updateConbini430Meta() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const titleCol = header.indexOf('タイトル');
  const descCol = header.indexOf('説明（検索結果に出る文）');
  const updatedCol = header.indexOf('更新日');
  const newTitle = 'セブンイレブンのザバス430mlの値段｜ココア343円、コンビニ店頭とネット最安を比べた';
  const newDesc = 'セブン-イレブンのザバス ミルクプロテイン430mlは、ココア味が343円、ヨーグルト風味が211円（公式ページより）。ネットの最安は1本335円・216円（送料別）。買った感想ではなく、調べた記録。';

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() !== 'conbini-430') continue;

    if (String(values[i][titleCol]) === newTitle && String(values[i][descCol]) === newDesc) {
      const message = 'すでに反映済み: ' + (i + 1) + '行目は変更済みです。';
      Logger.log(message);
      return message;
    }

    const before = String(values[i][titleCol]);
    sheet.getRange(i + 1, titleCol + 1).setValue(newTitle);
    sheet.getRange(i + 1, descCol + 1).setValue(newDesc);
    if (updatedCol !== -1) sheet.getRange(i + 1, updatedCol + 1).setValue(new Date());

    const message = (i + 1) + '行目を変更しました。\n変更前: ' + before + '\n変更後: ' + newTitle +
      '\n次に buildAllPages() を実行してください。';
    Logger.log(message);
    return message;
  }

  const message = '記事ID「conbini-430」が見つかりません。何も変更していません。';
  Logger.log(message);
  return message;
}


/**
 * 記事 conbini-430 の本文に、カフェラテ味と、ローソン・ファミリーマートの確認状況を足す。
 * 公式ページで確認した内容（2026-11-04）:
 *   - セブン-イレブン カフェラテ味430ml: 本体318円（税込343.44円）。ココア味と同じ
 *   - 明治の商品ページ: ココア・カフェラテはどちらもタンパク質30g
 *   - ローソン公式: 430mlの価格は2023年2月のキャンペーンページのみ（現在の値段は確認できず）
 *   - ファミリーマート公式（トップと飲料一覧）: ザバス430mlは見つからなかった
 * 置き換えは、すべての場所が見つかったときだけ書き込む（1か所でも欠けたら何も変えない）。
 * 何度実行しても同じ結果になる。
 */
function updateConbini430Body() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const bodyCol = header.indexOf('本文');
  const updatedCol = header.indexOf('更新日');
  const sej = 'https://www.sej.co.jp/products/a/item/';

  const replacements = [
    ['（[ココア味](' + sej + '210125/)、[ヨーグルト風味](' + sej + '210022/)）',
     '（[ココア味](' + sej + '210125/)、[カフェラテ味](' + sej + '210788/)、[ヨーグルト風味](' + sej + '210022/)）'],
    ['どちらも2026年10月26日に確認した。価格は店や地域、時期で変わる。ファミリーマートとローソンの430mlは、公式で確認できなかったので載せていない。',
     'セブンの値段は11月4日に確認した（ココアとヨーグルトは10月26日にも同じ値段だった）。ネットの値段は、このサイトの10月31日時点。価格は店や地域、時期で変わる。ファミリーマートとローソンの430mlは、今の値段を公式で確認できなかったので載せていない（下の「ローソンとファミリーマートは」を参照）。'],
    ['## ココア風味: 店頭343円、ネット335円', '## ココア風味・カフェラテ味: 店頭343円、ネット335円'],
    ['- セブン-イレブン: 税込343円（本体318円）', '- セブン-イレブン: 税込343円（本体318円）。カフェラテ味も同じ値段'],
    ['- 楽天市場の最安: 20本入り6,690円、1本335円。送料別', '- 楽天市場の最安: 20本入り6,690円、1本335円。送料別。カフェラテ味も同じ'],
    ['ココア風味は1本でタンパク質30g。', 'ココア風味もカフェラテ味も、1本でタンパク質30g（明治の商品ページより）。'],
    ['{{item:sav-milk-cocoa-430}}', '{{item:sav-milk-cocoa-430}}\n\n{{item:sav-milk-cafelatte-430}}'],
    ['## 前に書いた記事との関係',
     '## ローソンとファミリーマートは\n\n' +
     'ローソンの公式サイトには、ザバスの430mlの値段が載ったページが、2023年2月のキャンペーンのものしか見つからなかった。3年以上前の値段なので、今の店頭価格としては使えない。' +
     'ファミリーマートは、公式サイトのトップと飲料の一覧で、ザバスの430mlを見つけられなかった。\n\n' +
     '2社とも、今の値段は公式で確認できていない。買う前に、店頭かアプリで見てほしい。\n\n' +
     '## 前に書いた記事との関係'],
    ['- ココア風味 430ml: セブンは343円、楽天の最安は1本335円（送料別）。ほぼ同じ',
     '- ココア風味 430ml: セブンは343円、楽天の最安は1本335円（送料別）。ほぼ同じ\n- カフェラテ味 430ml: ココアと同じ値段で、タンパク質も30g'],
    ['- 価格は店・地域・時期で変わる。この記事は10月26日時点', '- 価格は店・地域・時期で変わる。セブンの値段は11月4日、ネットの値段は10月31日時点']
  ];

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() !== 'conbini-430') continue;

    let body = String(values[i][bodyCol]);

    if (body.indexOf('## ローソンとファミリーマートは') !== -1) {
      const message = 'すでに反映済み: ' + (i + 1) + '行目の本文は変更済みです。';
      Logger.log(message);
      return message;
    }

    const missing = [];
    replacements.forEach(function (pair, idx) {
      const count = body.split(pair[0]).length - 1;
      if (count !== 1) missing.push((idx + 1) + '番目（見つかった数: ' + count + '）');
    });
    if (missing.length) {
      const message = '本文の置き換え場所が1か所に決まらないため、何も変更していません: ' + missing.join('、');
      Logger.log(message);
      return message;
    }

    replacements.forEach(function (pair) { body = body.replace(pair[0], function () { return pair[1]; }); });
    sheet.getRange(i + 1, bodyCol + 1).setValue(body);
    if (updatedCol !== -1) sheet.getRange(i + 1, updatedCol + 1).setValue(new Date());

    const message = (i + 1) + '行目の本文を変更しました（' + replacements.length + 'か所）。次に buildAllPages() を実行してください。';
    Logger.log(message);
    return message;
  }

  const message = '記事ID「conbini-430」が見つかりません。何も変更していません。';
  Logger.log(message);
  return message;
}


/**
 * 記事の本文・説明文に書いてある取得時刻の表記を、実際の運用に合わせる。
 * 自動実行は毎朝5:12ごろに動くので、「毎朝6時」「毎日6時」を
 * 「毎朝5〜6時ごろ」「毎日5〜6時」に直す。
 * 該当しなかった記事は触らない。変更した記事のIDと件数をログに出す。
 */
function fixPriceTimeInArticles() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0];

  const idCol = header.indexOf('記事ID');
  const targetCols = [header.indexOf('本文'), header.indexOf('説明（検索結果に出る文）')]
    .filter(function (c) { return c !== -1; });

  const replacements = [
    ['毎朝6時に', '毎朝5〜6時ごろに'],
    ['毎朝6時', '毎朝5〜6時ごろ'],
    ['毎日6時', '毎日5〜6時']
  ];

  const lines = [];

  for (let i = 1; i < values.length; i++) {
    let changed = 0;

    targetCols.forEach(function (col) {
      const original = String(values[i][col] || '');
      let updated = original;

      replacements.forEach(function (pair) {
        updated = updated.split(pair[0]).join(pair[1]);
      });

      if (updated !== original) {
        sheet.getRange(i + 1, col + 1).setValue(updated);
        changed++;
      }
    });

    if (changed > 0) {
      lines.push(String(values[i][idCol]).trim() + ': ' + changed + '箇所の欄を更新');
    }
  }

  const message = lines.length > 0
    ? lines.join('\n') + '\n\n次の手順: buildAllPages() を実行してサイトに反映。'
    : '該当する表記はありませんでした。';

  Logger.log(message);
  return message;
}

/**
 * 記事「ザバスで一番安いのはどれ？」を追加する。
 * 体験ではなく計算の記録。このサイトの価格ログ（2026-11-08 5:12時点、楽天市場の最安の出品）を、
 * タンパク質20gあたりに揃えて並べる。Search Console で「ザバス 最安値」「ザバス プロテイン 値段」などが
 * 約170回表示されているのに、ブランドページ（/brands/savas/）が0クリックだったため。
 * 同じ記事ID が既にあれば、何も追加しない。
 */
function addArticle_savasYasui() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const values = sheet.getDataRange().getValues();
  const idCol = values[0].map(function (v) { return String(v).trim(); }).indexOf('記事ID');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'savas-yasui') {
      const message = '記事ID「savas-yasui」はすでに ' + (i + 1) + ' 行目にあります。何も追加していません。';
      Logger.log(message);
      return message;
    }
  }

  const body = [
    'ザバスは、粉のプロテインもドリンクもあって、袋の値段や1本の値段では比べにくい。そこで、このサイトの価格ログにあるザバス23商品を、タンパク質20gあたりの値段に揃えて並べた。買った感想ではなく、計算の記録として書く。',
    '',
    '## 比べ方',
    '',
    '- 値段は、このサイトの11月8日5:12時点の、楽天市場の最安の出品',
    '- 粉は、1袋の値段を1杯（28g）の値段に直してから、タンパク質20gぶんに揃えた',
    '- ドリンクは、まとめ買い（24本・20本入り）の値段を1本に直してから、タンパク質20gぶんに揃えた',
    '- 送料込みの出品と、送料別の出品が混ざっている。送料別のものは、送料が入っていない',
    '',
    '## 20gあたりが安い順',
    '',
    '- ソイプロテイン100 ココア 900g: 124円（3,980円、送料込み）',
    '- ミルクプロテイン ストロベリー風味 200ml: 165円（24本入り3,950円、送料込み）',
    '- ホエイプロテイン100 キャラメル 980g: 166円（5,795円、送料込み）',
    '- ホエイプロテイン100 バナナ 980g: 166円（5,799円、送料別）',
    '- ミルクプロテイン バナナ風味 200ml（タンパク質15g）: 173円（24本入り3,120円、送料別）',
    '- ミルクプロテイン バニラ風味 200ml（タンパク質15g）: 183円（24本入り3,299円、送料込み）',
    '- ホエイプロテイン100 ストロベリー 980g: 184円（6,449円、送料込み）',
    '- ミルクプロテイン アーモンド・キャラメル・チョコレート風味 200ml: 185円（24本入り4,450円、送料別）',
    '- ミルクプロテイン イチゴ・ビターショコラ風味 200ml（タンパク質15g）: 191円（24本入り3,435円、送料込み）',
    '- ミルクプロテイン パインミックス風味 200ml: 191円（24本入り4,589円、送料別）',
    '- ホエイプロテイン100 抹茶 800g: 195円（5,330円、送料込み）',
    '- ホエイプロテイン100 リッチショコラ 980g: 196円（6,678円、送料込み）',
    '- ホエイプロテイン100 バニラアイスクリーム 980g: 197円（6,891円、送料別）',
    '- ホエイプロテイン100 ミルクティー 980g: 203円（7,114円、送料別）',
    '- ホエイプロテイン100 ココア 980g: 210円（7,355円、送料別）',
    '- ミルクプロテイン ココア・カフェラテ風味 430ml: 223円（20本入り6,690円、送料別）',
    '- のむヨーグルト キウイ風味 250ml: 255円（24本入り6,125円、送料別）',
    '- ミルクプロテイン ヨーグルト風味 430ml（タンパク質15g）: 288円（20本入り4,320円、送料別）',
    '- BIOPRO ヨーグルト 300ml（タンパク質15g）: 307円（24本入り5,520円、送料込み）',
    '',
    '同じ値段のものは、まとめて書いた。',
    '',
    '{{item:sav-soy-cocoa-900}}',
    '',
    '## 種類ごとに見ると',
    '',
    '### ソイ',
    '',
    'このサイトに載せているソイは、ココアの1つだけ。20gあたり124円で、ザバスの23商品のなかで一番安い。ソイはホエイとは別のタンパク質で、味や飲みやすさは、この記事では比べていない。',
    '',
    '### ホエイ（粉）',
    '',
    '8種類で、20gあたり166円から210円。味によって44円ほど違う。キャラメルとバナナが安く、ココアが一番高い。',
    '',
    '{{item:sav-whey-caramel-980}}',
    '',
    '### ミルクプロテイン 200ml（ドリンク）',
    '',
    '9種類で、20gあたり165円から191円。いちばん安いのはストロベリー風味で、1本165円。タンパク質が15gのタイプ（バナナ・バニラ・イチゴ・ビターショコラ）は、1本の値段は安いが、20gに直すと173円から191円になる。',
    '',
    '{{item:sav-milk-strawberry-200}}',
    '',
    '### ミルクプロテイン 430ml（ドリンク）',
    '',
    'ココアとカフェラテ風味は、20gあたり223円。200mlの20gタイプ（185円前後）より、20gあたりでは高い。コンビニの店頭の値段は、[セブンイレブンのザバス430mlの値段](/conbini-430/)にまとめた。',
    '',
    '{{item:sav-milk-cocoa-430}}',
    '',
    '### ヨーグルト系',
    '',
    'のむヨーグルト（キウイ）、ミルクプロテインのヨーグルト風味（430ml）、BIOPRO ヨーグルトは、20gあたり255円から307円で、ザバスのなかでは高いほう。',
    '',
    '## この比べ方の注意',
    '',
    '- 送料別の出品は、送料を入れると順位が変わることがある',
    '- ドリンクは24本・20本のまとめ買いの値段。1本だけ買うなら、1本あたりは上がる',
    '- 見たのは楽天市場の最安の出品だけ。コンビニやドラッグストアの店頭、公式ショップ、ほかのネット店は入っていない',
    '- タンパク質の量は、商品の表示をもとにしたこのサイトのデータ。値段は毎日変わる',
    '',
    '## まとめ',
    '',
    '- 20gあたりで一番安いのは、ソイのココア（124円）',
    '- ホエイの粉ならキャラメルとバナナ（166円）、ドリンクならストロベリー風味の200ml（165円）',
    '- 430mlは223円で、200mlの20gタイプより高い。ヨーグルト系は、255円から307円',
    '- すべて、11月8日5:12時点の楽天市場の最安で計算した',
    '',
    '20gで揃える理由は、[プロテインの値段は、袋の値段では比べられない](/naze-20g/)に書いた。ブランド別の一覧は、[ザバスの価格一覧](/brands/savas/)。'
  ].join('\n');

  sheet.appendRow([
    'savas-yasui',
    'ザバスで一番安いのはどれ？｜ホエイ・ソイ・ミルクプロテインを、タンパク質20gあたりで比べた',
    'ザバスの粉とドリンク23商品を、タンパク質20gあたりの値段に揃えて並べた。11月8日時点の楽天市場の最安で計算した記録。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: savas-yasui。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 記事 oikos-nedan の「置いてあるかどうか」から、本人が言っていない一文
 * 「そういう店では、ザバスのミルクプロテインにしている。」を取り除く。
 * 本人が話したのは「コンビニによってはザバスはあるのにオイコスはない」ことだけ。
 * 見つからなければ何も変更しない。何度実行しても同じ結果になる。
 */
function fixOikosNedanShelfLine() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const bodyCol = header.indexOf('本文');
  const updatedCol = header.indexOf('更新日');
  const oldText = 'そういう店では、ザバスのミルクプロテインにしている。ネットなら';
  const newText = 'ネットなら';

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() !== 'oikos-nedan') continue;

    const body = String(values[i][bodyCol]);
    const count = body.split(oldText).length - 1;

    if (count === 0) {
      const message = 'すでに反映済み、または該当の文がありません: ' + (i + 1) + '行目。何も変更していません。';
      Logger.log(message);
      return message;
    }
    if (count !== 1) {
      const message = '該当の文が' + count + 'か所あり、1か所に決まらないため、何も変更していません。';
      Logger.log(message);
      return message;
    }

    sheet.getRange(i + 1, bodyCol + 1).setValue(body.replace(oldText, function () { return newText; }));
    if (updatedCol !== -1) sheet.getRange(i + 1, updatedCol + 1).setValue(new Date());

    const message = (i + 1) + '行目の本文から、該当の一文を取り除きました。次に buildAllPages() を実行してください。';
    Logger.log(message);
    return message;
  }

  const message = '記事ID「oikos-nedan」が見つかりません。何も変更していません。';
  Logger.log(message);
  return message;
}


/**
 * 記事「プロテインは毎日飲むと月いくら？」を追加する。
 * 体験ではなく計算の記録。サイトの「タンパク質20gあたり」の値段とランク基準（S150円以下・A200円以下・B250円以下・C251円以上）から、
 * 毎日飲んだときの月額を逆算する式と早見表。数字はランク基準から出すので古くならない。
 * 商品は {{list:}} の埋め込みで毎日描き直す。1日にとる量は勧めない（公的な基準へのリンクだけ置く）。
 * 同じ記事ID が既にあれば、何も追加しない。
 */
function addArticle_tsukiIkura() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const values = sheet.getDataRange().getValues();
  const idCol = values[0].map(function (v) { return String(v).trim(); }).indexOf('記事ID');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'tsuki-ikura') {
      const message = '記事ID「tsuki-ikura」はすでに ' + (i + 1) + ' 行目にあります。何も追加していません。';
      Logger.log(message);
      return message;
    }
  }

  const body = [
    'プロテインは、袋の値段を見ても、毎日飲んだら月いくらになるのかが分からない。そこで、このサイトの「タンパク質20gあたり」の値段から、月額を逆算する式と早見表を作った。買った感想ではなく、計算の記録として書く。',
    '',
    '## 月の目安の出し方',
    '',
    '式はこれだけ。',
    '',
    '- 月の目安 ＝ 20gあたりの値段 × 1日に飲む回数 × 30日',
    '',
    'たとえば20gあたり170円のものを1日1回なら、170円×1回×30日で5,100円になる。1日2回なら10,200円。',
    '',
    '1日に何gとるのがよいかは、人によって違う。この記事は量を勧めるものではなく、「その量を飲むなら、値段はこうなる」を出すだけにしている。',
    '',
    '## ランク別・月額の早見表',
    '',
    'このサイトは、20gあたりの値段でS〜Cのランクをつけている。ランクの上限と下限から月額を出すと、次のようになる。',
    '',
    '| ランク（20gあたり） | 1日1回・月 | 1日2回・月 |',
    '|---|---|---|',
    '| S（150円以下） | 4,500円以下 | 9,000円以下 |',
    '| A（200円以下） | 6,000円以下 | 12,000円以下 |',
    '| B（250円以下） | 7,500円以下 | 15,000円以下 |',
    '| C（251円以上） | 7,530円以上 | 15,060円以上 |',
    '',
    '各商品のページに出ているランクを見れば、そのまま月額の見当がつく。',
    '',
    '## いま、20gあたりが安い粉',
    '',
    '下のカードは毎日の価格で描き直している。「円/杯」は20gあたりの値段なので、30を掛ければ1日1回の月額になる。',
    '',
    '{{list:パウダー:3}}',
    '',
    '3kgのような大きい袋は、20gあたりが安くても、1回の出費が大きい。飲み切れるかどうかは[3kgが何ヶ月もつかは、生活のパターンで決まる](/nomu-pace/)に書いた。',
    '',
    '## ドリンクで同じ20gを足すと',
    '',
    'ドリンクは、1本のタンパク質が15gの商品も20gの商品もある。カードの「パウダー換算 1杯」は、20gに揃えたときの値段なので、同じ式で月額が出せる。',
    '',
    '{{list:RTD:3}}',
    '',
    'コンビニの店頭の値段は、ネットの値段とは別。セブンのザバスは[セブンイレブンのザバスの値段一覧](/seven-savas-nedan/)にまとめた。',
    '',
    '## 月額に入らないもの',
    '',
    '- **送料。** 楽天の最安には、送料別の出品がある。店ごとに違う',
    '- **ポイントやクーポン。** 実際に払う金額は変わる',
    '- **公式サイトの値段。** このサイトは楽天の価格だけを載せている。公式のほうが安いこともある（[どこで買うか](/doko-de-kau/)）',
    '- **味や溶けやすさ。** 値段には出ない。安くても続かなければ、月額はゼロより高くつく',
    '',
    '## 自分に必要な量は',
    '',
    'このサイトでは決められない。公的な基準は、厚生労働省の[日本人の食事摂取基準（2025年版）](https://www.mhlw.go.jp/stf/newpage_44138.html)にまとまっている。運動の量や体の状態で違うので、気になるときは医師や管理栄養士に聞くのがよい。',
    '',
    '## まとめ',
    '',
    '- 月の目安は、20gあたりの値段 × 回数 × 30日',
    '- S〜Cのランクから、月額の幅はすぐ分かる',
    '- 粉もドリンクも、20gに揃えれば同じ式で比べられる',
    '- 送料・ポイント・公式の値段は、月額の外にある',
    '',
    '20gで揃える理由は、[プロテインの値段は、袋の値段では比べられない](/naze-20g/)に書いた。粉を安い順に見るなら、[WPCの価格一覧](/methods/wpc/)。'
  ].join('\n');

  sheet.appendRow([
    'tsuki-ikura',
    'プロテインは毎日飲むと月いくら？｜タンパク質20gあたりの値段から、月額を計算する',
    '1日にプロテインを飲む回数から、月の費用を逆算する式と早見表。ランクS〜Cごとの月額と、いまの楽天最安の粉・ドリンクを並べた計算の記録。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: tsuki-ikura。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 記事「はじめてのプロテイン、最初の1袋の選び方」を追加する。
 * 体験ではなく、このサイトの20gあたりのランク・大きさ・既存の記事を順番につないだ「選び方の手順」のまとめ。
 * 量や効果は書かない。商品は {{small:3}}（500g〜1.2kgの粉・20gあたりの安い順）で毎日描き直す。
 * 同じ記事ID が既にあれば、何も追加しない。
 */
function addArticle_hajimeteProtein() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);

  if (!sheet) {
    throw new Error('「記事」シートが見つかりません。先に setupArticleSheet() を実行してください。');
  }

  const values = sheet.getDataRange().getValues();
  const idCol = values[0].map(function (v) { return String(v).trim(); }).indexOf('記事ID');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() === 'hajimete-protein') {
      const message = '記事ID「hajimete-protein」はすでに ' + (i + 1) + ' 行目にあります。何も追加していません。';
      Logger.log(message);
      return message;
    }
  }

  const body = [
    'はじめてプロテインを買うとき、種類が多くて選べない。そこで、このサイトの「タンパク質20gあたり」の値段と、商品ページに出る情報を、絞る順番につないでまとめた。買った感想ではなく、調べて整理した記録として書く。',
    '',
    '## 1. 値段は「20gあたり」でそろえる',
    '',
    '袋の値段では、容量も1回の量も違うものを比べられない。このサイトは、全部をタンパク質20gあたりの値段に直して、S〜Cのランクをつけている。',
    '',
    '- S：150円以下',
    '- A：200円以下',
    '- B：250円以下',
    '- C：251円以上',
    '',
    '値段で絞るなら、まずA以内から見ると候補が減る。理由は[プロテインの値段は、袋の値段では比べられない](/naze-20g/)に書いた。',
    '',
    '## 2. 大きさは500g〜1.2kgで絞る',
    '',
    '3kgのような大きい袋は、20gあたりが安くても、1回の出費が大きい。合わなかったときに残る量も多くなる。最初の1袋は、500g〜1.2kgのものに絞って見るほうが、やり直しがきく。飲み切るのにかかる期間は[3kgが何ヶ月もつかは、生活のパターンで決まる](/nomu-pace/)、容量の考え方は[プロテインの容量、300gと3kgで何が変わったか](/protein-youryou/)に書いた。',
    '',
    '下のカードは、500g〜1.2kgの粉を、20gあたりの安い順に並べたもの。毎日の価格で描き直している。',
    '',
    '{{small:3}}',
    '',
    '## 3. 名前の後ろの「WPC」「WPI」「ソイ」を見る',
    '',
    '商品名の後ろに、WPC・WPI・ソイなどと書いてある。製法やタンパク質のもとの違いで、このサイトには製法別の価格一覧がある。[WPCの一覧](/methods/wpc/)、[WPIの一覧](/methods/wpi/)。',
    '',
    'WPCでお腹を下していた人の記録は、[お腹を下していた原因は、プロテインの種類ではなく水の量だった](/wpi-ya-mizu-no-ryou/)にある。',
    '',
    '## 4. 味と溶けやすさは、数字に出ない',
    '',
    '20gあたりの値段は、候補を絞るところまでしか手伝えない。味が合うか、溶けやすいか、後味はどうかは、数字では分からない。この点は、[プロテインの味で失敗しないために、先に見ておくこと](/aji-shippai/)と、[シェイカーを3つ使って、増やさなくてよかったと思ったもの](/shaker-dougu/)に書いた。',
    '',
    'アレルギーや成分が気になるときは、商品のパッケージの表示を確認する。このサイトの成分値は、メーカーの公表値。',
    '',
    '## 5. どこで買うかを決める',
    '',
    'このサイトは、楽天市場の価格を載せている。公式サイトのほうが安いこともあるし、送料は店で違う。選べる容量や味も、買う場所で変わる。くわしくは[楽天の価格を載せているサイトですが、自分は公式で買っています](/doko-de-kau/)に書いた。',
    '',
    'ドリンクから試したい場合は、コンビニの値段を[セブンイレブンのザバスの値段一覧](/seven-savas-nedan/)にまとめた。',
    '',
    '## 6. 月いくらになるかを出しておく',
    '',
    '最後に、毎日飲んだときの月額を出しておくと、続けられるかどうかの見当がつく。式と早見表は[プロテインは毎日飲むと月いくら？](/tsuki-ikura/)にある。',
    '',
    '## まとめ',
    '',
    '- 20gあたりのランクで値段をそろえた（まずA以内）',
    '- 500g〜1.2kgの、飲み切れる大きさに絞った',
    '- 名前の後ろのWPC・WPI・ソイを確認した',
    '- 味と溶けやすさは、数字とは別に確認する',
    '- 買う場所と送料を確認した',
    '- 月の目安を出した'
  ].join('\n');

  sheet.appendRow([
    'hajimete-protein',
    'はじめてのプロテイン、最初の1袋の選び方｜20gあたりのランクと、試しやすい大きさで絞る',
    '初めてプロテインを買う人向けに、値段・大きさ・名前の見かた・味・買う場所の順に絞る手順をまとめた。500g〜1.2kgで20gあたりが安い粉を、いまの楽天価格で並べた。',
    new Date(),
    new Date(),
    '公開',
    body
  ]);

  Logger.log('記事を追加しました: hajimete-protein。次に buildAllPages() を実行してください。');
  return '記事を追加しました。次に buildAllPages() を実行してください。';
}


/**
 * 記事 tsuki-ikura の本文のリンク文字を、リンク先の実際のタイトルに合わせる。
 * 見つからなければ何も変更しない。何度実行しても同じ結果になる。
 */
function fixTsukiIkuraLinkLabels() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const idCol = header.indexOf('記事ID');
  const bodyCol = header.indexOf('本文');

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idCol]).trim() !== 'tsuki-ikura') continue;

    const before = String(values[i][bodyCol]);
    const after = before
      .split('[3kgのプロテイン、実際何ヶ月もつのか](/nomu-pace/)').join('[3kgが何ヶ月もつかは、生活のパターンで決まる](/nomu-pace/)')
      .split('[セブンのザバス、公式の値段と20gあたり](/seven-savas-nedan/)').join('[セブンイレブンのザバスの値段一覧](/seven-savas-nedan/)');

    if (after === before) {
      const message = '変更はありません（すでに直っているか、該当の文字がありません）。';
      Logger.log(message);
      return message;
    }

    sheet.getRange(i + 1, bodyCol + 1).setValue(after);
    Logger.log('tsuki-ikura のリンク文字を直しました。次に buildAllPages() を実行してください。');
    return '直しました。次に buildAllPages() を実行してください。';
  }

  const message = '記事ID「tsuki-ikura」が見つかりません。何も変更していません。';
  Logger.log(message);
  return message;
}
