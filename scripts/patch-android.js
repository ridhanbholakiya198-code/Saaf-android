// Run after `npx cap add android`: copies native Java, adds permissions, ML Kit OCR dependency.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const javaDir = path.join(root, 'android/app/src/main/java/com/saaf/app');
fs.mkdirSync(javaDir, { recursive: true });
for (const f of ['MainActivity.java', 'SaafOcrPlugin.java'])
  fs.copyFileSync(path.join(root, 'native', f), path.join(javaDir, f));

const mf = path.join(root, 'android/app/src/main/AndroidManifest.xml');
let m = fs.readFileSync(mf, 'utf8');
const perms = ['android.permission.CAMERA', 'android.permission.INTERNET'];
for (const p of perms)
  if (!m.includes(p)) m = m.replace('<application', `<uses-permission android:name="${p}" />\n    <application`);
if (!m.includes('com.google.mlkit.vision.DEPENDENCIES'))
  m = m.replace('</application>', '    <meta-data android:name="com.google.mlkit.vision.DEPENDENCIES" android:value="barcode_ui" />\n    </application>');
fs.writeFileSync(mf, m);

const gf = path.join(root, 'android/app/build.gradle');
let b = fs.readFileSync(gf, 'utf8');
if (!b.includes('mlkit:text-recognition'))
  b = b.replace(/dependencies \{/, "dependencies {\n    implementation 'com.google.mlkit:text-recognition:16.0.0'");
fs.writeFileSync(gf, b);
console.log('Android project patched.');
