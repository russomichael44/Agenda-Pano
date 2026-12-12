// Copie l'interface construite (../www, produite par « npm run build » à la racine) dans l'appli Windows.
const fs = require('fs'), path = require('path');
const src = path.join(__dirname, '..', 'www'), dst = path.join(__dirname, 'www');
if (!fs.existsSync(path.join(src, 'app.js'))) { console.error('Lance d\'abord « npm run build » à la racine du dépôt.'); process.exit(1); }
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
console.log('Interface copiée dans desktop/www');
