// CONFRONTO FATTURE: Alnus contro gestionale (4 dic 2026).
// Nico ha esportato da Alnus le fatture di novembre RIGA PER RIGA (Excel). Qui si
// rifanno le fatture del mese col motore del gestionale (`fattureDaDdt`, la stessa
// funzione della finestra «🧾 Fatture fac simile") e si mettono accanto:
//   per cliente: imponibile, IVA, bolle;  per riga: bolla + nostro ordine/riga.
// Sola lettura. Legge come ai@ (le uscite da magazzino sono tabelle admin: col
// kiosk tornerebbero [] in silenzio).
//   node strumenti/confronta-fatture-alnus.js . "C:/.../Fatture novembre.xlsx" 2026-11 [uscita.txt]
const https = require('https'), fs = require('fs'), path = require('path');
const G = path.resolve(process.argv[2] || '.'), XLSX_PATH = process.argv[3], MESE = process.argv[4], OUT = process.argv[5];
if (!XLSX_PATH || !/^\d{4}-\d{2}$/.test(MESE || '')) { console.log('Uso: node strumenti/confronta-fatture-alnus.js . <fatture.xlsx> AAAA-MM [uscita.txt]'); process.exit(1); }
const XLSX = require(path.join(G, 'strumenti/test/xlsx.full.min.js'));
const F = require(path.join(G, 'domain/fatturapa.js'));
const db = fs.readFileSync(G + '/core/db.js', 'utf8');
const URL = db.match(/SUPABASE_URL\s*=\s*"([^"]+)"/)[1];
const KEY = db.match(/SUPABASE_ANON_KEY\s*=\s*"([^"]+)"/)[1];
const EMAIL = 'ai@cablotec.local';
const PASS = require('./credenziali').leggiCredenziali(EMAIL, { radice: G }).password;
const host = URL.replace('https://', '');
const req = (p, m, b, t) => new Promise((res, rej) => {
  const d = b ? JSON.stringify(b) : null;
  const r = https.request({ host, path: p, method: m, headers: Object.assign({
    apikey: KEY, Authorization: 'Bearer ' + (t || KEY), 'Content-Type': 'application/json',
  }, d ? { 'Content-Length': Buffer.byteLength(d) } : {}) }, resp => {
    let s = ''; resp.on('data', c => s += c);
    resp.on('end', () => { try { res(JSON.parse(s)); } catch (e) { res(s); } });
  });
  r.on('error', rej); if (d) r.write(d); r.end();
});
const tutte = async (tab, tok, filtro) => {
  const o = [];
  for (let f = 0; ; f += 1000) {
    const p = await req('/rest/v1/' + tab + '?select=*' + (filtro || '') + '&limit=1000&offset=' + f, 'GET', null, tok);
    if (!Array.isArray(p)) throw new Error(tab + ': ' + JSON.stringify(p).slice(0, 200));
    if (!p.length) break;
    o.push(...p); if (p.length < 1000) break;
  }
  return o;
};
const eur = n => (Math.round(n * 100) / 100).toFixed(2).replace('.', ',');
const norm = s => String(s == null ? '' : s).trim().toUpperCase();

