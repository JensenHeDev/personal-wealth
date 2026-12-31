[简体中文](../zh-CN/development.md) | **English** · [Home](../../README.en.md) · [Guide](guide.md)

# Development and verification

Use Node.js 22.5+ with `node:sqlite` available, preferably a current 22.x maintenance release. Start in the repository root. Tests use an [isolated environment](../../tests/isolated-env.mjs), in-memory databases, loopback HTTP and simulated quotes.

```sh
npm ci
npm run build:ui
npm run check:ui
npm test
node --no-warnings --test tests/parallel/*.test.mjs
node scripts/check-source.mjs
node tests/pwa-assets.mjs
git diff --check
```

Keep the generated module and Vue license after editing Vue. For static assets, check `STATIC_PATHS` in the [service worker](../../public/sw.js), copy the digest output into `REVISION` and rerun tests. Pair both translations under a semantic key with identical placeholders. Check 320 px layouts, keyboard focus, screen reader labels, privacy masking and edits across tabs.

## Windows x64

Use an interactive Windows session with 7-Zip on PATH. Packages go to `desktop/dist/`. Verification compares the installer and portable payloads, source files and ASAR contents, then writes checksums. Build from a clean checkout and inspect `public/`, `server/` and desktop assets. For releases follow the [release procedure](../../README.en.md#release-windows-x64).

```sh
npm --prefix desktop ci
npm --prefix desktop run test:ui
npm --prefix desktop run build:win
node desktop/verify-release.mjs
```

## Android

Point `JAVA_HOME` at JDK 21 and `ANDROID_HOME` at an SDK with API 35 and Build Tools. Run `add:android` only when creating the project. Skip it for an existing project. To use a custom service, set `APP_SERVER_URL` to its public HTTPS address before syncing. This value ships in the APK. Omit credentials, queries and fragments.

```sh
npm --prefix mobile ci
npm --prefix mobile run add:android
npm --prefix mobile run sync
npm --prefix mobile run check:build -- --require-android
```

In `mobile/android/` run `./gradlew :app:assembleDebug` or `.\gradlew.bat :app:assembleDebug` in Windows PowerShell. The result is `app/build/outputs/apk/debug/app-debug.apk`. The [Android workflow](https://github.com/JensenHeDev/personal-wealth/actions/workflows/build-android.yml) retains debug artifacts for 30 days. These are not signed for store distribution.

With dependencies for both clients available, return to the root and run `npm run test:platform -- --offline-build --require-android`. It builds a desktop directory and checks Android prerequisites. Compile the APK separately. See [contributing](../../CONTRIBUTING.en.md).
