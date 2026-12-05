// Railway containers have no system fonts, so SVG->PNG cards (format=png) would show empty boxes.
// This points fontconfig at fonts shipped in node_modules: DejaVu Sans (Latin, Cyrillic, Greek, basic Arabic)
// and Noto Naskh Arabic (full Arabic + Urdu letters).
// It must run before sharp is first used.
const fs = require('fs');
const os = require('os');
const path = require('path');
try {
  const dir = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
  const dirs = [dir];
  try { const n = path.dirname(require.resolve('@expo-google-fonts/noto-naskh-arabic/package.json')); dirs.push(path.join(n, '400Regular'), path.join(n, '700Bold')); } catch {}
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-'));
  const conf = path.join(tmp, 'fonts.conf');
  fs.writeFileSync(conf, `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  ${process.env.FONTS_ONLY_BUNDLED === '1' ? '' : '<include ignore_missing="yes">/etc/fonts/fonts.conf</include>'}
  ${dirs.map(d => `<dir>${d}</dir>`).join('\n  ')}
  <cachedir>${path.join(tmp, 'cache')}</cachedir>
  <alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>
  <alias><family>cursive</family><prefer><family>DejaVu Sans</family></prefer></alias>
</fontconfig>
`);
  process.env.FONTCONFIG_FILE = conf;
} catch (e) { console.warn('Bundled fonts not set up:', e.message); }
