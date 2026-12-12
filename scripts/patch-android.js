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
