// XML della fattura elettronica (domain/fatturapa.js) — 4 dic 2026.
//   node strumenti/test/test-fatturapa.js .
const path = require('path');
const F = require(path.resolve(process.argv[2] || '.', 'domain/fatturapa.js'));
let ok = 0, ko = 0;
const t = (nome, cond, extra) => { if (cond) { ok++; console.log('  ok   ' + nome); } else { ko++; console.log('  KO   ' + nome + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); } };
const tag = (xml, n) => (xml.match(new RegExp('<' + n + '>([^<]*)</' + n + '>', 'g')) || []).map(s => s.replace(/<[^>]+>/g, ''));
const base = () => ({
  numero: 'P-1', data: '2026-11-30', progressivo: 'AB1',
  cedente: { piva: 'IT02170690396', cf: '02170690396', nome: 'Cablotec S.R.L.', via: 'Via Farlotta 12', cap: '48025', citta: 'Riolo Terme', provincia: 'ra' },
  cessionario: { piva: '03272231204', nome: 'Cliente & figli', via: 'Via X 1', cap: '40024', citta: 'Bo', provincia: 'BO', codiceDestinatario: 'abc1234' },
  righe: [
    { codice: 'A', descrizione: 'Cavo “rosso” – 2m', quantita: 3, um: 'PZ', prezzo: 0.035, ordineCliente: 'O1', ddt: { numero: '10', data: '2026-11-02' } },
    { codice: 'B', descrizione: 'B', quantita: 1, prezzo: 10.1, ordineCliente: 'O2', ddt: { numero: '10', data: '2026-11-02' } },
    { codice: 'C', descrizione: 'C', quantita: 2, prezzo: 5, ordineCliente: 'O1', ddt: { numero: '11', data: '2026-11-05' } },
  ],
});
let r = F.xmlFatturaPA(base());
t('TD24 di serie', tag(r.xml, 'TipoDocumento')[0] === 'TD24');
t('prezzo a 3 decimali tenuto', tag(r.xml, 'PrezzoUnitario')[0] === '0.035');
t('totale riga arrotondato a 2', tag(r.xml, 'PrezzoTotale')[0] === '0.11');
t('imponibile = somma righe', r.imponibile === 20.21, r.imponibile);
t('IVA 22% sul totale', tag(r.xml, 'Imposta')[0] === '4.45');
t('totale documento', tag(r.xml, 'ImportoTotaleDocumento')[0] === '24.66');
t('codice destinatario maiuscolo', tag(r.xml, 'CodiceDestinatario')[0] === 'ABC1234');
t('P.IVA senza IT prende IT', /<IdPaese>IT<\/IdPaese><IdCodice>03272231204</.test(r.xml));
t('provincia maiuscola', tag(r.xml, 'Provincia')[0] === 'RA');
t('escape &', r.xml.includes('Cliente &amp; figli'));
t('virgolette e trattino tipografici tolti', tag(r.xml, 'Descrizione')[0] === 'Cavo "rosso" - 2m');
t('DDT raggruppati con le linee', /<NumeroDDT>10<\/NumeroDDT><DataDDT>2026-11-02<\/DataDDT><RiferimentoNumeroLinea>1<\/RiferimentoNumeroLinea><RiferimentoNumeroLinea>2</.test(r.xml));
t('ordine O1 su linee 1 e 3', /<DatiOrdineAcquisto><RiferimentoNumeroLinea>1<\/RiferimentoNumeroLinea><RiferimentoNumeroLinea>3<\/RiferimentoNumeroLinea><IdDocumento>O1</.test(r.xml));
t('ordini prima dei DDT', r.xml.indexOf('DatiOrdineAcquisto') < r.xml.indexOf('DatiDDT'));
t('nessun avviso', r.avvisi.length === 0, r.avvisi);
const b = base(); b.cessionario.codiceDestinatario = ''; b.cessionario.pec = 'x@pec.it';
r = F.xmlFatturaPA(b);
t('senza codice ma con PEC: 0000000 + PEC, nessun avviso', tag(r.xml, 'CodiceDestinatario')[0] === '0000000' && tag(r.xml, 'PECDestinatario')[0] === 'x@pec.it' && r.avvisi.length === 0, r.avvisi);
const e = base(); e.righe = [{ descrizione: 'esente', quantita: 1, prezzo: 100, aliquota: 0, natura: 'N3.1', ddt: { numero: '1', data: '2026-11-01' } }];
r = F.xmlFatturaPA(e);
t('esente: natura in riga e riepilogo, niente esigibilita', (r.xml.match(/<Natura>N3.1</g) || []).length === 2 && !r.xml.includes('EsigibilitaIVA'));
t('esente oltre 77,47: avviso bollo', r.avvisi.some(a => /bollo/.test(a)));
t('nome file SDI', F.nomeFileFatturaPA('IT02170690396', 'AB1') === 'IT02170690396_00AB1.xml');
// ── fattureDaDdt ──
const dati = {
  aziende: [{ id: 'J', nome: 'JMA', p_iva: 'IT03272231204', fatturazione: { iva: '22', pagamento: { modalita: 'MP05', giorni: 120, fine_mese: true } } }, { id: 'F', nome: 'Fabbri' }],
  articoli: [{ id: 'a1', codice: 'C1', descrizione: 'Uno' }, { id: 'a2', codice: 'C2', descrizione: 'Due' }],
  operazioni: [
    { id: 'o1', cliente_id: 'J', articolo_id: 'a1', numero_ordine: '2026/OD/00066', pos: '0030', riferimento_cliente: '1062686 / 70020606', prezzo_unitario: 45.68 },
    { id: 'o2', cliente_id: 'J', articolo_id: 'a2', numero_ordine: '2026/OC/00385', pos: '0010', riferimento_cliente: '10072710', prezzo_unitario: 37.76 },
    { id: 'o3', cliente_id: 'J', articolo_id: 'a2', numero_ordine: '2026/OC/00400', pos: '0010', prezzo_unitario: null },
  ],
  spedizioni: [
    { operazione_id: 'o1', ddt: '898', data: '2026-11-26', quantita: 8, causale: 'Reso da C/L' },
    { operazione_id: 'o2', ddt: ' 885 ', data: '2026-11-18', quantita: 20 },
    { operazione_id: 'o2', ddt: '911', data: '2026-12-01', quantita: 5 },          // altro mese
    { operazione_id: 'o3', ddt: '890', data: '2026-11-20', quantita: null },       // preparata
    { operazione_id: 'o3', ddt: '', data: '2026-11-20', quantita: 3 },             // senza DDT
  ],
  movimenti: [
    { documento_tipo: 'USCITA', causale: 'Vendita', documento_numero: '909', documento_data: '2026-11-30', azienda_id: 'F', codice: 'X', qta: -4, um: 'nr' },
    { documento_tipo: 'USCITA', causale: 'Conto visione', documento_numero: '910', documento_data: '2026-11-30', azienda_id: 'F', codice: 'Y', qta: -1 },
    { documento_tipo: 'RESO', documento_numero: '907', documento_data: '2026-11-27', azienda_id: 'J', codice: 'Z', qta: -2 },
  ],
};
const fs2 = F.fattureDaDdt(dati, '2026-11');
t('due clienti (Fabbri, JMA) in ordine di nome', fs2.length === 2 && fs2[0].cliente.nome === 'Fabbri' && fs2[1].cliente.nome === 'JMA', fs2.map(f => f.clienteId));
const jma = fs2[1];
t('JMA: solo i 2 DDT di novembre con pezzi', jma.righe.length === 2 && jma.ddt.map(d => d.numero).join() === '885,898', jma.ddt);
t('righe in ordine di data DDT', jma.righe[0].ddt.numero === '885');
t('riferimento ordine: parte dopo la barra', jma.righe[1].ordineCliente === '70020606');
t('imponibile JMA', jma.imponibile === 1120.64, jma.imponibile);
t('data = fine mese', jma.data === '2026-11-30');
t('nessun avviso JMA', jma.avvisi.length === 0, jma.avvisi);
const fab = fs2[0];
t('Fabbri: solo la vendita, non il conto visione', fab.righe.length === 1 && fab.righe[0].quantita === 4 && fab.righe[0].um === 'NR');
t('Fabbri: avvisi prezzo, P.IVA e anagrafica fiscale', fab.avvisi.length === 3 && /anagrafica/.test(fab.avvisi[2]), fab.avvisi);
t('reso al cliente escluso', !fs2.some(f => f.righe.some(r => r.codice === 'Z')));
t('fine febbraio', F.fpaFineMese('2027-02') === '2027-02-28');
const x = F.xmlFatturaPA(F.datiXmlFattura(jma));
t('XML dalla fattura del mese: totale', x.totale === 1367.18, x.totale);
t('XML: ordine 70020606', x.xml.includes('<IdDocumento>70020606</IdDocumento>'));
const due = F.fattureDaDdt({ aziende: dati.aziende, articoli: dati.articoli, operazioni: dati.operazioni,
  spedizioni: [{ operazione_id: 'o1', ddt: '857', data: '2026-11-16', quantita: 1 }, { operazione_id: 'o2', ddt: '857', data: '2026-11-10', quantita: 1 }] }, '2026-11')[0];
