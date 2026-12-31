[简体中文](../zh-CN/architecture.md) | **English** · [Home](../../README.en.md) · [Guide](guide.md)

# How a request reaches the ledger

1. The [app entry point](../../public/js/app.js) manages sign-in, navigation and loading. [Page data](../../public/js/pages.js) is reused by owner, day, revision and filters. If a newer revision appears during filtering, the app fetches the complete matching view before replacing balances and details together.
2. Native ES modules render the pages. [Vue components](../../frontend/index.ts) handle selected forms and the journal. They compile to `public/js/components/ledger.js`. Navigation disposes component subscriptions. Language changes preserve dialogs and let pending filters settle.
3. The [request client](../../public/js/api.js) sends the language and write context. [Routes](../../server/routes.mjs) check the session, owner and inputs before calling domain modules. The server resolves language per request. Validation errors retain keys and parameters until response formatting.
4. The [database layer](../../server/db.mjs) supports SQLite, Neon and libSQL. Related writes use transactions or atomic batches. Conflicts return 409. The [summary](../../server/summary.mjs) builds views and [review](../../server/review.mjs) aggregates business events by their stored types.
5. [Sync](../../public/js/sync.js) checks revisions in the foreground. The [service worker](../../public/sw.js) caches allowlisted static resources. See [clients](clients.md) for device permission boundaries.

When views disagree, compare service, owner, ledger day and revision before checking [records](data-model.md) and [API](api.md) responses. Keep real ledger data out of issue reports.
