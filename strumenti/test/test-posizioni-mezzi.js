// Posizioni dei mezzi (domain/mezzi.js) — 10 dic 2026, tracker FMC920.
//   node strumenti/test/test-posizioni-mezzi.js .
const path = require('path');
const G = process.argv[2] || '.';
const M = require(path.resolve(G, 'domain/mezzi.js'));

let ok = 0, ko = 0;
const t = (nome, cond, extra) => {
  if (cond) { ok++; console.log('  ok   ' + nome); }
  else { ko++; console.log('  KO   ' + nome + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
};
// Un punto alle hh:mm del 10 dic, ora italiana.
const P = (hm, o) => Object.assign({ rilevata_il: new Date('2026-12-10T' + hm + ':00+01:00').toISOString(),
  lat: 44.29, lon: 11.88, velocita: 0, accensione: false, km_totali: null }, o);
const ORA = (hm) => new Date('2026-12-10T' + hm + ':00+01:00');

console.log('\nDISTANZA');
const faenza = { lat: 44.2857, lon: 11.8833 }, imola = { lat: 44.3533, lon: 11.7144 };
const d = M.distanzaKm(faenza, imola);
t('Faenza-Imola in linea d\'aria ~15 km', d > 14 && d < 16, d);
t('stesso punto = 0', M.distanzaKm(faenza, faenza) === 0);
t('contachilometri vince sulla linea d\'aria', M.kmFra({ ...faenza, km_totali: 100 }, { ...imola, km_totali: 124 }) === 24);
t('contachilometri che torna indietro = linea d\'aria', Math.abs(M.kmFra({ ...faenza, km_totali: 100 }, { ...imola, km_totali: 90 }) - d) < 1e-9);

console.log('\nSTATO DI UN PUNTO');
t('quadro spento = spento anche se la velocita\' sporca', M.codiceStatoPunto({ accensione: false, velocita: 5 }) === 'spento');
t('acceso e 50 km/h = moto', M.codiceStatoPunto({ accensione: true, velocita: 50 }) === 'moto');
t('acceso e 1 km/h = fermo (GPS che balla)', M.codiceStatoPunto({ accensione: true, velocita: 1 }) === 'fermo');
t('quadro sconosciuto, 40 km/h = moto', M.codiceStatoPunto({ accensione: null, velocita: 40 }) === 'moto');
t('quadro sconosciuto, fermo = spento', M.codiceStatoPunto({ accensione: null, velocita: 0 }) === 'spento');

console.log('\nSTATO DEL MEZZO');
t('nessun punto = nessun segnale', M.statoMezzo([], ORA('10:00')).codice === 'mai');
const fermo = [P('09:00', { accensione: true, velocita: 60 }), P('09:20', { accensione: true, velocita: 0 }),
  P('09:30', { accensione: true, velocita: 1 })];
const s1 = M.statoMezzo(fermo, ORA('10:00'));
t('acceso e fermo dalle 09:20', s1.codice === 'fermo' && s1.dal === fermo[1].rilevata_il, s1);
t('… da 40 minuti', s1.minuti === 40, s1.minuti);
const s2 = M.statoMezzo([P('06:00')], ORA('10:00'));
t('ultimo segnale 4 h fa = non risponde', s2.codice === 'muto' && s2.minuti === 240, s2);
t('ultimo segnale 2 h fa e spento = spento', M.statoMezzo([P('08:00')], ORA('10:00')).codice === 'spento');

console.log('\nVIAGGI');
const giornata = [
  P('07:30'),                                                          // spento in sede
  P('07:42', { accensione: true, velocita: 30, km_totali: 1000 }),     // parte
  P('07:55', { accensione: true, velocita: 80, km_totali: 1012 }),
  P('08:10', { accensione: true, velocita: 0,  km_totali: 1024 }),
  P('08:11', { accensione: false, km_totali: 1024 }),                  // arriva
  P('11:00', { accensione: true, velocita: 0, km_totali: 1024 }),      // acceso nel piazzale
  P('11:02', { accensione: true, velocita: 5, km_totali: 1024.1 }),
  P('11:03', { accensione: false, km_totali: 1024.1 }),                // spento: 100 m, non e' un viaggio
  P('15:02', { accensione: true, velocita: 50, km_totali: 1024.1 }),
  P('15:30', { accensione: true, velocita: 70, km_totali: 1050 }),     // ancora in giro
];
const v = M.viaggiDaPosizioni(giornata);
t('due viaggi (il piazzale non conta)', v.length === 2, v.map(x => x.km));
t('primo: 24 km, 07:42 → 08:11, 29 min', v[0].km === 24 && v[0].minuti === 29 && !v[0].inCorso, v[0] && { km: v[0].km, min: v[0].minuti });
t('secondo in corso, 25,9 km', v[1].inCorso && v[1].km === 25.9, v[1] && v[1].km);
const tot = M.totaliViaggi(v);
t('totali: 2 viaggi, 49,9 km, 57 min', tot.viaggi === 2 && tot.km === 49.9 && tot.minuti === 57, tot);
const senzaQuadro = [
  P('09:00', { accensione: null, velocita: 40, lat: 44.29, lon: 11.88 }),
  P('09:10', { accensione: null, velocita: 40, lat: 44.35, lon: 11.71 }),
  P('09:20', { accensione: null, velocita: 0,  lat: 44.35, lon: 11.71 }),
];
const v2 = M.viaggiDaPosizioni(senzaQuadro);
t('senza il filo del quadro: si chiude quando si ferma', v2.length === 1 && !v2[0].inCorso && v2[0].km > 14, v2);
t('niente punti = niente viaggi', M.viaggiDaPosizioni([]).length === 0);

console.log('\nPRENOTAZIONE IN CORSO');
const pren = [
  { id: 1, mezzo_id: 'A', data_inizio: '2026-12-10', data_fine: '2026-12-10', ora_inizio: '08:00', ora_fine: '12:00' },
  { id: 2, mezzo_id: 'A', data_inizio: '2026-12-10', data_fine: '2026-12-10', ora_inizio: '12:00', ora_fine: '18:00' },
  { id: 3, mezzo_id: 'B', data_inizio: '2026-12-09', data_fine: '2026-12-11' },
];
t('alle 10 la mattina', M.prenotazioneInCorso('A', ORA('10:00'), pren)?.id === 1);
t('alle 12 quella del pomeriggio ([inizio, fine))', M.prenotazioneInCorso('A', ORA('12:00'), pren)?.id === 2);
t('alle 19 nessuna', M.prenotazioneInCorso('A', ORA('19:00'), pren) === null);
t('senza orario = tutto il giorno, piu\' giorni', M.prenotazioneInCorso('B', ORA('03:00'), pren)?.id === 3);
const iv = M.intervalloPrenotazione(pren[0]);
t('intervallo della prenotazione 08:00 → 12:00', new Date(iv.da).getTime() === ORA('08:00').getTime() && new Date(iv.a).getTime() === ORA('12:00').getTime(), iv);

console.log('\n' + ok + ' ok, ' + ko + ' ko');
process.exit(ko ? 1 : 0);
