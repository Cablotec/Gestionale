/* ═══════════════════════════════════════════════════════════════════
   DOMAIN/FATTURAPA.JS — XML della fattura elettronica (FPR12, privati)

   Nato il 4 dic 2026 per la PROVA con JMA: il gestionale scrive l'XML,
   si controlla col validatore dell'Agenzia e si confronta con la fattura
   che Alnus emette per gli stessi DDT. NIENTE invio: l'XML caricato su
   ARXivar e' una fattura EMESSA (si storna solo con nota di credito).

   Niente DOM, niente Supabase: riceve un oggetto gia' pronto e restituisce
   { xml, imponibile, imposta, totale, avvisi }. Gli importi si fanno in
   CENTESIMI interi (niente 0,1+0,2) e l'IVA si calcola per aliquota sul
   totale delle righe, come vuole il riepilogo (DatiRiepilogo).

   Formato: specifiche FatturaPA 1.2.x, ordine degli elementi come l'XSD.
   Caratteri: solo latino-1 (le virgolette tipografiche diventano dritte).
   ═══════════════════════════════════════════════════════════════════ */

// Testo per l'XML: latino-1, escape, lunghezza massima del campo.
function fpaTesto(s, max) {
  let t = String(s == null ? '' : s)
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/€/g, 'EUR')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (max && t.length > max) t = t.slice(0, max);
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Centesimi interi da un numero in euro.
const fpaCent = n => Math.round(Number(n) * 100);
const fpaEuro2 = c => (c < 0 ? '-' : '') + (Math.abs(c) / 100).toFixed(2);

// Prezzo unitario / quantita': almeno 2 decimali, al massimo 8, senza zeri in coda oltre i 2.
function fpaDec(n, min, max) {
  let s = Number(n).toFixed(max);
  while (s.split('.')[1].length > min && s.endsWith('0')) s = s.slice(0, -1);
  return s;
}

// P.IVA "IT03272231204" → { paese: 'IT', codice: '03272231204' }
function fpaIdFiscale(piva) {
  const p = String(piva || '').replace(/\s/g, '').toUpperCase();
  const m = p.match(/^([A-Z]{2})?(.+)$/);
  return { paese: (m && m[1]) || 'IT', codice: m ? m[2] : '' };
}

function fpaSede(s) {
  return '<Sede>'
    + '<Indirizzo>' + fpaTesto(s.via, 60) + '</Indirizzo>'
    + '<CAP>' + fpaTesto(s.cap, 5) + '</CAP>'
    + '<Comune>' + fpaTesto(s.citta, 60) + '</Comune>'
    + (s.provincia ? '<Provincia>' + fpaTesto(String(s.provincia).toUpperCase(), 2) + '</Provincia>' : '')
    + '<Nazione>' + (s.nazione || 'IT') + '</Nazione>'
    + '</Sede>';
}

// Numeri di riga raggruppati per chiave (ordine cliente, DDT), nell'ordine di comparsa.
function fpaGruppi(righe, chiave) {
  const m = new Map();
  righe.forEach((r, i) => {
    const k = chiave(r);
    if (!k) return;
    if (!m.has(k)) m.set(k, { r, linee: [] });
    m.get(k).linee.push(i + 1);
  });
  return [...m.values()];
}

