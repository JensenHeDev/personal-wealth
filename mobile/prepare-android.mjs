import { copyFileSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// Capacitor regenerates an ignored project. Keep CI and local builds identical.
const root = fileURLToPath(new URL("./", import.meta.url));
const app = join(root, "android/app");
const main = join(app, "src/main");
const native = join(main, "java/com/personalledger/app");
const read = path => readFileSync(path, "utf8");
const { version } = JSON.parse(read(join(root, "package.json")));
const [major, minor, patch] = version.split(".").map(Number);
if (!/^\d+\.\d+\.\d+$/.test(version) || minor >= 100 || patch >= 100) throw Error("请核对 Android 版本号");
const code = major * 10000 + minor * 100 + patch;
const gradle = join(app, "build.gradle");
const manifest = join(main, "AndroidManifest.xml");
const activity = join(native, "MainActivity.java");
const template = read(activity).trim();
const source = read(join(root, "android-src/MainActivity.java")).trim();
if (template !== source && !/public class MainActivity extends BridgeActivity\s*\{\s*\}\s*$/.test(template)) {
  throw Error("生成工程的 MainActivity 有自定义逻辑，请手动合入 LedgerShell 注册");
}
let build = read(gradle);
if (!build.includes('namespace "com.personalledger.app"') || !/versionCode \d+/.test(build) ||
    !/versionName "[^"]+"/.test(build) || !build.includes("dependencies {")) throw Error("请核对 Capacitor 工程模板");
build = build.replace(/versionCode \d+/, "versionCode " + code).replace(/versionName "[^"]+"/, 'versionName "' + version + '"');
if (!build.includes("androidx.webkit:webkit:")) {
  build = build.replace("dependencies {", 'dependencies {\n    implementation "androidx.webkit:webkit:$androidxWebkitVersion"');
}
const xml = read(manifest);
if (!xml.includes("</manifest>")) throw Error("Android 清单不完整");
if (!xml.includes("android.permission.POST_NOTIFICATIONS")) {
  writeFileSync(manifest, xml.replace("</manifest>", '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n</manifest>'));
}
writeFileSync(gradle, build);
for (const name of ["MainActivity", "LedgerActions", "LedgerDocuments", "LedgerPolicy", "LedgerShell", "LedgerWindow"]) {
  copyFileSync(join(root, "android-src", name + ".java"), join(native, name + ".java"));
}
for (const locale of ["values", "values-zh"]) {
  const dir = join(main, "res", locale);
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(root, "android-src", locale, "ledger.xml"), join(dir, "ledger.xml"));
}
for (const folder of readdirSync(join(main, "res")).filter(name => /^mipmap-\w+dpi$/.test(name))) {
  for (const icon of ["ic_launcher", "ic_launcher_round", "ic_launcher_foreground"]) {
    copyFileSync(join(root, "../public/icons", icon.endsWith("foreground") ? "maskable-512.png" : "icon-512.png"),
      join(main, "res", folder, icon + ".png"));
  }
}
console.log("Android", version, "原生连接页、版本和图标已同步");
