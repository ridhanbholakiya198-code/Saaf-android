
const fs = require('fs'), path = require('path');
const mf = path.join(__dirname, '..', 'android/app/src/main/AndroidManifest.xml');
let m = fs.readFileSync(mf, 'utf8');
for (const p of ['android.permission.CAMERA', 'android.permission.INTERNET'])
  if (!m.includes(p)) m = m.replace('<application', `<uses-permission android:name="${p}" />\n    <application`);
if (!m.includes('com.google.mlkit.vision.DEPENDENCIES'))
  m = m.replace('</application>', '    <meta-data android:name="com.google.mlkit.vision.DEPENDENCIES" android:value="barcode_ui" />\n    </application>');
fs.writeFileSync(mf, m);
console.log('AndroidManifest patched.');
