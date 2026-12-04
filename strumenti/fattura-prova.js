// Prova di fattura elettronica (4 dic 2026): dati JSON → XML FatturaPA, SENZA invio.
//   node strumenti/fattura-prova.js prove-fatture/jma-2026-11.json
// Scrive l'XML accanto al JSON col nome che vuole lo SDI e stampa totali e avvisi.
const fs = require('fs'), path = require('path');
const { xmlFatturaPA, nomeFileFatturaPA } = require(path.resolve(__dirname, '../domain/fatturapa.js'));
const src = process.argv[2];
if (!src) { console.log('Uso: node strumenti/fattura-prova.js <dati.json>'); process.exit(1); }
const f = JSON.parse(fs.readFileSync(src, 'utf8'));
const r = xmlFatturaPA(f);
const out = path.join(path.dirname(src), nomeFileFatturaPA(f.cedente.piva, f.progressivo || '00001'));
fs.writeFileSync(out, r.xml, 'utf8');
console.log('Scritto ' + out);
console.log('Imponibile ' + r.imponibile.toFixed(2) + ' · IVA ' + r.imposta.toFixed(2) + ' · Totale ' + r.totale.toFixed(2));
r.avvisi.forEach(a => console.log('  ⚠ ' + a));
