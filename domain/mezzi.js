/* ═══════════════════════════════════════════════════════════════════
   DOMAIN/MEZZI.JS — le regole delle prenotazioni dei mezzi

   UNA volta per tutte le interfacce (30 set): il gestionale le usa nel
   modal di prenotazione, il telefono quando si prenota da li'. Prima il
   telefono ne aveva una copia sua.

   Niente DOM, niente Supabase: legge `state.prenotazioni` e `state.prenOp`
   (gli operatori di ogni prenotazione, da `prenotazioni_utenti`).
   ═══════════════════════════════════════════════════════════════════ */

// Verifica sovrapposizioni dalla cache in memoria (no fetch).
// Considera gli ORARI: due prenotazioni dello stesso mezzo lo stesso giorno in
// fasce diverse (es. 08:00–12:00 e 14:00–18:00) NON sono in conflitto. Stessa
// regola del vincolo DB tsrange e di kioskConflittoOrarioMezzo: istanti
// effettivi, fallback 00:00–23:59 per prenotazioni senza orario, bound [) così
// che 08–12 e 12–18 (estremi che si toccano) non confliggano.
function checkSovrapposizioni(mezzoId, dataInizio, dataFine, escludiId, oraInizio, oraFine) {
  // Istanti della prenotazione in esame.
  const aInizio = new Date(dataInizio + 'T' + (oraInizio || '00:00'));
  const aFine = new Date(dataFine + 'T' + (oraFine || '23:59'));
  const usaOrari = !isNaN(aInizio.getTime()) && !isNaN(aFine.getTime());

  const res = (state.prenotazioni || []).filter(p => {
    if (p.mezzo_id !== mezzoId) return false;
    if (escludiId && p.id === escludiId) return false;
    // Filtro grossolano per giorno: se i giorni non si toccano, niente conflitto.
    if (!(p.data_inizio <= dataFine && p.data_fine >= dataInizio)) return false;
    // Affinamento orario (se disponibili gli istanti di entrambe).
    if (usaOrari) {
      const bInizio = new Date(p.data_inizio + 'T' + (p.ora_inizio || '00:00'));
      const bFine = new Date(p.data_fine + 'T' + (p.ora_fine || '23:59'));
      if (!isNaN(bInizio.getTime()) && !isNaN(bFine.getTime())) {
        // Sovrapposizione su intervalli semiaperti [inizio, fine).
        return aInizio < bFine && bInizio < aFine;
      }
    }
    return true;
  });
  return res;
}

// Conflitto OPERATORE: lo stesso operatore non può stare su due mezzi (due
// prenotazioni diverse) che si sovrappongono nel tempo. Stessa semantica a
// intervalli semiaperti [inizio, fine) di checkSovrapposizioni: 08–12 e 12–18
// NON confliggono. Ritorna [{ pren, operatori:[id...] }] per ogni conflitto.
function checkSovrapposizioniOperatori(utentiIds, dataInizio, dataFine, escludiId, oraInizio, oraFine) {
  const ids = new Set(utentiIds || []);
  if (ids.size === 0) return [];
  const aInizio = new Date(dataInizio + 'T' + (oraInizio || '00:00'));
  const aFine = new Date(dataFine + 'T' + (oraFine || '23:59'));
  const usaOrari = !isNaN(aInizio.getTime()) && !isNaN(aFine.getTime());

  const res = [];
  (state.prenotazioni || []).forEach(p => {
    if (escludiId && p.id === escludiId) return;
    // Operatori di QUESTA prenotazione che coincidono con quelli in esame.
    const comuni = (state.prenOp || [])
      .filter(r => r.prenotazione_id === p.id && ids.has(r.utente_id))
      .map(r => r.utente_id);
    if (comuni.length === 0) return;
    // Filtro grossolano per giorno.
    if (!(p.data_inizio <= dataFine && p.data_fine >= dataInizio)) return;
    // Affinamento orario (se disponibili gli istanti di entrambe).
    if (usaOrari) {
      const bInizio = new Date(p.data_inizio + 'T' + (p.ora_inizio || '00:00'));
      const bFine = new Date(p.data_fine + 'T' + (p.ora_fine || '23:59'));
      if (!isNaN(bInizio.getTime()) && !isNaN(bFine.getTime())) {
        if (!(aInizio < bFine && bInizio < aFine)) return;
      }
    }
    res.push({ pren: p, operatori: comuni });
  });
  return res;
}

