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
t('senza codice: 0000000 + PEC + avviso', tag(r.xml, 'CodiceDestinatario')[0] === '0000000' && tag(r.xml, 'PECDestinatario')[0] === 'x@pec.it' && r.avvisi.length === 1);
const e = base(); e.righe = [{ descrizione: 'esente', quantita: 1, prezzo: 100, aliquota: 0, natura: 'N3.1', ddt: { numero: '1', data: '2026-11-01' } }];
r = F.xmlFatturaPA(e);
t('esente: natura in riga e riepilogo, niente esigibilita', (r.xml.match(/<Natura>N3.1</g) || []).length === 2 && !r.xml.includes('EsigibilitaIVA'));
t('esente oltre 77,47: avviso bollo', r.avvisi.some(a => /bollo/.test(a)));
t('nome file SDI', F.nomeFileFatturaPA('IT02170690396', 'AB1') === 'IT02170690396_00AB1.xml');
console.log('\n' + ok + ' ok, ' + ko + ' KO'); process.exit(ko ? 1 : 0);
