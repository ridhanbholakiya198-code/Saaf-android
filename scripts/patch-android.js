const fs = require('fs'), path = require('path');
const mf = path.join(__dirname, '..', 'android/app/src/main/AndroidManifest.xml');
let m = fs.readFileSync(mf, 'utf8');

const perms = [
  '<uses-permission android:name="android.permission.CAMERA" />',
  '<uses-permission android:name="android.permission.INTERNET" />',
  '<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />'
];
for (const p of perms) {
  const name = p.match(/android:name="([^"]+)"/)[1];
  if (!m.includes(name)) m = m.replace('<application', `${p}\n    <application`);
}

if (!m.includes('android.media.action.IMAGE_CAPTURE')) {
  const queries = `    <queries>
        <intent>
            <action android:name="android.media.action.IMAGE_CAPTURE" />
        </intent>
        <intent>
            <action android:name="android.intent.action.PICK" />
            <data android:mimeType="image/*" />
        </intent>
    </queries>\n    <application`;
  m = m.replace('<application', queries);
}

if (!m.includes('com.google.mlkit.vision.DEPENDENCIES'))
  m = m.replace('</application>', '    <meta-data android:name="com.google.mlkit.vision.DEPENDENCIES" android:value="barcode_ui" />\n    </application>');

fs.writeFileSync(mf, m);
console.log('AndroidManifest patched.');

// Keep only arm64 native libs (smaller APK)
const gf = path.join(__dirname, '..', 'android/app/build.gradle');
let g = fs.readFileSync(gf, 'utf8');
if (!g.includes('abiFilters'))
  g = g.replace(/defaultConfig\s*\{/, 'defaultConfig {\n        ndk { abiFilters "arm64-v8a" }');
fs.writeFileSync(gf, g);
console.log('ABI filter added (arm64-v8a).');


// Release signing: Codemagic injects CM_KEYSTORE_PATH / CM_KEYSTORE_PASSWORD / CM_KEY_ALIAS / CM_KEY_PASSWORD
// when the workflow uses android_signing. Without them (local builds) the release APK stays unsigned.
g = fs.readFileSync(gf, 'utf8');
if (!g.includes('CM_KEYSTORE_PATH')) {
  const signing = `signingConfigs {
        release {
            if (System.getenv("CM_KEYSTORE_PATH")) {
                storeFile file(System.getenv("CM_KEYSTORE_PATH"))
                storePassword System.getenv("CM_KEYSTORE_PASSWORD")
                keyAlias System.getenv("CM_KEY_ALIAS")
                keyPassword System.getenv("CM_KEY_PASSWORD")
            }
        }
    }
    `;
  const bt = g.search(/buildTypes\s*\{/);
  if (bt >= 0) {
    const head = g.slice(0, bt), tail = g.slice(bt);
    const tail2 = tail.replace(/release\s*\{/, 'release {\n            if (System.getenv("CM_KEYSTORE_PATH")) { signingConfig signingConfigs.release }');
    g = head + signing + tail2;
    fs.writeFileSync(gf, g);
    console.log('Release signing config added.');
  } else console.log('WARNING: buildTypes not found; release signing not added.');
}


// App version comes from version.json (same file the app reads from GitHub to detect updates).
try {
  const vj = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'version.json'), 'utf8'));
  g = fs.readFileSync(gf, 'utf8');
  g = g.replace(/versionCode\s*=?\s*\d+/, 'versionCode ' + Number(vj.versionCode));
  g = g.replace(/versionName\s*=?\s*"[^"]*"/, 'versionName "' + String(vj.versionName) + '"');
  fs.writeFileSync(gf, g);
  console.log('Version set: ' + vj.versionName + ' (' + vj.versionCode + ')');
} catch (e) { console.log('WARNING: could not apply version.json - ' + e.message); }

// SAAF app icon (logo) -> all mipmap densities
const icSrc = path.join(__dirname, 'icons'), resDir = path.join(__dirname, '..', 'android/app/src/main/res');
if (fs.existsSync(icSrc)) {
  for (const d of fs.readdirSync(icSrc)) {
    const to = path.join(resDir, d); fs.mkdirSync(to, { recursive: true });
    for (const f of fs.readdirSync(path.join(icSrc, d))) fs.copyFileSync(path.join(icSrc, d, f), path.join(to, f));
  }
  const bg = path.join(resDir, 'values/ic_launcher_background.xml');
  if (fs.existsSync(bg)) fs.writeFileSync(bg, '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#FFFFFF</color>\n</resources>\n');
  console.log('App icon installed.');
}
