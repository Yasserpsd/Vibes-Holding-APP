// M365-1: the 11-character «app signature hash» Meta's WhatsApp autofill template lists under `supported_apps`
// (Google's SMS-Retriever hash): the first 11 characters of Base64(SHA-256("<package> <certificate as lowercase hex>")).
// It depends on the package name AND the signing certificate, so every (package, key) pair has its own.
//
//   node scripts/wa-signature-hash.mjs <package> <certificate.der | certificate.pem> [more certificates…]
//
// Where a certificate comes from (public data, no secret in any of them):
// - Play App Signing key:  Play Console → Test and release → App integrity → App signing → «Download certificate»
//                          (deployment_cert.der). After a key upgrade the previous key still signs older installs.
// - Upload key (EAS):      the same page, «Upload key certificate» (upload_cert.der).
// - Any APK:               <sdk>/build-tools/<v>/apksigner verify --print-certs-pem app.apk
// - Any AAB:               keytool -printcert -jarfile app.aab -rfc
// - A local keystore:      keytool -exportcert -rfc -alias <alias> -keystore <file>
//
// The app prints the same value for its own install (`ClubWaOtp.signatureHashes()`), and the server logs each new one
// it is sent («an app signature hash seen for the first time»): use either to check a template against real phones.
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [pkg, ...files] = process.argv.slice(2);
if (!pkg || files.length === 0 || !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)) {
  console.error('usage: node scripts/wa-signature-hash.mjs <package> <certificate.der|.pem> [...]');
  process.exit(1);
}

function signatureHash(packageName, der) {
  return createHash('sha256').update(`${packageName} ${der.toString('hex')}`, 'utf8').digest().subarray(0, 9).toString('base64').slice(0, 11);
}

for (const file of files) {
  const bytes = readFileSync(file);
  const text = bytes.toString('latin1');
  // One file may hold several PEM certificates (apksigner prints one per signer).
  const blocks = text.includes('-----BEGIN CERTIFICATE-----') ? text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [] : [bytes];
  for (const block of blocks) {
    const certificate = new X509Certificate(block);
    const sha256 = createHash('sha256').update(certificate.raw).digest('hex').toUpperCase().match(/../g).join(':');
    console.log(`${signatureHash(pkg, certificate.raw)}  ${pkg}  ${file}\n  SHA-256 ${sha256}\n  ${certificate.subject.replace(/\n/g, ', ')}`);
  }
}