// ── Alnus: le righe dell'Excel ──
function leggiAlnus() {
  const wb = XLSX.read(fs.readFileSync(XLSX_PATH), { type: 'buffer', cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const righe = XLSX.utils.sheet_to_json(ws, { defval: null, raw: true });
  const k = (r, nome) => { const c = Object.keys(r).find(x => x.trim() === nome); return c ? r[c] : null; };
  return righe.filter(r => k(r, 'Nr. Prebol.') != null).map(r => {
    const szOr = k(r, 'Sz Or'), nOr = k(r, 'Numero Ordine'), eOr = k(r, 'Eser Ord.');
    return {
      cliente: String(k(r, 'Ragione Sociale') || '').trim(), piva: String(k(r, 'Partita IVA') || '').trim(),
      fattura: k(r, 'Nr. Prot.'), bolla: String(k(r, 'Numero Bolla') || '').trim(),
      ordine: szOr && nOr ? eOr + '/' + String(szOr).trim() + '/' + String(nOr).padStart(5, '0') : '',
      pos: k(r, 'Riga Ord.') != null ? String(k(r, 'Riga Ord.')).padStart(4, '0') : '',
      codice: String(k(r, 'Codice Articolo') || '').trim(), descrizione: String(k(r, 'Descrizione Articolo') || '').trim(),
      qta: Number(k(r, 'Qty da sped. UM interna')) || 0, prezzo: Number(k(r, 'Prezzo Netto Riga')) || 0,
      prezzoLordo: Number(k(r, 'Prezzo Lordo Unitario')) || 0, sconto: k(r, 'Sconto'),
      imponibile: Number(k(r, 'Imponibile Totale Riga')) || 0, imposta: Number(k(r, 'Imposta Totale Riga')) || 0,
      iva: String(k(r, 'Cod IVA') == null ? '' : k(r, 'Cod IVA')).trim(), pagamento: String(k(r, 'Descrizione Pagamento') || '').trim(),
    };
  });
}

(async () => {
  const alnus = leggiAlnus();
  const auth = await req('/auth/v1/token?grant_type=password', 'POST', { email: EMAIL, password: PASS });
  const tok = auth.access_token;
  if (!tok) throw new Error('accesso non riuscito');
  const dati = {
    aziende: await tutte('aziende', tok), articoli: await tutte('articoli', tok),
    operazioni: await tutte('operazioni', tok), spedizioni: await tutte('spedizioni', tok),
    movimenti: await tutte('movimenti_magazzino', tok, '&documento_tipo=eq.USCITA'),
  };
  const nostre = F.fattureDaDdt(dati, MESE);
  const L = [];
  const p = s => L.push(s);
  p('CONFRONTO FATTURE ' + MESE + ' — Alnus (' + alnus.length + ' righe) contro gestionale');
  p('Chiave di riga: bolla + nostro ordine/riga (senza ordine: bolla + codice).');
  // Per cliente (partita IVA, poi nome)
  const chiaveCli = (piva, nome) => norm(piva).replace(/^IT/, '') || norm(nome);
  const clienti = new Map();
  alnus.forEach(r => {
    const k = chiaveCli(r.piva, r.cliente);
    if (!clienti.has(k)) clienti.set(k, { nome: r.cliente, alnus: [], nostra: null });
    clienti.get(k).alnus.push(r);
  });
  nostre.forEach(f => {
    const c = f.cliente || {};
    const k = chiaveCli(c.p_iva, c.nome);
    if (!clienti.has(k)) clienti.set(k, { nome: c.nome || '?', alnus: [], nostra: null });
    clienti.get(k).nostra = f;
  });
  const sintesi = [];
  [...clienti.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'it')).forEach(c => {
    const a = c.alnus, n = c.nostra ? c.nostra.righe : [];
    const impA = a.reduce((s, r) => s + r.imponibile, 0), ivaA = a.reduce((s, r) => s + r.imposta, 0);
    const impN = n.reduce((s, r) => s + Math.round(r.quantita * (r.prezzo || 0) * 100) / 100, 0);
    const xN = c.nostra ? F.xmlFatturaPA(F.datiXmlFattura(c.nostra)) : null;
    const fzN = c.nostra && c.nostra.cliente ? (c.nostra.cliente.fatturazione || {}) : {};
    const pagN = fzN.pagamento ? F.descrPagamento(fzN.pagamento) + ' → ' + F.fpaScadenza(c.nostra.data, fzN.pagamento.giorni, fzN.pagamento.fine_mese) : 'non in anagrafica';
    const codiciIva = [...new Set(a.map(r => r.iva))].join(',');
    const fatt = [...new Set(a.map(r => r.fattura))].join(', ');
    p('\n══ ' + c.nome + (fatt ? '  (Alnus fatt. ' + fatt + ')' : '  (NON fatturato da Alnus)'));
    p('   imponibile Alnus ' + eur(impA) + ' · gestionale ' + eur(impN) + ' · differenza ' + eur(impN - impA)
      + (a.length ? '   | IVA Alnus ' + codiciIva + ' (' + eur(ivaA) + ')' : '')
      + (xN ? ' · gestionale ' + (fzN.iva || '22?') + ' (' + eur(xN.imposta) + ')' : ''));
    p('   pagamento Alnus ' + ([...new Set(a.map(r => r.pagamento))].join(', ') || '—') + ' · gestionale ' + pagN);
    const usate = new Set();
    const chiaveN = (r) => r.ddt.numero + '|' + (r.ordineNostro ? r.ordineNostro.replace(/\/(\d+)$/, '|$1') : '|' + norm(r.codice));
    const chiaveA = (r) => r.bolla + '|' + (r.ordine ? r.ordine + '|' + r.pos : '|' + norm(r.codice));
    const mapN = new Map();
    n.forEach((r, i) => { const k = chiaveN(r); if (!mapN.has(k)) mapN.set(k, []); mapN.get(k).push(i); });
    let uguali = 0;
    const soloA = [], diverse = [];
    a.forEach(r => {
      const lista = (mapN.get(chiaveA(r)) || []).filter(i => !usate.has(i));
      if (!lista.length) return soloA.push(r);
      const i = lista[0]; usate.add(i);
      const x = n[i];
      const dif = [];
      if (Math.abs(x.quantita - r.qta) > 1e-9) dif.push('q.tà ' + r.qta + ' → ' + x.quantita);
      if (x.prezzo == null) dif.push('prezzo ' + r.prezzo + ' → MANCANTE');
      else if (Math.abs(x.prezzo - r.prezzo) > 1e-6) dif.push('prezzo ' + r.prezzo + ' → ' + x.prezzo);
      if (r.sconto) dif.push('Alnus sconto ' + r.sconto + ' (lordo ' + r.prezzoLordo + ')');
      if (dif.length) diverse.push('   ≠ bolla ' + r.bolla + ' ' + (r.ordine ? r.ordine + '/' + r.pos : r.codice) + ' ' + r.codice + ': ' + dif.join(' · '));
      else uguali++;
    });
    const soloN = n.filter((r, i) => !usate.has(i));
    p('   righe: ' + uguali + ' uguali · ' + diverse.length + ' diverse · ' + soloA.length + ' solo in Alnus · ' + soloN.length + ' solo nel gestionale');
    diverse.forEach(s => p(s));
    if (soloA.length) {
      const perBolla = new Map();
      soloA.forEach(r => { if (!perBolla.has(r.bolla)) perBolla.set(r.bolla, []); perBolla.get(r.bolla).push(r); });
      perBolla.forEach((rr, b) => {
        const inDb = dati.spedizioni.some(s => String(s.ddt || '').trim() === b && String(s.data || '').startsWith(MESE.slice(0, 4)));
        p('   ← solo Alnus, bolla ' + b + (inDb ? '' : ' (bolla NON nel gestionale)') + ': ' + rr.length + ' righe, ' + eur(rr.reduce((s, r) => s + r.imponibile, 0))
          + ' — ' + rr.slice(0, 4).map(r => (r.ordine ? r.ordine + '/' + r.pos + ' ' : '') + r.codice + ' ×' + r.qta).join('; ') + (rr.length > 4 ? '; …' : ''));
      });
    }
    soloN.forEach(r => p('   → solo gestionale: DDT ' + r.ddt.numero + ' del ' + r.ddt.data + ' ' + (r.ordineNostro || '') + ' ' + r.codice + ' ×' + r.quantita
      + (r.prezzo == null ? ' (senza prezzo)' : ' a ' + r.prezzo)));
    sintesi.push({ nome: c.nome, impA, impN, uguali, diverse: diverse.length, soloA: soloA.length, soloN: soloN.length, iva: codiciIva });
  });
  p('\n\nSINTESI');
  sintesi.forEach(s => p((s.impA && Math.abs(s.impA - s.impN) < 0.005 && !s.diverse && !s.soloA && !s.soloN ? '✓ ' : '✗ ')
    + s.nome.padEnd(36) + ' Alnus ' + eur(s.impA).padStart(10) + '  gest. ' + eur(s.impN).padStart(10)
    + '  [=' + s.uguali + ' ≠' + s.diverse + ' A' + s.soloA + ' G' + s.soloN + ']' + (s.iva ? ' IVA ' + s.iva : '')));
  const testo = L.join('\n');
  if (OUT) fs.writeFileSync(OUT, testo, 'utf8');
  console.log(testo);
})().catch(e => { console.error('ERRORE: ' + (e.message || e)); process.exit(1); });