/*
  f = {
    tipo: 'TD24' (differita, default) | 'TD01',
    numero, data (YYYY-MM-DD), progressivo (max 10, univoco per invio),
    cedente:      { piva, cf, nome, via, cap, citta, provincia, regime: 'RF01' },
    cessionario:  { piva, cf, nome, via, cap, citta, provincia, codiceDestinatario, pec },
    causale,      // facoltativa, testo libero
    righe: [{ codice, descrizione, quantita, um, prezzo, aliquota: 22,
              natura, ordineCliente, ddt: { numero, data } }],
    pagamento:    { condizioni: 'TP02', modalita: 'MP05', scadenza, iban }   // facoltativo
  }
*/
function xmlFatturaPA(f) {
  const avvisi = [];
  const ced = f.cedente, ces = f.cessionario;
  const idCed = fpaIdFiscale(ced.piva), idCes = fpaIdFiscale(ces.piva);
  const tipo = f.tipo || 'TD24';

  let codDest = String(ces.codiceDestinatario || '').trim().toUpperCase();
  if (!codDest && ces.pec) codDest = '0000000';
  if (!codDest) { codDest = '0000000'; avvisi.push('Codice destinatario del cliente mancante: messo 0000000 (la fattura andrebbe nel cassetto fiscale).'); }
  if (!/^[A-Z0-9]{7}$/.test(codDest)) avvisi.push('Codice destinatario «' + codDest + '» non e\' di 7 caratteri.');
  if (!f.righe || !f.righe.length) throw new Error('Fattura senza righe');
  if (!ces.via || !/^\d{5}$/.test(String(ces.cap || '')) || !ces.citta) avvisi.push('Indirizzo del cliente incompleto (via, CAP, città): lo SDI la scarterebbe.');
  if (tipo === 'TD24' && f.righe.some(r => !r.ddt || !r.ddt.numero)) avvisi.push('Fattura differita con righe senza DDT.');

  // Righe e riepilogo per aliquota (+ natura per le esenti)
  const riep = new Map();
  const linee = f.righe.map((r, i) => {
    const q = Number(r.quantita), p = Number(r.prezzo);
    if (!(q > 0)) avvisi.push('Riga ' + (i + 1) + ': quantita\' non valida.');
    if (!(p >= 0) || r.prezzo == null) avvisi.push('Riga ' + (i + 1) + ': prezzo mancante.');
    const totC = Math.round(q * p * 100);           // PrezzoTotale = q × prezzo, a 2 decimali
    const aliq = Number(r.aliquota == null ? 22 : r.aliquota);
    if (aliq === 0 && !r.natura) avvisi.push('Riga ' + (i + 1) + ': aliquota 0 senza Natura.');
    const k = aliq.toFixed(2) + '|' + (aliq === 0 ? (r.natura || '') : '');
    if (!riep.has(k)) riep.set(k, { aliq, natura: aliq === 0 ? r.natura : null, imp: 0 });
    riep.get(k).imp += totC;
    return '<DettaglioLinee>'
      + '<NumeroLinea>' + (i + 1) + '</NumeroLinea>'
      + (r.codice ? '<CodiceArticolo><CodiceTipo>INTERNO</CodiceTipo><CodiceValore>' + fpaTesto(r.codice, 35) + '</CodiceValore></CodiceArticolo>' : '')
      + '<Descrizione>' + fpaTesto(r.descrizione || r.codice || '-', 1000) + '</Descrizione>'
      + '<Quantita>' + fpaDec(q, 2, 8) + '</Quantita>'
      + (r.um ? '<UnitaMisura>' + fpaTesto(r.um, 10) + '</UnitaMisura>' : '')
      + '<PrezzoUnitario>' + fpaDec(p, 2, 8) + '</PrezzoUnitario>'
      + '<PrezzoTotale>' + fpaEuro2(totC) + '</PrezzoTotale>'
      + '<AliquotaIVA>' + aliq.toFixed(2) + '</AliquotaIVA>'
      + (aliq === 0 && r.natura ? '<Natura>' + fpaTesto(r.natura, 4) + '</Natura>' : '')
      + (r.altriDati || []).map(d => '<AltriDatiGestionali><TipoDato>' + fpaTesto(d.tipo, 10) + '</TipoDato>'
        + (d.testo ? '<RiferimentoTesto>' + fpaTesto(d.testo, 60) + '</RiferimentoTesto>' : '')
        + (d.data ? '<RiferimentoData>' + d.data + '</RiferimentoData>' : '') + '</AltriDatiGestionali>').join('')
      + '</DettaglioLinee>';
  });

  let imponibile = 0, imposta = 0;
  const riepXml = [...riep.values()].map(g => {
    const iva = Math.round(g.imp * g.aliq / 100);
    imponibile += g.imp; imposta += iva;
    return '<DatiRiepilogo>'
      + '<AliquotaIVA>' + g.aliq.toFixed(2) + '</AliquotaIVA>'
      + (g.natura ? '<Natura>' + fpaTesto(g.natura, 4) + '</Natura>' : '')
      + '<ImponibileImporto>' + fpaEuro2(g.imp) + '</ImponibileImporto>'
      + '<Imposta>' + fpaEuro2(iva) + '</Imposta>'
      + (g.aliq > 0 ? '<EsigibilitaIVA>' + (f.esigibilita || 'I') + '</EsigibilitaIVA>' : '')
      + '</DatiRiepilogo>';
  }).join('');
  const totale = imponibile + imposta;

  // Bollo: 2 euro sulle fatture con esenti oltre 77,47
  const esenti = [...riep.values()].filter(g => g.aliq === 0).reduce((s, g) => s + g.imp, 0);
  if (esenti > 7747 && !f.bollo) avvisi.push('Oltre 77,47 euro di righe esenti: serve il bollo virtuale.');
  const bollo = f.bollo ? '<DatiBollo><BolloVirtuale>SI</BolloVirtuale><ImportoBollo>' + fpaEuro2(fpaCent(f.bollo === true ? 2 : f.bollo)) + '</ImportoBollo></DatiBollo>' : '';

  const ordini = fpaGruppi(f.righe, r => r.ordineCliente ? String(r.ordineCliente).trim() : '')
    .map(g => '<DatiOrdineAcquisto>'
      + g.linee.map(n => '<RiferimentoNumeroLinea>' + n + '</RiferimentoNumeroLinea>').join('')
      + '<IdDocumento>' + fpaTesto(g.r.ordineCliente, 20) + '</IdDocumento>'
      + '</DatiOrdineAcquisto>').join('');
  const ddt = fpaGruppi(f.righe, r => r.ddt && r.ddt.numero ? r.ddt.numero + '|' + r.ddt.data : '')
    .map(g => '<DatiDDT>'
      + '<NumeroDDT>' + fpaTesto(g.r.ddt.numero, 20) + '</NumeroDDT>'
      + '<DataDDT>' + g.r.ddt.data + '</DataDDT>'
      + g.linee.map(n => '<RiferimentoNumeroLinea>' + n + '</RiferimentoNumeroLinea>').join('')
      + '</DatiDDT>').join('');

  // Causale: blocchi da 200 caratteri
  const causale = [];
  const ct = f.causale ? String(f.causale) : '';
  for (let i = 0; i < ct.length && causale.length < 10; i += 200) causale.push('<Causale>' + fpaTesto(ct.slice(i, i + 200), 200) + '</Causale>');

  let pag = '';
  if (f.pagamento) {
    const p = f.pagamento;
    pag = '<DatiPagamento>'
      + '<CondizioniPagamento>' + (p.condizioni || 'TP02') + '</CondizioniPagamento>'
      + '<DettaglioPagamento>'
      + '<ModalitaPagamento>' + (p.modalita || 'MP05') + '</ModalitaPagamento>'
      + (p.scadenza ? '<DataScadenzaPagamento>' + p.scadenza + '</DataScadenzaPagamento>' : '')
      + '<ImportoPagamento>' + fpaEuro2(totale) + '</ImportoPagamento>'
      + (p.iban ? '<IBAN>' + fpaTesto(String(p.iban).replace(/\s/g, ''), 34) + '</IBAN>' : '')
      + '</DettaglioPagamento></DatiPagamento>';
  }

  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<p:FatturaElettronica versione="FPR12" xmlns:ds="http://www.w3.org/2000/09/xmldsig#"'
    + ' xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2"'
    + ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + '<FatturaElettronicaHeader>'
    + '<DatiTrasmissione>'
    + '<IdTrasmittente><IdPaese>' + idCed.paese + '</IdPaese><IdCodice>' + fpaTesto(idCed.codice, 28) + '</IdCodice></IdTrasmittente>'
    + '<ProgressivoInvio>' + fpaTesto(f.progressivo || '00001', 10) + '</ProgressivoInvio>'
    + '<FormatoTrasmissione>FPR12</FormatoTrasmissione>'
    + '<CodiceDestinatario>' + codDest + '</CodiceDestinatario>'
    + (codDest === '0000000' && ces.pec ? '<PECDestinatario>' + fpaTesto(ces.pec, 256) + '</PECDestinatario>' : '')
    + '</DatiTrasmissione>'
    + '<CedentePrestatore><DatiAnagrafici>'
    + '<IdFiscaleIVA><IdPaese>' + idCed.paese + '</IdPaese><IdCodice>' + fpaTesto(idCed.codice, 28) + '</IdCodice></IdFiscaleIVA>'
    + (ced.cf ? '<CodiceFiscale>' + fpaTesto(ced.cf, 16) + '</CodiceFiscale>' : '')
    + '<Anagrafica><Denominazione>' + fpaTesto(ced.nome, 80) + '</Denominazione></Anagrafica>'
    + '<RegimeFiscale>' + (ced.regime || 'RF01') + '</RegimeFiscale>'
    + '</DatiAnagrafici>' + fpaSede(ced) + '</CedentePrestatore>'
    + '<CessionarioCommittente><DatiAnagrafici>'
    + '<IdFiscaleIVA><IdPaese>' + idCes.paese + '</IdPaese><IdCodice>' + fpaTesto(idCes.codice, 28) + '</IdCodice></IdFiscaleIVA>'
    + (ces.cf ? '<CodiceFiscale>' + fpaTesto(ces.cf, 16) + '</CodiceFiscale>' : '')
    + '<Anagrafica><Denominazione>' + fpaTesto(ces.nome, 80) + '</Denominazione></Anagrafica>'
    + '</DatiAnagrafici>' + fpaSede(ces) + '</CessionarioCommittente>'
    + '</FatturaElettronicaHeader>'
    + '<FatturaElettronicaBody>'
    + '<DatiGenerali>'
    + '<DatiGeneraliDocumento>'
    + '<TipoDocumento>' + tipo + '</TipoDocumento>'
    + '<Divisa>EUR</Divisa>'
    + '<Data>' + f.data + '</Data>'
    + '<Numero>' + fpaTesto(f.numero, 20) + '</Numero>'
    + bollo
    + '<ImportoTotaleDocumento>' + fpaEuro2(totale) + '</ImportoTotaleDocumento>'
    + causale.join('')
    + '</DatiGeneraliDocumento>'
    + ordini + ddt
    + '</DatiGenerali>'
    + '<DatiBeniServizi>' + linee.join('') + riepXml + '</DatiBeniServizi>'
    + pag
    + '</FatturaElettronicaBody>'
    + '</p:FatturaElettronica>\n';

  return { xml, imponibile: imponibile / 100, imposta: imposta / 100, totale: totale / 100, avvisi };
}

