/**
 * 下書き（未実行）: 2026-11-28 の依頼のうち、シート側でしか直せない分。
 * 作成: 2026-12-25 担当Claude。GASに貼って実行 → buildAllPages()。実行後は消してよい。
 *
 * 1. 画像の使い回し（商品マスタの「画像URL」）
 *    - ザバス ミルクプロテイン 430ml のココア風味とカフェラテ風味が、同じ写真
 *    - DNS プロテインホエイ100 カフェオレの 315g・630g・2,000g が、同じ写真（味は同じで容量が違う）
 *    担当Claudeの環境からは楽天の画像を開けず、どの商品の写真として正しいかを確かめられなかった。
 *    そのため clearSharedImages20261225() は5商品とも空にする（空なら画像なしの表示になる）。
 *    正しい商品だと目で確かめられたものは、KEEP に商品IDを入れれば残せる。
 *
 * 2. 記事 conbini-430 / oikos-nedan の冒頭に、値段の答えを足す（oikos-nedan はタイトルと説明も）
 *    値段はセブン-イレブン公式で 2026-12-04 までに確認したもの（ノートの記録と、公開中の記事と同じ）。
 *
 * 使い方:
 *   1) checkSharedImages20261225()  … シートは変えない。価格ログにある画像の候補をログに出す
 *   2) clearSharedImages20261225()  … 画像URLを空にする
 *   3) addPriceLeads20261225()      … 記事2本の冒頭に答えを足す
 *   4) buildAllPages()
 */

const IMAGE_FIX_20261225_ = {
  // 商品ID: 今入っている（使い回しの）画像URLに含まれる文字
  TARGETS: {
    'sav-milk-cocoa-430': 'drinkman/cabinet/newitem_m/01-729-8.jpg',
    'sav-milk-cafelatte-430': 'drinkman/cabinet/newitem_m/01-729-8.jpg',
    'dns-whey100-315': '1326-4573559883326_1.jpg',
    'dns-whey100-630': '1326-4573559883326_1.jpg',
    'dns-whey100-2000': '1326-4573559883326_1.jpg'
  },
  // 写真が正しいと確かめられた商品ID（例: ['sav-milk-cocoa-430']）
  KEEP: []
};

/** 対象商品ごとに、価格ログの画像URLと楽天での商品名（重複を除く）をログに出す。 */
function checkSharedImages20261225() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.PRICE_LOG_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const id = header.indexOf('商品ID');
  const img = header.indexOf('画像URL');
  const name = header.indexOf('楽天での商品名');
  if (id < 0 || img < 0 || name < 0) throw new Error('価格ログの列が見つかりません');

  const seen = {};
  for (let i = values.length - 1; i > 0; i--) {
    const productId = String(values[i][id]).trim();
    const url = String(values[i][img]).trim();
    if (!IMAGE_FIX_20261225_.TARGETS[productId] || !url || seen[productId + url]) continue;
    seen[productId + url] = true;
    Logger.log(productId + '\n  ' + values[i][name] + '\n  ' + url);
  }
}

/** 使い回しの画像が入ったままの商品だけ、画像URLを空にする。差し替え済みの行は触らない。 */
function clearSharedImages20261225() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.MASTER_SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const id = header.indexOf('商品ID');
  const img = header.indexOf('画像URL');
  if (id < 0 || img < 0) throw new Error('商品マスタの列が見つかりません');

  let cleared = 0;
  for (let i = 1; i < values.length; i++) {
    const productId = String(values[i][id]).trim();
    const shared = IMAGE_FIX_20261225_.TARGETS[productId];
    if (!shared || IMAGE_FIX_20261225_.KEEP.indexOf(productId) !== -1) continue;
    if (String(values[i][img]).indexOf(shared) === -1) continue;
    Logger.log('空にします: ' + productId + ' / 元の値: ' + values[i][img]);
    sheet.getRange(i + 1, img + 1).setValue('');
    cleared++;
  }
  Logger.log('画像URLを空にした商品: ' + cleared + '件');
  return cleared;
}

/** 記事2本の冒頭に、値段の答えを足す。足し済みの記事や、場所が1か所に決まらない記事は変えない。 */
function addPriceLeads20261225() {
  const edits = {
    'conbini-430': {
      anchor: '値段が気になったので、買った感想ではなく、**調べた結果**として書く。',
      lead: [
        '先に答えを書くと、セブン-イレブンのザバス430mlの値段は次のとおり（税込、1本だけ買ったとき）。',
        '',
        '- ココア味・カフェラテ味（タンパク質30g）：343円',
        '- ヨーグルト風味（タンパク質15g）：211円',
        '',
        '200mlやほかの味も入れた全部の値段は[セブンイレブンのザバスの値段一覧](/seven-savas-nedan/)にまとめた。'
      ].join('\n')
    },
    'oikos-nedan': {
      anchor: '買った感想ではなく、調べた記録として書く。',
      lead: [
        '先に答えを書くと、セブン-イレブンのオイコス プロテインドリンクの値段は次のとおり（税込、1本だけ買ったとき）。',
        '',
        '- カフェラテ風味（タンパク質18g）：267円',
        '- PRO リッチバニラ風味（タンパク質25g）：321円',
        '',
        'ネットの最安は毎朝変わる。今日の最安値は[オイコスの価格一覧](/brands/oikos/)で見られる。'
      ].join('\n'),
      title: 'オイコス プロテインドリンクの値段と最安値｜セブンは267円・PROは321円、ネットの最安と比べた',
      description: 'オイコス プロテインドリンクの値段は、セブン-イレブンでカフェラテ267円、PRO（タンパク質25g）321円（税込、公式ページより）。ネットの最安と、1本あたり・タンパク質20gあたりで比べた。調べた記録。'
    }
  };

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARTICLE.SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const header = values[0].map(function (v) { return String(v).trim(); });
  const col = function (name) {
    const c = header.indexOf(name);
    if (c < 0) throw new Error('「' + name + '」列が見つかりません');
    return c;
  };
  const cols = {
    id: col('記事ID'), title: col('タイトル'), description: col('説明（検索結果に出る文）'),
    updated: col('更新日'), body: col('本文')
  };

  let changed = 0;
  for (let i = 1; i < values.length; i++) {
    const slug = String(values[i][cols.id]).trim();
    const edit = edits[slug];
    if (!edit) continue;

    const body = String(values[i][cols.body]);
    if (body.indexOf(edit.lead) !== -1) {
      Logger.log(slug + ': 反映済み');
      continue;
    }
    const parts = body.split(edit.anchor);
    if (parts.length !== 2) {
      Logger.log(slug + ': 足す場所が1か所に決まらないため、変えていません（' + (parts.length - 1) + 'か所）');
      continue;
    }

    sheet.getRange(i + 1, cols.body + 1).setValue(parts[0] + edit.anchor + '\n\n' + edit.lead + parts[1]);
    if (edit.title) sheet.getRange(i + 1, cols.title + 1).setValue(edit.title);
    if (edit.description) sheet.getRange(i + 1, cols.description + 1).setValue(edit.description);
    sheet.getRange(i + 1, cols.updated + 1).setValue(new Date());
    Logger.log(slug + ': 冒頭に値段を足しました');
    changed++;
  }
  return changed;
}