/* ═══════════════════════════════════════════════════════════════════
   POSIZIONI DEI MEZZI (10 dic) — tracker FMC920 via Traccar.

   Una posizione e' una riga di `posizioni_mezzi`:
   { rilevata_il, lat, lon, velocita (km/h), accensione, movimento,
     km_totali, ... }. Le liste qui sotto sono in ordine di tempo, la piu'
   vecchia prima. Niente DOM, niente Supabase: le usa la Mappa del
   gestionale, domani il telefono.
   ═══════════════════════════════════════════════════════════════════ */

// Sopra questa velocita' il mezzo si muove davvero (sotto e' il GPS che
// «balla» da fermo).
const MEZZI_VEL_MOTO = 3;
// Senza segnali da piu' di cosi' il tracker «non risponde». A motore spento
// l'FMC920 di serie manda un punto all'ora: tre ore = almeno due persi.
const MEZZI_MIN_MUTO = 180;
// Un viaggio piu' corto di cosi' (spostamento nel piazzale, accensione per
// sbaglio) non e' un viaggio.
const MEZZI_VIAGGIO_MIN_KM = 0.3;

const MEZZI_STATI = {
  moto:  { testo: 'in moto',      ordine: 1 },
  fermo: { testo: 'acceso, fermo', ordine: 2 },
  spento:{ testo: 'spento',        ordine: 3 },
  muto:  { testo: 'non risponde',  ordine: 4 },
  mai:   { testo: 'nessun segnale', ordine: 5 },
};

