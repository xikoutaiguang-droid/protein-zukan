/**
 * 下書き（未適用）：GAS の「08 repo_articles」にある readRepoArticles_ を、下の関数で置き換える。
 *
 * 【なぜ必要か】
 * 2026-12-31 5:45 のビルドで _articles/ を読めず、シートの記事だけで続けたため、
 * 記事8本がトップ・読みもの一覧・sitemap.xml から消えた（記事ページ自体は残っていた）。
 *
 * 【変わること】
 * - 読めなかったとき（0件だったときを含む）は、間をあけて最大3回まで読み直す。
 * - それでも読めなければ、_articles/ の記事なしで続けず、ビルドを止める。
 *   サイトは前回のまま残り、次の実行でもう一度試す。
 *
 * 【入れ方】
 * 1. readRepoArticles_ を、下の関数で丸ごと置き換える。
 * 2. readArticles_ の try { … } catch (err) { … } を、次の1行にする（止めるため）。
 *      repoArticles = readRepoArticles_();
 * 3. checkRepoArticles() を実行して、記事の件数が出ることを確かめる。
 */
function readRepoArticles_() {
  const WAITS_MS = [2000, 5000];
  let result = readRepoArticlesDetailed_();

  for (let i = 0; i < WAITS_MS.length && (result.error || result.fileCount === 0); i++) {
    Logger.log('_articles/ を読み直します（' + (i + 1) + '回目）: ' + (result.error || '0件'));
    Utilities.sleep(WAITS_MS[i]);
    REPO_ARTICLE_CACHE_ = null;
    result = readRepoArticlesDetailed_();
  }

  if (result.error || result.fileCount === 0) {
    throw new Error('_articles/ を読めないため、ビルドを止めました: ' + (result.error || '0件'));
  }

  result.skipped.forEach(function (s) {
    Logger.log('_articles/ の見送り: ' + s.file + ' … ' + s.reason);
  });

  return result.articles;
}
