// Express 4 は async ルートハンドラ内で発生した例外を自動catchしない。
// そのままだとリクエストが応答なしでハングしたり、環境によってはプロセスが
// unhandledRejectionで落ちる可能性があるため、全ルートをこのラッパーで包み、
// 例外を必ず next(err) 経由でエラーハンドリングミドルウェアに渡す。
export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * 指定した express.Router インスタンスの get/post/patch/delete/put を
 * 上書きし、登録される全ハンドラ(ミドルウェア含む)を自動でasyncHandlerで
 * 包む。各ルートファイルで個別に書き直す必要がないようにするための
 * ユーティリティ。router定義の一番最初（route登録前）に一度呼ぶだけでよい。
 */
export function autoWrapAsync(router) {
  const methods = ['get', 'post', 'put', 'patch', 'delete', 'use'];
  for (const m of methods) {
    const orig = router[m].bind(router);
    router[m] = (...args) => {
      const wrapped = args.map(a => (typeof a === 'function' ? asyncHandler(a) : a));
      return orig(...wrapped);
    };
  }
  return router;
}