// Distanza in km fra due punti { lat, lon } (formula dell'emisenoverso).
function distanzaKm(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Il codice di stato di UN punto, senza guardare l'ora: moto / fermo / spento.
// Quadro sconosciuto (tracker senza il filo dell'accensione): decide la velocita'.
function codiceStatoPunto(p) {
  const vel = Number(p.velocita) || 0;
  if (p.accensione === false) return 'spento';
  if (vel >= MEZZI_VEL_MOTO) return 'moto';
  if (p.accensione === true) return 'fermo';
  return p.movimento === true ? 'moto' : 'spento';
}

// Lo stato del mezzo adesso, dalle sue ultime posizioni (in ordine di tempo).
// → { codice, testo, ultima, dal } — `dal` = da quando e' in quello stato
//   (il primo punto della serie uguale in fondo alla lista), `minuti` = da
//   quanti minuti. «muto»: l'ultimo segnale e' troppo vecchio; `dal` e' allora
//   l'ultimo segnale.
function statoMezzo(posizioni, adesso) {
  const lista = posizioni || [];
  const ultima = lista[lista.length - 1];
  const ora = adesso instanceof Date ? adesso : new Date(adesso || Date.now());
  if (!ultima) return { codice: 'mai', testo: MEZZI_STATI.mai.testo, ultima: null, dal: null, minuti: null };
  const tUltima = new Date(ultima.rilevata_il);
  const minDaUltima = (ora - tUltima) / 60000;
  if (minDaUltima > MEZZI_MIN_MUTO) {
    return { codice: 'muto', testo: MEZZI_STATI.muto.testo, ultima, dal: ultima.rilevata_il, minuti: Math.round(minDaUltima) };
  }
  const codice = codiceStatoPunto(ultima);
  let dal = ultima.rilevata_il;
  for (let i = lista.length - 2; i >= 0; i--) {
    if (codiceStatoPunto(lista[i]) !== codice) break;
    dal = lista[i].rilevata_il;
  }
  return { codice, testo: MEZZI_STATI[codice].testo, ultima, dal,
    minuti: Math.max(0, Math.round((ora - new Date(dal)) / 60000)) };
}

// Km fra due punti: il contachilometri del tracker se c'e' su tutti e due
// (piu' giusto: conta le curve fra un punto e l'altro), altrimenti in linea d'aria.
function kmFra(a, b) {
  const ka = Number(a.km_totali), kb = Number(b.km_totali);
  if (a.km_totali != null && b.km_totali != null && isFinite(ka) && isFinite(kb) && kb >= ka) return kb - ka;
  return distanzaKm(a, b);
}

// I viaggi di una serie di posizioni: un viaggio comincia al primo punto «in
// moto» e finisce al primo punto spento (o fermo per piu' di `sostaMin`
// minuti, per i tracker senza il filo del quadro). L'ultimo viaggio senza
// fine e' `inCorso`.
// → [{ inizio, fine, da, a, km, minuti, punti: [...], inCorso }]
function viaggiDaPosizioni(posizioni, opts) {
  const sostaMin = (opts && opts.sostaMin) || 5;
  const lista = (posizioni || []).filter(p => isFinite(Number(p.lat)) && isFinite(Number(p.lon)));
  const viaggi = [];
  let cur = null, fermoDa = null;
  const chiudi = (fineIdx) => {
    const punti = cur.punti.slice(0, fineIdx + 1);
    let km = 0;
    for (let i = 1; i < punti.length; i++) km += kmFra(punti[i - 1], punti[i]);
    const inizio = punti[0], fine = punti[punti.length - 1];
    viaggi.push({ inizio: inizio.rilevata_il, fine: fine.rilevata_il, da: inizio, a: fine,
      km: Math.round(km * 10) / 10,
      minuti: Math.round((new Date(fine.rilevata_il) - new Date(inizio.rilevata_il)) / 60000),
      punti, inCorso: false });
    cur = null; fermoDa = null;
  };
  lista.forEach(p => {
    const c = codiceStatoPunto(p);
    if (!cur) {
      if (c === 'moto') cur = { punti: [p] };
      return;
    }
    cur.punti.push(p);
    if (c === 'spento') { chiudi(cur.punti.length - 1); return; }
    if (c === 'fermo') {
      if (fermoDa == null) fermoDa = cur.punti.length - 1;
      const minFermo = (new Date(p.rilevata_il) - new Date(cur.punti[fermoDa].rilevata_il)) / 60000;
      if (p.accensione !== true && minFermo >= sostaMin) chiudi(fermoDa);
    } else fermoDa = null;
  });
  if (cur) {
    const punti = cur.punti;
    let km = 0;
    for (let i = 1; i < punti.length; i++) km += kmFra(punti[i - 1], punti[i]);
    viaggi.push({ inizio: punti[0].rilevata_il, fine: punti[punti.length - 1].rilevata_il,
      da: punti[0], a: punti[punti.length - 1], km: Math.round(km * 10) / 10,
      minuti: Math.round((new Date(punti[punti.length - 1].rilevata_il) - new Date(punti[0].rilevata_il)) / 60000),
      punti, inCorso: true });
  }
  // Fuori i viaggi finti (piazzale), ma mai quello in corso.
  return viaggi.filter(v => v.inCorso || v.km >= MEZZI_VIAGGIO_MIN_KM);
}

// Totali di una serie di viaggi: { viaggi, km, minuti }.
function totaliViaggi(viaggi) {
  return (viaggi || []).reduce((t, v) => ({ viaggi: t.viaggi + 1, km: Math.round((t.km + v.km) * 10) / 10,
    minuti: t.minuti + v.minuti }), { viaggi: 0, km: 0, minuti: 0 });
}

// La prenotazione del mezzo in corso in un istante, o null. Stessi istanti di
// checkSovrapposizioni: senza orario = tutto il giorno, intervallo [inizio, fine).
function prenotazioneInCorso(mezzoId, adesso, prenotazioni) {
  const ora = adesso instanceof Date ? adesso : new Date(adesso);
  return (prenotazioni || []).find(p => {
    if (p.mezzo_id !== mezzoId || !p.data_inizio || !p.data_fine) return false;
    const a = new Date(p.data_inizio + 'T' + (p.ora_inizio || '00:00'));
    const b = new Date(p.data_fine + 'T' + (p.ora_fine || '23:59'));
    return a <= ora && ora < b;
  }) || null;
}

// L'intervallo di una prenotazione come istanti ISO, per leggere il percorso.
function intervalloPrenotazione(p) {
  return {
    da: new Date(p.data_inizio + 'T' + (p.ora_inizio || '00:00')).toISOString(),
    a:  new Date(p.data_fine + 'T' + (p.ora_fine || '23:59')).toISOString(),
  };
}

if (typeof module !== 'undefined') module.exports = {
  checkSovrapposizioni, checkSovrapposizioniOperatori,
  MEZZI_VEL_MOTO, MEZZI_MIN_MUTO, MEZZI_VIAGGIO_MIN_KM, MEZZI_STATI,
  distanzaKm, codiceStatoPunto, statoMezzo, kmFra, viaggiDaPosizioni, totaliViaggi,
  prenotazioneInCorso, intervalloPrenotazione,
};