// Nome del file per lo SDI: IT + P.IVA del trasmittente + _ + progressivo (5 alfanumerici)
function nomeFileFatturaPA(pivaCedente, progressivo) {
  const id = fpaIdFiscale(pivaCedente);
  return id.paese + id.codice + '_' + String(progressivo).padStart(5, '0').slice(-5) + '.xml';
}

// ── LE FATTURE DEL MESE DAI DDT (4 dic, fac simile per il confronto con Alnus) ──
// Nico: "procedere come primo passo alla creazione automatica delle fatture, ovviamente
// senza numero e fac simile, per vedere se combaciano con quelle di Alnus".
// Una fattura differita (TD24) per CLIENTE e MESE, con tutti i DDT del mese:
//  · le spedizioni delle commesse (`spedizioni` con ddt e pezzi > 0), prezzo dalla
//    commessa (`operazioni.prezzo_unitario`), cliente = cliente della commessa;
//  · le vendite da magazzino senza commessa (`movimenti_magazzino` USCITA, causale
//    Vendita): non hanno prezzo, la riga c'e' ma «senza prezzo».
// Fuori: i resi al cliente (il suo materiale che torna), le uscite con altre causali
// (conto visione, riparazione), le spedizioni preparate (pezzi vuoti).
// Il riferimento d'ordine del cliente e' la parte dopo « / » (JMA: «1062686 / 70020606»
// → 70020606), come nella stampa del DDT.
const CEDENTE_CABLOTEC = {
  piva: 'IT02170690396', cf: '02170690396', nome: 'Cablotec S.R.L.',
  via: 'Via Farlotta 12', cap: '48025', citta: 'Riolo Terme', provincia: 'RA', regime: 'RF01',
};
function fpaFineMese(mese) {
  const [y, m] = String(mese).split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return d.toISOString().slice(0, 10);
}
function fattureDaDdt(dati, mese) {
  const ops = new Map((dati.operazioni || []).map(o => [o.id, o]));
  const art = new Map((dati.articoli || []).map(a => [a.id, a]));
  const az = new Map((dati.aziende || []).map(a => [a.id, a]));
  const nelMese = (d) => String(d || '').slice(0, 7) === mese;
  const per = new Map();
  const fattura = (cid) => {
    if (!per.has(cid)) per.set(cid, { clienteId: cid, cliente: az.get(cid) || null, righe: [] });
    return per.get(cid);
  };
  (dati.spedizioni || []).forEach(s => {
    if (!s || !s.ddt || !(Number(s.quantita) > 0) || !nelMese(s.data)) return;
    const o = ops.get(s.operazione_id);
    if (!o) return;
    const a = art.get(o.articolo_id) || {};
    const rif = String(o.riferimento_cliente || '').split(' / ').pop().trim();
    fattura(o.cliente_id || '').righe.push({
      codice: a.codice || '', descrizione: a.descrizione || '', quantita: Number(s.quantita), um: 'PZ',
      prezzo: o.prezzo_unitario == null ? null : Number(o.prezzo_unitario), aliquota: 22,
      ordineCliente: rif || null, ordineNostro: [o.numero_ordine, o.pos].filter(Boolean).join('/'),
      rifCliente: o.riferimento_cliente || '', causale: s.causale || 'Vendita',
      ddt: { numero: String(s.ddt).trim(), data: String(s.data).slice(0, 10) },
    });
  });
  (dati.movimenti || []).forEach(m => {
    if (!m || m.documento_tipo !== 'USCITA' || !m.documento_numero) return;
    if ((m.causale || 'Vendita') !== 'Vendita') return;
    const data = String(m.documento_data || m.data || '').slice(0, 10);
    if (!nelMese(data)) return;
    fattura(m.azienda_id || '').righe.push({
      codice: m.codice || '', descrizione: m.descrizione || '', quantita: Math.abs(Number(m.qta) || 0),
      um: m.um ? String(m.um).toUpperCase() : 'PZ', prezzo: null, aliquota: 22,
      ordineCliente: null, ordineNostro: '', rifCliente: '', causale: 'Vendita da magazzino',
      ddt: { numero: String(m.documento_numero).trim(), data },
    });
  });
  const num = (s) => String(s || '');
  return [...per.values()].map(f => {
    // Un DDT = un numero (4 dic, confronto con Alnus): le spedizioni registrate una per una
    // portano a volte date diverse per la stessa bolla (857: 10 e 16/11; in Alnus 10/11).
    // Vale la PRIMA data: la bolla e' una, e il riferimento in fattura deve essere uno.
    const prima = new Map();
    f.righe.forEach(r => { const d = prima.get(r.ddt.numero); if (!d || r.ddt.data < d) prima.set(r.ddt.numero, r.ddt.data); });
    f.righe.forEach(r => { r.ddt = { numero: r.ddt.numero, data: prima.get(r.ddt.numero) }; });
    f.righe.sort((a, b) => a.ddt.data.localeCompare(b.ddt.data)
      || num(a.ddt.numero).localeCompare(num(b.ddt.numero), 'it', { numeric: true })
      || num(a.ordineNostro).localeCompare(num(b.ordineNostro), 'it', { numeric: true }));
    const ddt = [];
    f.righe.forEach(r => { if (!ddt.some(d => d.numero === r.ddt.numero && d.data === r.ddt.data)) ddt.push({ numero: r.ddt.numero, data: r.ddt.data, causale: r.causale }); });
    const imponibile = f.righe.reduce((s, r) => s + Math.round(r.quantita * (r.prezzo || 0) * 100), 0) / 100;
    const avvisi = [];
    const sp = f.righe.filter(r => r.prezzo == null).length;
    if (sp) avvisi.push(sp + (sp === 1 ? ' riga senza prezzo' : ' righe senza prezzo'));
    if (!f.cliente) avvisi.push('cliente non trovato in anagrafica');
    else {
      if (!f.cliente.p_iva) avvisi.push('cliente senza partita IVA');
      avvisi.push(...mancaFatturazione(f.cliente));
    }
    return Object.assign(f, { mese, data: fpaFineMese(mese), ddt, imponibile, avvisi });
  }).sort((a, b) => String(a.cliente ? a.cliente.nome : '').localeCompare(String(b.cliente ? b.cliente.nome : ''), 'it'));
}
// ── IVA E PAGAMENTO DEL CLIENTE (4 dic, `aziende.fatturazione` jsonb) ──
// { codice_destinatario, pec, iva: '22' | 'N3.5', intento: { protocollo, data },
//   pagamento: { modalita: 'MP05' | 'MP12' | 'MP01', giorni, fine_mese } }
// Nato dal confronto con Alnus: alcuni clienti sono non imponibili con dichiarazione
// d'intento (Alnus: «NON IMP. ART. 8 LETT. C DPR 633/72 · RICEVUTA TELEMATICA NR. …»)
// e ogni cliente ha i suoi giorni, quasi sempre a fine mese.
const FPA_MODALITA = { MP01: 'Rimessa diretta', MP05: 'Bonifico', MP12: 'RiBa' };
const FPA_IVA = { '22': 'IVA 22%', 'N3.5': 'Non imponibile, dichiarazione d’intento (N3.5)' };
const FPA_DICITURA_INTENTO = 'Non imponibile art. 8 lett. c DPR 633/72';
function fpaScadenza(data, giorni, fineMese) {
  const d = new Date(String(data).slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + (Number(giorni) || 0));
  if (fineMese) d.setUTCDate(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate());
  return d.toISOString().slice(0, 10);
}
function descrPagamento(p) {
  if (!p || !p.modalita) return '';
  const g = Number(p.giorni) || 0;
  return (FPA_MODALITA[p.modalita] || p.modalita) + (g ? ' ' + g + ' gg' + (p.fine_mese ? ' F.M.' : ' D.F.') : (p.modalita === 'MP01' ? '' : ' a vista'));
}
// Cosa manca in anagrafica per fatturare questo cliente (avvisi, non blocchi).
function mancaFatturazione(c) {
  const fz = (c && c.fatturazione) || null;
  const out = [];
  if (!fz) return ['IVA e pagamento non in anagrafica (22% di serie)'];
  if (!fz.iva) out.push('IVA non in anagrafica (22% di serie)');
  if (fz.iva === 'N3.5' && !(fz.intento && fz.intento.protocollo)) out.push('manca il protocollo della dichiarazione d’intento');
  if (!fz.pagamento || !fz.pagamento.modalita) out.push('pagamento non in anagrafica');
  return out;
}
// L'oggetto per xmlFatturaPA da una fattura di fattureDaDdt.
// opts: { numero, progressivo, causale, iban (di Cablotec: NON nel repo, arriva da fuori), bollo }
function datiXmlFattura(f, opts) {
  opts = opts || {};
  const c = f.cliente || {};
  const fz = c.fatturazione || {};
  const intento = fz.iva === 'N3.5';
  const righe = f.righe.map(r => Object.assign({}, r, intento
    ? { aliquota: 0, natura: 'N3.5', altriDati: [{ tipo: 'INTENTO', testo: (fz.intento && fz.intento.protocollo) || '', data: (fz.intento && fz.intento.data) || null }] }
    : { aliquota: 22 }));
  const p = fz.pagamento;
  const causale = [opts.causale, intento ? FPA_DICITURA_INTENTO + ((fz.intento && fz.intento.protocollo) ? ' - ricevuta telematica nr. ' + fz.intento.protocollo : '') : '']
    .filter(Boolean).join(' - ');
  return {
    tipo: 'TD24', numero: opts.numero || ('FS-' + f.mese), data: f.data, progressivo: opts.progressivo || 'FS001',
    cedente: CEDENTE_CABLOTEC,
    cessionario: { piva: c.p_iva, nome: c.nome, via: c.via, cap: c.cap, citta: c.citta, provincia: c.provincia,
      codiceDestinatario: fz.codice_destinatario || '', pec: fz.pec || '' },
    causale,
    bollo: opts.bollo,
    righe,
    pagamento: p && p.modalita ? { condizioni: 'TP02', modalita: p.modalita,
      scadenza: fpaScadenza(f.data, p.giorni, p.fine_mese), iban: p.modalita === 'MP05' ? opts.iban : null } : null,
  };
}

if (typeof module !== 'undefined') module.exports = {
  xmlFatturaPA, nomeFileFatturaPA, fpaTesto, fpaDec, fpaIdFiscale,
  CEDENTE_CABLOTEC, fpaFineMese, fattureDaDdt, datiXmlFattura,
  FPA_MODALITA, FPA_IVA, FPA_DICITURA_INTENTO, fpaScadenza, descrPagamento, mancaFatturazione,
};
