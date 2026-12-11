// Commessa intera a un fornitore ma lavorata anche in casa (6 nov, Elcotec
// 00438/0010): il tempo pagato di confronto deve essere l'intero, non zero.
// Uso: node strumenti/test/test-commessa-intera-fornitore.js <radice Gestionale>
const fs = require('fs'), vm = require('vm'), path = require('path');
const G = process.argv[2] || '.';
const ctx = { console, Date, Math, Number, String, Set, Map, Array, Object, JSON };
ctx.state = { sessioni: [], opFasi: [], opFornitori: [], operazioni: [], aziende: [], tipiLav: [] };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(G, 'domain/scheduling.js'), 'utf8'), ctx);

let ok = 0, ko = 0;
const t = (nome, cond) => { if (cond) { ok++; console.log('  ok  ', nome); } else { ko++; console.log('  KO  ', nome); } };

const op = { id: 'O1', quantita: 1, minuti_unitari: 332 };
ctx.state.opFornitori = [{ operazione_id: 'O1', azienda_id: 'ANGELA', fase_id: null, allocazione: 1 }];

// 1. nessuna ora nostra: tutta fuori, come prima
t('senza ore nostre: pagato interno 0', ctx.pagatoOreInterne(op) === 0);
t('senza ore nostre: previsto interno 0', ctx.opCalcOreInterne(op) === 0);

// 2. 17,2 ore timbrate da noi: lavoro condiviso, si confronta con l'intero
ctx.state.sessioni = [{ operazione_id: 'O1', fine: '2026-10-15T10:00:00Z', durata_secondi: 17.2 * 3600 }];
const pag = ctx.pagatoOreInterne(op);
t('con ore nostre: pagato = intero 5,53 h', Math.abs(pag - 332 / 60) < 1e-9);
t('con ore nostre: previsto interno = intero', Math.abs(ctx.opCalcOreInterne(op) - ctx.opCalcOre(op)) < 1e-9);
const cc = ctx.consuntivoCommessa(op);
t('consuntivo: 17,2 su 5,5 pagate, sforo', cc && Math.abs(cc.pagato - 332 / 60) < 1e-9 && cc.sforoPagato && cc.percPagato === 311);

// 3. senza fornitore: niente cambia
ctx.state.opFornitori = [];
t('senza fornitore: pagato intero', Math.abs(ctx.pagatoOreInterne(op) - 332 / 60) < 1e-9);

// 4. CONTO: prezzo − importo concordato del fornitore, diviso le ore nostre
ctx.state.opFornitori = [{ operazione_id: 'O1', azienda_id: 'ANGELA', fase_id: null, importo: 40 }];
ctx.state.aziende = [{ id: 'ANGELA', nome: 'Angela' }, { id: 'ELC', nome: 'Elcotec', tariffa_cliente: 27.3 }];
const opP = { id: 'O1', quantita: 1, minuti_unitari: 332, prezzo_unitario: 151.2, cliente_id: 'ELC' };
const c = ctx.contoCommessa(opP);
t('conto: 151,20 − 40 = 111,20', c && c.resta === 111.2 && c.costoFornitori === 40);
t('conto: 111,20 / 17,2 h = 6,47 euro/h', c && c.euroOra === 6.47 && c.tariffa === 27.3);
t('conto: fonte concordato', c && c.fornitori[0].fonte === 'concordato');
ctx.state.opFornitori.push({ operazione_id: 'O1', azienda_id: 'ANGELA', fase_id: 'F2', importo: 40 });
t('conto: fornitore su due fasi contato una volta', ctx.contoCommessa(opP).costoFornitori === 40);
ctx.state.opFornitori = [{ operazione_id: 'O1', azienda_id: 'ANGELA', fase_id: null }];
const s = ctx.contoCommessa(opP);
t('conto: senza importo = senza costo, non zero nascosto', s.senzaCosto === 1 && s.fornitori[0].costo === null);
t('conto: senza prezzo = null', ctx.contoCommessa({ id: 'O1', quantita: 1 }) === null);

// 5. PREZZO DAL PRODOTTO: 40 €/pz scritto nella scheda prodotto × i pezzi
ctx.state.articoli = [{ id: 'ART', prezzi_fornitori: [{ fornitore: 'ANGELA', prezzo_pz: 40 }] }];
const opA = { id: 'O1', articolo_id: 'ART', quantita: 3, minuti_unitari: 332, prezzo_unitario: 151.2, cliente_id: 'ELC' };
ctx.state.opFornitori = [{ operazione_id: 'O1', azienda_id: 'ANGELA', fase_id: null }];
const p = ctx.contoCommessa(opA);
t('prodotto: 40 × 3 pz = 120, fonte prodotto', p.costoFornitori === 120 && p.fornitori[0].fonte === 'prodotto' && p.fornitori[0].prezzoPz === 40 && p.senzaCosto === 0);
ctx.state.opFornitori[0].importo = 100;
t('prodotto: importo scritto sulla commessa vince', ctx.contoCommessa(opA).costoFornitori === 100 && ctx.contoCommessa(opA).fornitori[0].fonte === 'concordato');
ctx.state.opFornitori = [];
t('prodotto: fornitore non sulla commessa = non conta', ctx.contoCommessa(opA).costoFornitori === 0 && ctx.contoCommessa(opA).fornitori.length === 0);
ctx.state.opFornitori = [{ operazione_id: 'O1', azienda_id: 'ALTRO', fase_id: null }];
t('prodotto: altro fornitore senza prezzo = costo non noto', ctx.contoCommessa(opA).senzaCosto === 1);
ctx.state.articoli = [];