t('stessa bolla con due date: un DDT solo, la prima data', due.ddt.length === 1 && due.ddt[0].data === '2026-11-10' && due.righe.every(r => r.ddt.data === '2026-11-10'), due.ddt);
// ── IVA e pagamento dall'anagrafica ──
t('scadenza 120 gg F.M. da 30/11 = 31/03', F.fpaScadenza('2026-11-30', 120, true) === '2027-03-31');
t('scadenza 90 gg F.M. da 30/11 = 28/02', F.fpaScadenza('2026-11-30', 90, true) === '2027-02-28');
t('scadenza 30 gg D.F. da 30/11 = 30/12', F.fpaScadenza('2026-11-30', 30, false) === '2026-12-30');
t('descrizione pagamento', F.descrPagamento({ modalita: 'MP12', giorni: 60, fine_mese: true }) === 'RiBa 60 gg F.M.');
const xj = F.xmlFatturaPA(F.datiXmlFattura(jma, { iban: 'IT00X0000000000000000000000' }));
t('22%: pagamento con scadenza e IBAN', /<ModalitaPagamento>MP05<\/ModalitaPagamento><DataScadenzaPagamento>2027-03-31<\/DataScadenzaPagamento>/.test(xj.xml) && xj.xml.includes('<IBAN>IT00X'));
const jmaI = Object.assign({}, jma, { cliente: Object.assign({}, jma.cliente, { fatturazione: { iva: 'N3.5', intento: { protocollo: '00000000000-000001', data: '2026-01-15' }, pagamento: { modalita: 'MP12', giorni: 90, fine_mese: true } } }) });
const xi = F.xmlFatturaPA(F.datiXmlFattura(jmaI, { bollo: true }));
t('intento: righe e riepilogo N3.5 con aliquota 0', (xi.xml.match(/<AliquotaIVA>0.00<\/AliquotaIVA><Natura>N3.5<\/Natura>/g) || []).length === 3);
t('cliente senza indirizzo: avviso', xi.avvisi.some(a => /ndirizzo/.test(a)), xi.avvisi);
t('intento: INTENTO su ogni riga', (xi.xml.match(/<TipoDato>INTENTO<\/TipoDato><RiferimentoTesto>00000000000-000001<\/RiferimentoTesto><RiferimentoData>2026-01-15</g) || []).length === 2);
t('intento: imposta zero, totale = imponibile', xi.imposta === 0 && xi.totale === xi.imponibile);
t('intento: dicitura in causale', /<Causale>Non imponibile art. 8 lett. c DPR 633\/72 - ricevuta telematica nr. 00000000000-000001<\/Causale>/.test(xi.xml));
t('intento: bollo virtuale 2 euro dopo il numero', /<\/Numero><DatiBollo><BolloVirtuale>SI<\/BolloVirtuale><ImportoBollo>2.00<\/ImportoBollo><\/DatiBollo>/.test(xi.xml));
t('RiBa senza IBAN', /<ModalitaPagamento>MP12<\/ModalitaPagamento><DataScadenzaPagamento>2027-02-28</.test(xi.xml) && !xi.xml.includes('<IBAN>'));
t('manca protocollo: avviso', F.mancaFatturazione({ fatturazione: { iva: 'N3.5', pagamento: { modalita: 'MP05' } } }).length === 1);
if (process.env.FPA_XML_OUT) require('fs').writeFileSync(process.env.FPA_XML_OUT, xi.xml);
console.log('\n' + ok + ' ok, ' + ko + ' KO'); process.exit(ko ? 1 : 0);
