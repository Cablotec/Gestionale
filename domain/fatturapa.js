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
  if (!codDest) { codDest = '0000000'; avvisi.push('Codice destinatario del cliente mancante: messo 0000000 (la fattura andrebbe nel cassetto fiscale).'); }
  if (!/^[A-Z0-9]{7}$/.test(codDest)) avvisi.push('Codice destinatario «' + codDest + '» non e\' di 7 caratteri.');
  if (!f.righe || !f.righe.length) throw new Error('Fattura senza righe');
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

if (typeof module !== 'undefined') module.exports = {
  xmlFatturaPA, nomeFileFatturaPA, fpaTesto, fpaDec, fpaIdFiscale,
};