// COSTO MATERIALI (11 dic): ACQ e MAC × ultimo prezzo d'acquisto alla data dell'ordine.
const ofA = (n, d, righe, stato) => ({ tipo: 'acquisto', stato: stato || 'emesso', serie: 'OF', numero: n, anno: 2026, data: d, righe });
ctx.state.ordiniFornitore = [
  ofA(100, '2026-03-01', [{ codice: 'ACQ1', prezzo: 1 }, { codice: 'MAC1', prezzo: 0.1 }]),
  ofA(200, '2026-06-01', [{ codice: 'ACQ1', prezzo: 1.5 }]),
  ofA(300, '2026-09-01', [{ codice: 'ACQ1', prezzo: 2 }, { codice: 'TARDI', prezzo: 4 }]),
  ofA(400, '2026-05-01', [{ codice: 'ACQ1', prezzo: 99 }], 'annullato'),
  { tipo: 'terzista', stato: 'emesso', serie: 'OL', numero: 9, anno: 2026, data: '2026-01-01', righe: [{ articolo: 'ACQ1', prezzo_pz: 50 }] },
];
ctx.state.opFornitori = [];
const opM = { id: 'OM', quantita: 10, prezzo_unitario: 20, data_ordine: '2026-07-15', materiali: [
  { codice: 'ACQ1', tipo: 'ACQ', qta_pz: 2, qta: 20 },
  { codice: 'MAC1', tipo: 'MAC', qta_pz: 0.5, qta: 5 },
  { codice: 'CL1', tipo: 'C/L', qta_pz: 1, qta: 10 },
  { codice: 'TARDI', tipo: 'ACQ', qta_pz: 1, qta: 10 },
  { codice: 'MAI', tipo: 'ACQ', qta_pz: 1, qta: 10 },
] };
const cm = ctx.costoMaterialiCommessa(opM);
const rM = (c) => cm.righe.find(r => r.codice === c);
t('materiali: ACQ al prezzo dell’ultimo OF fino alla data (1,5, non 2 ne’ l’annullato 99)', rM('ACQ1').prezzo === 1.5 && rM('ACQ1').costo === 30);
t('materiali: MAC conta', rM('MAC1').costo === 0.5);
t('materiali: C/L del cliente non conta', !rM('CL1'));
t('materiali: nessun OF prima = il primo dopo', rM('TARDI').prezzo === 4 && rM('TARDI').dopo === true);
t('materiali: mai comprato = senza prezzo, non stimato', rM('MAI').costo === null && cm.senzaPrezzo === 1);
t('materiali: totale 30 + 0,5 + 40', cm.costo === 70.5);
t('materiali: OF al terzista non e’ un prezzo d’acquisto', ctx.prezzoAcquistoAllaData('ACQ1', '2026-02-01').prezzo === 1);
t('materiali: q.ta’ dai pezzi ordinati (qta_pz × 10)', rM('ACQ1').qta === 20);
const cM = ctx.contoCommessa(opM);
t('conto: resta = 200 − 70,50 di materiali', cM.resta === 129.5 && cM.materiali.costo === 70.5);
t('conto: tipo dal resolver dell’app', ctx.costoMaterialiCommessa({ quantita: 1, materiali: [{ codice: 'ACQ1', qta_pz: 1 }] }, () => 'ACQ').costo === 2);
// PREZZO DI RIFERIMENTO (11 dic): solo quando nessun OF ha un prezzo.
ctx.state.prezziRif = new Map([['MAI', { prezzo: 3, data: '2024-01-10', nota: 'listino Fabbi' }], ['ACQ1', { prezzo: 77, data: '2026-12-01' }]]);
const cmR = ctx.costoMaterialiCommessa(opM);
const rR = (c) => cmR.righe.find(r => r.codice === c);
t('riferimento: codice senza OF prende il prezzo a mano', rR('MAI').prezzo === 3 && rR('MAI').rif === true && cmR.senzaPrezzo === 0 && cmR.costo === 100.5);
t('riferimento: con un OF vince l’OF', rR('ACQ1').prezzo === 1.5 && rR('ACQ1').rif === false);
ctx.state.prezziRif = null;
t('riferimento: colonne assenti = come prima', ctx.costoMaterialiCommessa(opM).senzaPrezzo === 1);
ctx.state.ordiniFornitore = [];

console.log('\n' + ok + ' ok, ' + ko + ' ko');
process.exit(ko ? 1 : 0);
