/* ═══════════════════════════════════════════════════════════════════
   DOMAIN/SCHEDULING.JS — Motore di pianificazione (Cablotec Gestionale)

   Logica PURA di scheduling: niente DOM, niente Supabase. Legge lo stato
   globale (`state`, helper dati) e produce date/ore/percentuali.
   Estratto da index.html; caricato come script classico PRIMA dello
   script principale (scope globale condiviso).

   Contenuto:
   1) Calendario e capacità: giorni lavorativi avanti/indietro,
      capacità giornaliera addetti+fornitori, assenze.
   2) Motore commesse/fasi: ore previste/residue/reali, inizio calcolato
      (opCalcInizio/opInizio), finestre fasi (opFasiWindows), ritardi.
   3) Carico %: distribuzione ore sul periodo, pesi addetti/fornitori,
      carico pianificato per operatore e fornitore.

   Dipendenze (risolte a runtime come globali):
   - da domain/calendario.js, caricato PRIMA: toLocalISO/parseISODate,
     isGiornoNonLavorativo, festiviNazIsoSet, chiusureIsoSet;
   - rimaste in app.js: giornoNonLavorativo, getOperazioneAddetti,
     getOperazioneFornitoriDettaglio, quantitaConsegnata, orariUtente e affini;
   - state.*.
   ═══════════════════════════════════════════════════════════════════ */

// Calcola data inizio: data scadenza - N giorni lavorativi
function indietroGiorniLavorativi(scadenzaIso, giorni) {
  const d = parseISODate(scadenzaIso);
  let rest = giorni;
  while (rest > 0) {
    d.setDate(d.getDate() - 1);
    if (!isGiornoNonLavorativo(d)) rest--;
  }
  return toLocalISO(d);
}

// Conta giorni lavorativi tra due date (incluse)
function contaGiorniLavorativi(daIso, aIso) {
  let count = 0;
  const a = parseISODate(daIso);
  const b = parseISODate(aIso);
  while (a <= b) {
    if (!isGiornoNonLavorativo(a)) count++;
    a.setDate(a.getDate() + 1);
  }
  return count;
}

// ═══════════════════════════════════════════════════════════
// CAPACITY PLANNING — pianificazione che tiene conto delle
// ferie degli addetti assegnati a una commessa
// ═══════════════════════════════════════════════════════════
const ORE_STANDARD_GIORNO = 8;

// Ore di assenza valida di un singolo utente in un dato giorno (ISO)
function oreAssenzaUtenteGiorno(utenteId, iso) {
  let tot = 0;
  state.assenze.forEach(a => {
    if (a.stato === 'valida' && a.utente_id === utenteId && a.data === iso) {
      tot += parseFloat(a.ore) || 0;
    }
  });
  return tot;
}

// Capacità lavorativa (in ore) di una squadra di addetti in un dato giorno.
// Weekend / festivi / chiusure aziendali → 0. Altrimenti: addetti × 8 ore
// meno le ore di assenza di ciascuno (un addetto non scende mai sotto 0).
function capacitaGiorno(dateObj, addettiIds, fornitoriRows) {
  if (isGiornoNonLavorativo(dateObj)) return 0;
  const iso = toLocalISO(dateObj);
  let cap = 0;
  // Contributo addetti interni (capacità - assenze valide)
  addettiIds.forEach(uid => {
    const assenti = oreAssenzaUtenteGiorno(uid, iso);
    cap += Math.max(0, ORE_STANDARD_GIORNO - assenti);
  });
  // Contributo fornitori esterni: 8h × allocazione (il coefficiente
  // d'anagrafica e' stato tolto il 9 nov: valeva 1 per tutti).
  // fornitoriRows è array di {azienda_id, allocazione} (formato di state.opFornitori
  // o equivalente passato dal modal di creazione). Niente assenze per i fornitori.
  if (fornitoriRows && fornitoriRows.length) {
    fornitoriRows.forEach(r => {
      const az = state.aziende.find(a => a.id === r.azienda_id);
      if (!az || !az.is_fornitore) return;
      const alloc = Number(r.allocazione != null ? r.allocazione : 1.0);
      cap += ORE_STANDARD_GIORNO * alloc;
    });
  }
  return cap;
}

// Data di inizio calcolata a ore: parte dalla scadenza e va indietro
// accumulando la capacità reale di ogni giorno finché copre oreTotali.
// fornitoriRows opzionale: array {azienda_id, allocazione}
function indietroOreCapacita(scadenzaIso, oreTotali, addettiIds, fornitoriRows) {
  const d = parseISODate(scadenzaIso);
  let rest = oreTotali;
  let guard = 0; // salvagente: evita loop infiniti (max ~10 anni)
  while (rest > 0 && guard < 3700) {
    const cap = capacitaGiorno(d, addettiIds, fornitoriRows);
    if (cap > 0) rest -= cap;
    if (rest > 0) d.setDate(d.getDate() - 1);
    guard++;
  }
  return toLocalISO(d);
}

// Versioni "in avanti": speculari alle indietro*. Dato un inizio, restituiscono
// la data di FINE lavoro. Sono inverse esatte: se inizio = indietro…(scadenza, X),
// allora avanti…(inizio, X) = scadenza. Servono al Gantt per dimensionare la
// barra sul VOLUME di lavoro, non sulla finestra inizio→scadenza.
function avantiGiorniLavorativi(inizioIso, giorni) {
  const d = parseISODate(inizioIso);
  let rest = giorni;
  while (rest > 0) {
    d.setDate(d.getDate() + 1);
    if (!isGiornoNonLavorativo(d)) rest--;
  }
  return toLocalISO(d);
}
function avantiOreCapacita(inizioIso, oreTotali, addettiIds, fornitoriRows) {
  const d = parseISODate(inizioIso);
  let rest = oreTotali;
  let guard = 0;
  while (rest > 0 && guard < 3700) {
    const cap = capacitaGiorno(d, addettiIds, fornitoriRows);
    if (cap > 0) rest -= cap;
    if (rest > 0) d.setDate(d.getDate() + 1);
    guard++;
  }
  return toLocalISO(d);
}

/* ───────────────────────────────────────────────────────────────── */

// Calcoli al volo (non in DB)
// ── Helper modello a fasi ──────────────────────────────────────────
// Fasi di una commessa, ordinate. [] se non ne ha (→ comportamento classico).
function opFasiOf(op) {
  if (!op) return [];
  return (state.opFasi || []).filter(f => f.operazione_id === op.id)
    .slice().sort((a, b) => (a.ordine || 0) - (b.ordine || 0));
}
// Fasi "complete" e pianificabili: presenti e ognuna coi minuti/pz > 0
// (interna o terzista che sia). Se manca, si ricade sull'aggregato (budget).
function opFasiComplete(op) {
  const f = opFasiOf(op);
  return f.length > 0 && f.every(x => (Number(x.minuti_unitari) || 0) > 0);
}
// Fasi da usare per la PIANIFICAZIONE: le fasi se complete, altrimenti [] → la
// commessa ricade sul calcolo aggregato (minuti_unitari, il budget). Così "una
// fase coi minuti, le altre a 0" non sotto-schedula: usa il budget pieno.
function opFasiPianif(op) {
  return opFasiComplete(op) ? opFasiOf(op) : [];
}
// Ore "pagate" attribuibili alla parte INTERNA del lavoro (fasi NON date a
// terzisti). Il pagato (minuti_unitari) è dell'intero job e non è spezzato per
// fase, quindi lo ripartisco sulla quota di lavoro pianificato che resta in
// casa. Così nello Storico il confronto cons/pag è interno-contro-interno e
// sparisce il falso "10 contro 100" di chi esternalizza una fase.
// COMMESSA INTERA A UN FORNITORE MA LAVORATA ANCHE IN CASA (6 nov, caso
// Elcotec 00438/0010: Angela su tutta la commessa, 17,2 h timbrate da noi,
// il consuntivo leggeva "17,2 / 0"). Un fornitore senza fase non dice QUALE
// parte fa: se ci sono ore nostre il lavoro e' condiviso e non si puo'
// spezzare, quindi il riferimento e' l'INTERO, non zero (Nico: "Angela fa una
// parte e il resto noi internamente"). Senza ore nostre resta tutta fuori.
function lavorataAncheInCasa(op) {
  try { return opCalcOreReali(op) > 0.05; } catch (e) { return false; }
}
function pagatoOreInterne(op) {
  const q = Number(op && op.quantita || 0);
  const pagWhole = (Number(op && op.minuti_unitari || 0)) * q / 60;
  if (pagWhole <= 0) return 0;
  const fasi = opFasiOf(op);
  const fuori = new Set((state.opFornitori || [])
    .filter(r => r.operazione_id === op.id && r.fase_id).map(r => r.fase_id));
  if (fasi.length === 0) {
    // Senza fasi: se la commessa intera è a un terzista, niente interno —
    // salvo che l'abbiamo lavorata anche noi (vedi lavorataAncheInCasa).
    const tuttaFuori = (state.opFornitori || []).some(r => r.operazione_id === op.id && !r.fase_id);
    return tuttaFuori && !lavorataAncheInCasa(op) ? 0 : pagWhole;
  }
  const totMin = fasi.reduce((s, f) => s + (Number(f.minuti_unitari) || 0), 0);
  if (totMin <= 0) return pagWhole; // fasi senza minuti: non so ripartire, tengo l'intero
  const intMin = fasi.filter(f => !fuori.has(f.id))
    .reduce((s, f) => s + (Number(f.minuti_unitari) || 0), 0);
  return pagWhole * (intMin / totMin);
}
// Ore PREVISTE della sola parte INTERNA: esclude le fasi affidate a fornitori
// esterni (fase_id in operazioni_fornitori). I timbri sono solo interni:
// ogni confronto consuntivo-vs-preventivo deve usare QUESTA, non il totale.
// STESSA BASE di opCalcOre: fasi pianificabili (complete). Con fasi assenti o
// incomplete (una a 0 min → si pianifica sul budget) il totale è il budget e
// resta tutto interno, salvo commessa intera a terzista (fase_id null) → 0.
// Altrimenti la differenza budget-vs-somma fasi verrebbe spacciata per
// "esterna" anche senza fornitori.
function opCalcOreInterne(op) {
  if (!op) return 0;
  const q = Number(op.quantita || 0);
  const fasi = opFasiPianif(op);
  if (fasi.length === 0) {
    const tuttaFuori = (state.opFornitori || []).some(r => r.operazione_id === op.id && !r.fase_id);
    return tuttaFuori && !lavorataAncheInCasa(op) ? 0 : opCalcOre(op);
  }
  const fuori = new Set((state.opFornitori || [])
    .filter(r => r.operazione_id === op.id && r.fase_id).map(r => r.fase_id));
  const minInt = fasi.filter(f => !fuori.has(f.id))
    .reduce((s, f) => s + (Number(f.minuti_unitari) || 0), 0);
  return (q * minInt) / 60;
}
// Minuti/pezzo "effettivi" per la pianificazione: somma delle fasi se presenti,
// altrimenti il minuti_unitari (tempo pagato). Il pagato resta solo budget.
function opMinutiEffettivi(op) {
  const fasi = opFasiPianif(op);
  if (fasi.length) return fasi.reduce((s, f) => s + (Number(f.minuti_unitari) || 0), 0);
  const budget = Number((op && op.minuti_unitari) || 0);
  if (budget > 0) return budget;
  // Fasi incomplete E budget commessa a 0: meglio una stima parziale (somma dei
  // minuti delle fasi già compilate) che zero, altrimenti la commessa "non
  // pesa" su nessuno nel calcolo del carico.
  return opFasiOf(op).reduce((s, f) => s + (Number(f.minuti_unitari) || 0), 0);
}
// Modalità fasi: PER ORA tutte SEQUENZIALI (parallelo disattivato su richiesta).
// Unico interruttore: vale per nuove, auto-generate ed esistenti, senza
// migrazioni di dati. Per riattivare il parallelo in futuro:
//   return !!op.fasi_sequenziali;
function opSequenziale(op) { return true; }
// Assegnatari di una fase: i suoi addetti/fornitori (per fase_id). Se la fase
// non ne ha di propri, ripiega sugli assegnatari "a tutta la commessa" (fase_id nullo).
// ⚠⚠ I FORNITORI NON PIANIFICANO PIU' (18 nov, Nico: "nel gantt puoi
// toglierli del tutto"). Non danno capacita' e non dividono la quota degli
// operai: il calendario va per i NOSTRI addetti. `fornitori` resta nella
// forma (sempre vuoto) perche' tutti i chiamanti lo destrutturano.
// I fornitori della commessa stanno nel Ciclo produttivo e nel Consuntivo.
function faseAssegnatari(op, faseId) {
  const add = (state.opAddetti || []).filter(r => r.operazione_id === op.id && r.fase_id === faseId).map(r => r.utente_id);
  if (add.length === 0) {
    const addC = (state.opAddetti || []).filter(r => r.operazione_id === op.id && r.fase_id == null).map(r => r.utente_id);
    return { addetti: addC, fornitori: [] };
  }
  return { addetti: add, fornitori: [] };
}
// Inizio/fine di una singola fase (a ritroso / in avanti), con fallback 8h/giorno
// se la fase non ha capacità (nessun assegnatario).
function inizioPerFase(scadenzaIso, oreFase, addetti, fornitori) {
  if (oreFase <= 0) return scadenzaIso;
  if (addetti.length > 0 || fornitori.length > 0) return indietroOreCapacita(scadenzaIso, oreFase, addetti, fornitori);
  const giorni = Math.ceil(oreFase / 8);
  return giorni <= 0 ? scadenzaIso : indietroGiorniLavorativi(scadenzaIso, giorni);
}
function finePerFase(inizioIso, oreFase, addetti, fornitori) {
  if (oreFase <= 0) return inizioIso;
  if (addetti.length > 0 || fornitori.length > 0) return avantiOreCapacita(inizioIso, oreFase, addetti, fornitori);
  const giorni = Math.ceil(oreFase / 8);
  return giorni <= 0 ? inizioIso : avantiGiorniLavorativi(inizioIso, giorni);
}

// ── Inizio/fine di UNA fase: durata = minuti/pz × pezzi sulla capacità degli
// assegnatari. Vale anche per il terzista: il fornitore non carica i TUOI
// operatori (capacità separata), ma la durata scala coi pezzi. Senza minuti la
// fase non sposta nulla.
function faseInizio(op, fase, fineIso, pezzi) {
  const minuti = Number(fase.minuti_unitari) || 0;
  if (minuti <= 0) return fineIso;
  const { addetti, fornitori } = faseAssegnatari(op, fase.id);
  return inizioPerFase(fineIso, (pezzi * minuti) / 60, addetti, fornitori);
}
function faseFine(op, fase, inizioIso, pezzi) {
  const minuti = Number(fase.minuti_unitari) || 0;
  if (minuti <= 0) return inizioIso;
  const { addetti, fornitori } = faseAssegnatari(op, fase.id);
  return finePerFase(inizioIso, (pezzi * minuti) / 60, addetti, fornitori);
}

function opCalcOre(op) {
  return ((op.quantita || 0) * opMinutiEffettivi(op)) / 60;
}

// ── Tappa 7: suggerimento minuti/pezzo per fase dallo storico ──────────
// Media storica dei minuti/pezzo per (articolo, tipo lavorazione), dal
// consuntivo: somma delle durate delle sessioni CHIUSE di quel tipo sulle
// commesse di quell'articolo, diviso i pezzi prodotti di quelle commesse.
// Il match è per tipo_lavorazione_id (stabile su tutto lo storico, anche
// pre-fasi). Ritorna { minPz, nSessioni, nCommesse } o null se non c'è storico.

// Finestra della media: contano solo le ultime N commesse chiuse per
// (articolo, tipo). 5 = assorbe una commessa storta senza restare ancorata
// al passato; ritoccare qui se serve più reattività (3) o stabilità (10).
const MEDIA_ULTIME_COMMESSE = 5;
function storicoMinutiPz(articoloId, tipoLavId) {
  if (!articoloId || !tipoLavId) return null;
  const opIds = new Set((state.operazioni || [])
    .filter(o => o.articolo_id === articoloId).map(o => o.id));
  if (opIds.size === 0) return null;
  // Raggruppo i secondi delle sessioni CHIUSE per commessa.
  const secPerOp = {}, nSessPerOp = {};
  (state.sessioni || []).forEach(s => {
    if (!s.fine || s.tipo_lavorazione_id !== tipoLavId || !opIds.has(s.operazione_id)) return;
    secPerOp[s.operazione_id] = (secPerOp[s.operazione_id] || 0) + (Number(s.durata_secondi) || 0);
    nSessPerOp[s.operazione_id] = (nSessPerOp[s.operazione_id] || 0) + 1;
  });
  // Una commessa entra nello storico se è 'spedita' O 'completata': le ORE
  // si consolidano alla chiusura del lavoro (completata), la spedizione è
  // logistica e non cambia più i timbri. Le commesse ancora in lavorazione
  // restano fuori (dati parziali).
  // FINESTRA: contano solo le ULTIME N chiuse (le più recenti per data di
  // consegna/scadenza). Quando una lavorazione migliora, i tempi vecchi
  // escono dalla media da soli — niente da cancellare.
  const candidate = [];
  Object.keys(secPerOp).forEach(id => {
    const op = (state.operazioni || []).find(o => o.id === id);
    if (!op || (op.stato !== 'spedita' && op.stato !== 'completata')) return;
    const prod = quantitaConsegnata(id);
    const pz = prod > 0 ? prod : Number(op.quantita || 0);
    if (pz <= 0) return;
    candidate.push({ sec: secPerOp[id], pz, nSess: nSessPerOp[id],
      data: op.consegnato_il || op.scadenza || '' });
  });
  candidate.sort((a, b) => String(b.data).localeCompare(String(a.data)));
  const finestra = candidate.slice(0, MEDIA_ULTIME_COMMESSE);
  let totSec = 0, pezzi = 0, nSessioni = 0;
  finestra.forEach(c => { totSec += c.sec; pezzi += c.pz; nSessioni += c.nSess; });
  if (totSec <= 0 || pezzi <= 0) return null;
  return { minPz: (totSec / 60) / pezzi, nSessioni, nCommesse: finestra.length };
}

// ── Fasi EFFETTIVE di un articolo (per le commesse nuove) ──────────────
// La media storica (spedite+completate) è il valore VIVO: si allarga o si
// restringe da sola a ogni commessa chiusa, niente da ricopiare a mano in
// anagrafica. Il template resta il valore di partenza per i tipi senza
// storico. Ordine: quello del template; i tipi solo-storico in coda
// (ordine dei tipi di lavorazione).
// Ritorna [{ tipo_lavorazione_id, minuti_unitari, fonte:'storico'|'template', nCommesse }]
function fasiEffettiveArticolo(articoloId) {
  const art = (state.articoli || []).find(a => a.id === articoloId);
  if (!art) return [];
  const out = [];
  const visti = new Set();
  // Una voce `escluso:true` e una fase TOLTA A MANO dalla scheda prodotto:
  // ha storico, ma chi conosce il pezzo ha detto che non si fa piu'. Senza
  // questa riga il ciclo qui sotto la rimetterebbe dallo storico a ogni
  // apertura, e il ✕ della scheda non avrebbe effetto (mail Cocco, 1 ott).
  const tutte = Array.isArray(art.fasi) ? art.fasi : [];
  tutte.forEach(f => { if (f && f.escluso && f.tipo_lavorazione_id) visti.add(f.tipo_lavorazione_id); });
  const tmpl = tutte.filter(f => f && !f.escluso).slice()
    .sort((a, b) => (a.ordine || 0) - (b.ordine || 0));
  tmpl.forEach(f => {
    if (!f.tipo_lavorazione_id || visti.has(f.tipo_lavorazione_id)) return;
    visti.add(f.tipo_lavorazione_id);
    const st = storicoMinutiPz(articoloId, f.tipo_lavorazione_id);
    if (st && st.minPz > 0) {
      out.push({ tipo_lavorazione_id: f.tipo_lavorazione_id,
        minuti_unitari: Math.round(st.minPz * 10) / 10, fonte: 'storico', nCommesse: st.nCommesse });
    } else {
      out.push({ tipo_lavorazione_id: f.tipo_lavorazione_id,
        minuti_unitari: Number(f.minuti_unitari) || 0, fonte: 'template', nCommesse: 0 });
    }
  });
  (state.tipiLav || [])
    .filter(t => t.attivo !== false)
    .sort((a, b) => (a.ordine || 0) - (b.ordine || 0))
    .forEach(t => {
      if (visti.has(t.id)) return;
      const st = storicoMinutiPz(articoloId, t.id);
      if (st && st.minPz > 0) {
        visti.add(t.id);
        out.push({ tipo_lavorazione_id: t.id,
          minuti_unitari: Math.round(st.minPz * 10) / 10, fonte: 'storico', nCommesse: st.nCommesse });
      }
    });
  return out;
}

// ── SCHEMA RIUSABILE: dato-storia di entità + render timeline ───────────────
// Pensati per traslocare in core.js tali e quali: leggono solo `state`, niente
// dipendenze dal contesto chiamante.

// DATO sorgente dietro la media storica di una fase. Replica ESATTA della
// logica di storicoMinutiPz (media pesata = secondi totali / pezzi totali sulle
// sole spedite+completate) ma restituisce anche il dettaglio per-commessa, così il
// drill-down quadra col numero mostrato. È questa la funzione-dato che domani
// riusano cliente/fornitore/operatore.
function datiStoricoFase(articoloId, tipoLavId) {
  if (!articoloId || !tipoLavId) return null;
  const opIds = new Set((state.operazioni || [])
    .filter(o => o.articolo_id === articoloId).map(o => o.id));
  if (opIds.size === 0) return null;
  const secPerOp = {}, nSessPerOp = {};
  (state.sessioni || []).forEach(s => {
    if (!s.fine || s.tipo_lavorazione_id !== tipoLavId || !opIds.has(s.operazione_id)) return;
    secPerOp[s.operazione_id] = (secPerOp[s.operazione_id] || 0) + (Number(s.durata_secondi) || 0);
    nSessPerOp[s.operazione_id] = (nSessPerOp[s.operazione_id] || 0) + 1;
  });
  let righe = [];
  Object.keys(secPerOp).forEach(id => {
    const op = (state.operazioni || []).find(o => o.id === id);
    if (!op || (op.stato !== 'spedita' && op.stato !== 'completata')) return;
    const prod = quantitaConsegnata(id);
    const pz = prod > 0 ? prod : Number(op.quantita || 0);
    if (pz <= 0) return;
    const sec = secPerOp[id];
    righe.push({
      opId: id,
      label: op.numero_ordine || op.numero_op || op.riferimento_cliente || ('#' + String(id).slice(0, 6)),
      data: op.consegnato_il || op.scadenza || null,
      pezzi: pz, sec, minPz: (sec / 60) / pz, nSess: nSessPerOp[id],
    });
  });
  // Stessa FINESTRA di storicoMinutiPz: solo le ultime N chiuse. Il
  // drill-down mostra esattamente le commesse che compongono il numero.
  righe.sort((x, y) => String(y.data || '').localeCompare(String(x.data || '')));
  righe = righe.slice(0, MEDIA_ULTIME_COMMESSE);
  let totSec = 0, pezzi = 0, nSessioni = 0;
  righe.forEach(r => { totSec += r.sec; pezzi += r.pezzi; nSessioni += r.nSess; });
  if (totSec <= 0 || pezzi <= 0) return null;
  return { righe, minPz: (totSec / 60) / pezzi, nSessioni, nCommesse: righe.length, pezzi, debole: righe.length <= 1 };
}

// COMPONENTE riusabile: header aggregato cliccabile che espande/comprime un
// elenco di righe sorgente. Generico: riceve testo già pronto, non sa cosa
// rappresentano le righe. opts: { sommario, righe:[{titolo,meta,valore}],
//   debole?, apertaDiDefault?, vuoto? }
function entityTimeline(opts = {}) {
  const righe = opts.righe || [];
  let aperta = !!opts.apertaDiDefault;
  const det = el('div', { class:'etl-det', style: aperta ? '' : 'display:none;' });
  const caret = el('span', { class:'etl-caret' }, aperta ? '▾' : '▸');
  const head = el('button', {
    type:'button', class:'etl-head' + (opts.debole ? ' debole' : ''),
    onclick: () => { aperta = !aperta; det.style.display = aperta ? '' : 'none'; caret.textContent = aperta ? '▾' : '▸'; },
  },
    caret,
    el('span', { class:'etl-sommario' }, opts.sommario || ''),
    opts.debole ? el('span', { class:'etl-debole' }, '⚠ debole') : null,
  );
  if (righe.length === 0) {
    det.append(el('div', { class:'etl-vuoto' }, opts.vuoto || 'Nessun dato.'));
  } else {
    righe.forEach(r => det.append(el('div', { class:'etl-riga' },
      el('div', { class:'etl-riga-main' },
        el('span', { class:'etl-titolo' }, r.titolo || ''),
        r.meta ? el('span', { class:'etl-meta' }, r.meta) : null),
      (r.valore != null) ? el('span', { class:'etl-valore' }, r.valore) : null,
    )));
  }
  return el('div', { class:'etl' }, head, det);
}

// Ore di lavoro RESIDUO: pezzi ancora da produrre × minuti_unitari.
// Usata dove serve "quanto lavoro c'è davanti" (carico, calcolo inizio):
// se ho già prodotto parte dell'ordine (lotti in `consegne_commessa`),
// quel lavoro è fatto.
// NON usare per confronti preventivo/consuntivo nel modal — lì serve il
// totale ordinato (vedi opCalcOre). Mai negativa.
function opCalcOreResidue(op) {
  if (!op) return 0;
  const qtaOrd = Number(op.quantita || 0);
  const qtaConsegnata = (typeof quantitaConsegnata === 'function')
    ? quantitaConsegnata(op.id) : 0;
  const residua = Math.max(0, qtaOrd - qtaConsegnata);
  return (residua * opMinutiEffettivi(op)) / 60;
}

// Calcola ore reali consuntivate (somma sessioni chiuse + sessioni aperte stimate)
function opCalcOreReali(op) {
  let totSec = 0;
  state.sessioni.forEach(s => {
    if (s.operazione_id !== op.id) return;
    if (s.fine) {
      totSec += (s.durata_secondi || 0);
    } else {
      // Sessione aperta: calcola fino ad ora
      totSec += Math.max(0, Math.floor((Date.now() - new Date(s.inizio).getTime()) / 1000));
    }
  });
  return totSec / 3600;
}

// Tolleranza di sforo (in ore), criterio UNICO per tutto il sistema.
// È il MAGGIORE tra un minimo assoluto (assorbe il rumore delle timbrature:
// secondi, micro-scarti — costante a prescindere dalla dimensione) e una
// percentuale del budget (dà respiro proporzionale alle commesse grandi).
// Un consuntivo è "sforo" solo se supera il budget di più di questo.
const TOLL_MIN_ORE = 0.05;   // ~3 minuti
const TOLL_PERC    = 0.02;   // 2% del budget
function tolleranzaOre(base) {
  return Math.max(TOLL_MIN_ORE, (Number(base) || 0) * TOLL_PERC);
}
// ── Ore di una SINGOLA fase ────────────────────────────────────────────
// Preventivo: quantità × minuti unitari della fase.
function faseCalcOre(op, fase) {
  return ((op.quantita || 0) * (Number(fase?.minuti_unitari) || 0)) / 60;
}
// Consuntivo: sessioni della commessa attribuibili alla fase. Match per
// fase_id quando presente (sessioni nuove); ripiego sul tipo di lavorazione
// per le sessioni storiche registrate prima dell'introduzione di fase_id.
function faseSessioneMatch(s, fase) {
  if (!fase) return false;
  if (s.fase_id) return s.fase_id === fase.id;
  return s.tipo_lavorazione_id === fase.tipo_lavorazione_id;
}
function faseCalcOreReali(op, fase) {
  let totSec = 0;
  state.sessioni.forEach(s => {
    if (s.operazione_id !== op.id || !faseSessioneMatch(s, fase)) return;
    if (s.fine) totSec += (s.durata_secondi || 0);
    else totSec += Math.max(0, Math.floor((Date.now() - new Date(s.inizio).getTime()) / 1000));
  });
  return totSec / 3600;
}
function opCalcInizio(op, addettiOverride, fornitoriOverride, pezziOverride) {
  if (!op.scadenza) return null;

  // ── Calcolo PER FASE ──────────────────────────────────────────────
  // Solo se la commessa ha fasi e NON stiamo usando override (gli override
  // servono all'anteprima di una commessa non ancora salvata, dove
  // l'assegnazione per fase non è ancora su DB: lì resta il calcolo aggregato).
  const fasi = opFasiPianif(op);
  if (fasi.length && !addettiOverride && !fornitoriOverride) {
    const pezzi = (pezziOverride != null) ? pezziOverride
      : (op.inizio_manuale
        ? Number(op.quantita || 0)
        : Math.max(0, Number(op.quantita || 0) - ((typeof quantitaConsegnata === 'function') ? quantitaConsegnata(op.id) : 0)));
    if (pezzi <= 0) return op.scadenza;

    if (opSequenziale(op)) {
      // Catena a ritroso: l'ultima fase finisce alla scadenza, il suo inizio
      // diventa la "scadenza" della fase precedente, e così via.
      let cursore = op.scadenza;
      for (let i = fasi.length - 1; i >= 0; i--) {
        cursore = faseInizio(op, fasi[i], cursore, pezzi);
      }
      return cursore;
    }
    // Parallelo: ogni fase a ritroso dalla scadenza; inizio = il più vecchio.
    let minInizio = op.scadenza;
    fasi.forEach(f => {
      const ore = (pezzi * (Number(f.minuti_unitari) || 0)) / 60;
      const { addetti, fornitori } = faseAssegnatari(op, f.id);
      const ini = inizioPerFase(op.scadenza, ore, addetti, fornitori);
      if (ini < minInizio) minInizio = ini;
    });
    return minInizio;
  }

  // ── Calcolo AGGREGATO (nessuna fase, oppure anteprima con override) ──
  // Se l'admin ha bloccato manualmente l'inizio, calcoliamo sulle ore TOTALI;
  // altrimenti sulle ore RESIDUE (tiene conto del lavoro già prodotto).
  const ore = (pezziOverride != null) ? (pezziOverride * opMinutiEffettivi(op)) / 60
    : (op.inizio_manuale ? opCalcOre(op) : opCalcOreResidue(op));
  if (ore <= 0) return op.scadenza;

  let addetti = addettiOverride;
  if (!addetti) {
    addetti = (typeof getOperazioneAddetti === 'function') ? getOperazioneAddetti(op.id) : [];
  }
  // I fornitori non pianificano (vedi faseAssegnatari): `fornitoriOverride`
  // resta nella firma per i chiamanti, e non conta.
  if (addetti.length > 0) {
    return indietroOreCapacita(op.scadenza, ore, addetti, []);
  }
  const giorni = Math.ceil(ore / 8);
  if (giorni <= 0) return op.scadenza;
  return indietroGiorniLavorativi(op.scadenza, giorni);
}

// Data di inizio EFFETTIVA di una commessa:
// se è stata impostata una data manuale, vale quella; altrimenti il calcolo.
// È questa la funzione da usare ovunque serva "quando inizia davvero".
function opInizio(op) {
  if (op && op.inizio_manuale) return op.inizio_manuale;
  return opCalcInizio(op);
}

// Data di FINE lavoro a partire da un inizio dato. Speculare a opCalcInizio:
// usa lo stesso volume di ore (totali se inizio manuale, residue se automatico)
// e la stessa capacità (addetti/fornitori, con fallback a giorni da 8h). Serve
// al Gantt per disegnare la barra lunga quanto il LAVORO, ancorata all'inizio,
// invece di stiracchiarla fino alla scadenza (che con inizio manuale è arbitraria).
function opFineLavoro(op, inizioIso) {
  if (!op || !inizioIso) return (op && op.scadenza) || inizioIso;

  const fasi = opFasiPianif(op);
  if (fasi.length) {
    const pezzi = op.inizio_manuale
      ? Number(op.quantita || 0)
      : Math.max(0, Number(op.quantita || 0) - ((typeof quantitaConsegnata === 'function') ? quantitaConsegnata(op.id) : 0));
    if (pezzi <= 0) return inizioIso;

    if (opSequenziale(op)) {
      // Catena in avanti: ogni fase parte dove finisce la precedente.
      let cursore = inizioIso;
      fasi.forEach(f => {
        cursore = faseFine(op, f, cursore, pezzi);
      });
      return cursore;
    }
    // Parallelo: la fine è quella della fase più lunga partendo dall'inizio.
    let maxFine = inizioIso;
    fasi.forEach(f => {
      const ore = (pezzi * (Number(f.minuti_unitari) || 0)) / 60;
      const { addetti, fornitori } = faseAssegnatari(op, f.id);
      const fine = finePerFase(inizioIso, ore, addetti, fornitori);
      if (fine > maxFine) maxFine = fine;
    });
    return maxFine;
  }

  // ── aggregato (nessuna fase) ──
  const ore = op.inizio_manuale ? opCalcOre(op) : opCalcOreResidue(op);
  if (ore <= 0) return inizioIso;
  let addetti = (typeof getOperazioneAddetti === 'function') ? getOperazioneAddetti(op.id) : [];
  if (addetti.length > 0) {
    return avantiOreCapacita(inizioIso, ore, addetti, []);
  }
  const giorni = Math.ceil(ore / 8);
  if (giorni <= 0) return inizioIso;
  return avantiGiorniLavorativi(inizioIso, giorni);
}

// Finestre temporali di ogni fase di una commessa: { faseId: {inizio, fine,
// ordine, tipo_lavorazione_id} }. Usa la stessa logica del motore: sequenziale
// = catena a ritroso dalla scadenza; parallelo = ogni fase a ritroso per sé.
// Serve al Gantt per posizionare la barra di ciascun addetto sulla SUA fase.
function opFasiWindows(op, pezziOverride) {
  const fasi = opFasiPianif(op);
  if (!fasi.length || !op.scadenza) return {};
  const pezzi = (pezziOverride != null) ? pezziOverride
    : (op.inizio_manuale
      ? Number(op.quantita || 0)
      : Math.max(0, Number(op.quantita || 0) - ((typeof quantitaConsegnata === 'function') ? quantitaConsegnata(op.id) : 0)));
  const out = {};
  if (opSequenziale(op)) {
    let cursore = op.scadenza;
    for (let i = fasi.length - 1; i >= 0; i--) {
      const f = fasi[i];
      const inizio = faseInizio(op, f, cursore, pezzi);
      out[f.id] = { inizio, fine: cursore, ordine: f.ordine, tipo_lavorazione_id: f.tipo_lavorazione_id };
      cursore = inizio;
    }
  } else {
    fasi.forEach(f => {
      const ore = (pezzi * (Number(f.minuti_unitari) || 0)) / 60;
      const { addetti, fornitori } = faseAssegnatari(op, f.id);
      const inizio = inizioPerFase(op.scadenza, ore, addetti, fornitori);
      out[f.id] = { inizio, fine: op.scadenza, ordine: f.ordine, tipo_lavorazione_id: f.tipo_lavorazione_id };
    });
  }
  return out;
}
function opIsRitardo(op) {
  if (op.stato === 'spedita' || op.stato === 'completata') return false;
  if (!op.scadenza) return false;
  const oggi = toLocalISO(new Date());
  return op.scadenza < oggi;
}

/* ───────────────────────────────────────────────────────────────── */

// Distribuisce le ore di un addetto sui giorni lavorativi di [inizio, scadenza].
function distribuisciOreOperazione(inizioIso, scadenzaIso, oreAddetto) {
  const giorniLav = [];
  const d = parseISODate(inizioIso);
  const fine = parseISODate(scadenzaIso);
  let guard = 0;
  while (d <= fine && guard < 1500) {
    if (!isGiornoNonLavorativo(d)) giorniLav.push(toLocalISO(d));
    d.setDate(d.getDate() + 1);
    guard++;
  }
  const mappa = {};
  if (giorniLav.length === 0) return mappa;
  const orePerGiorno = oreAddetto / giorniLav.length;
  giorniLav.forEach(iso => { mappa[iso] = orePerGiorno; });
  return mappa;
}

// ────────────────────────────────────────────────────────────
// CARICO UTENTE NEL RANGE (helper riutilizzabile)
// ────────────────────────────────────────────────────────────
// Calcola il carico % di un utente in una finestra temporale.
// Modello: ore residue distribuite sui giorni lavorativi, divise per il
// numero di addetti. Coerente con opCalcInizio e indietroOreCapacita.
//
// Returns: { oreCarico, oreCapacita, perc, livello }
//   livello: 'libero' | 'normale' | 'pieno' | 'sovraccarico'
// Calcola i pesi di ripartizione di una commessa tra addetti e fornitori.
// Modello: ogni entità riceve quota proporzionale al proprio peso di capacità.
//   - Addetto interno → peso 1.0 (capacità piena)
//   - Fornitore → peso = allocazione
// Ritorna: { totale, addetti: Map<utente_id, peso>, fornitori: Map<azienda_id, peso> }
// Usato da calcolaCaricoUtenteRange e dalle quote del Gantt,
// così la ripartizione è SEMPRE coerente: l'aggiunta di un fornitore alleggerisce
// gli addetti, e viceversa.
function pesiEntitaCommessa(opId) {
  const addetti = getOperazioneAddetti(opId);
  const fornitoriRows = [];   // i fornitori non pianificano (vedi faseAssegnatari)
  const pesiAdd = new Map();
  const pesiFor = new Map();
  let totale = 0;
  addetti.forEach(uid => {
    pesiAdd.set(uid, 1.0);
    totale += 1.0;
  });
  const azViste = new Set();
  fornitoriRows.forEach(r => {
    if (azViste.has(r.azienda_id)) return; // un fornitore pesa 1 volta, anche se su più fasi
    azViste.add(r.azienda_id);
    const az = state.aziende.find(a => a.id === r.azienda_id);
    if (!az) return;
    const peso = Number(r.allocazione != null ? r.allocazione : 1.0);
    pesiFor.set(r.azienda_id, peso);
    totale += peso;
  });
  return { totale, addetti: pesiAdd, fornitori: pesiFor };
}

//   perc: 0..N (può superare 1 in caso di sovraccarico)
function calcolaCaricoUtenteRange(uid, isoStart, isoEnd) {
  // Capacità: giorni lavorativi nel range × 8h
  let giorniLav = 0;
  const d = parseISODate(isoStart);
  const fine = parseISODate(isoEnd);
  let guard = 0;
  while (d <= fine && guard < 1500) {
    if (!isGiornoNonLavorativo(d)) giorniLav++;
    d.setDate(d.getDate() + 1);
    guard++;
  }
  const oreCapacita = giorniLav * 8;

  // Sottrai le ore di assenze valide nel range (ferie, permessi, malattia…)
  let oreAssenze = 0;
  state.assenze.forEach(a => {
    if (a.utente_id !== uid) return;
    if (a.stato !== 'valida') return;
    if (a.data < isoStart || a.data > isoEnd) return;
    oreAssenze += Number(a.ore) || 0;
  });
  const capacitaNetta = Math.max(0, oreCapacita - oreAssenze);

  // Carico: ore residue ripartite tra addetti+fornitori proporzionalmente
  // ai loro pesi. Un addetto su una commessa con anche fornitori vede ridurre
  // la sua quota (perché i fornitori coprono parte del lavoro).
  let oreCarico = 0;
  state.operazioni
    // OCCUPAZIONE PIANIFICATA: tutte le commesse con scadenza la cui finestra
    // cade nel periodo, a prescindere dallo stato. Conta le ore PREVISTE intere
    // (quantità piena), non il residuo: così completare un lavoro non svuota il
    // periodo in cui è stato fatto. La selezione la fa la sovrapposizione
    // finestra-periodo più sotto.
    .filter(o => o.scadenza)
    .forEach(o => {
      // Ramo per-fase SOLO se le fasi sono complete (pianificabili): se anche
      // una fase è a minuti 0, opFasiWindows tornerebbe vuoto → useremmo
      // l'aggregato (qui fasi = [] → si va sull'else col budget).
      const fasi = opFasiPianif(o);
      const mieRighe = (state.opAddetti || []).filter(r => r.operazione_id === o.id && r.utente_id === uid);
      if (!mieRighe.length) return;
      const pezzi = Number(o.quantita || 0); // pieni, non residui (occupazione pianificata)
      // Fasi specifiche dell'utente (fase_id valido e ancora esistente)
      const mieFasi = fasi.length ? mieRighe.map(r => r.fase_id).filter(fid => fid && fasi.some(f => f.id === fid)) : [];

      if (fasi.length && mieFasi.length) {
        // ── Carico PER FASE: solo le ore delle fasi dell'utente, sulla loro finestra ──
        if (pezzi <= 0) return;
        const windows = opFasiWindows(o, pezzi);
        const visti = new Set();
        mieFasi.forEach(fid => {
          if (visti.has(fid)) return;
          visti.add(fid);
          const f = fasi.find(x => x.id === fid);
          const w = windows[fid];
          if (!f || !w) return;
          const oreFase = (pezzi * (Number(f.minuti_unitari) || 0)) / 60;
          if (oreFase <= 0) return;
          // Peso della fase: addetti (1 cad.) + fornitori (allocazione)
          const { addetti, fornitori } = faseAssegnatari(o, fid);
          let totFase = addetti.length * 1.0;
          fornitori.forEach(fr => { totFase += Number(fr.allocazione != null ? fr.allocazione : 1.0); });
          if (totFase <= 0) return;
          const quota = oreFase * (1.0 / totFase);
          const distrib = distribuisciOreOperazione(w.inizio, w.fine, quota);
          Object.keys(distrib).forEach(iso => {
            if (iso >= isoStart && iso <= isoEnd) oreCarico += distrib[iso];
          });
        });
      } else {
        // ── Aggregato (nessuna fase, o assegnato a livello commessa) ──
        const pesi = pesiEntitaCommessa(o.id);
        const pesoUtente = pesi.addetti.get(uid);
        if (!pesoUtente || pesi.totale <= 0) return;
        const oreTot = opCalcOre(o); // ore PREVISTE intere (non residue)
        if (oreTot <= 0) return;
        const inizio = o.inizio_manuale || opCalcInizio(o, null, null, pezzi); // finestra pianificata
        if (!inizio) return;
        if (o.scadenza < isoStart || inizio > isoEnd) return;
        const orePerAddetto = oreTot * (pesoUtente / pesi.totale);
        const distrib = distribuisciOreOperazione(inizio, o.scadenza, orePerAddetto);
        Object.keys(distrib).forEach(iso => {
          if (iso >= isoStart && iso <= isoEnd) oreCarico += distrib[iso];
        });
      }
    });

  const perc = capacitaNetta > 0 ? (oreCarico / capacitaNetta) : 0;
  let livello;
  if (perc < 0.60) livello = 'libero';
  else if (perc < 0.95) livello = 'normale';
  else if (perc < 1.10) livello = 'pieno';
  else livello = 'sovraccarico';

  return { oreCarico, oreCapacita: capacitaNetta, perc, livello };
}

// ════════════════════════════════════════════════════════════
// QUOTE PER-OPERATORE (Gantt): la SUA parte, non l'intera fase
// ════════════════════════════════════════════════════════════
// Ore di UN addetto su una fase: ore intere della fase divise per il peso
// totale degli assegnatari (addetti = 1, fornitori = allocazione).
// Stessa ripartizione di calcolaCaricoUtenteRange: barre e carico% coerenti.
function faseQuotaOreAddetto(op, fase) {
  const pezzi = Number(op && op.quantita || 0);
  const oreFase = (pezzi * (Number(fase && fase.minuti_unitari) || 0)) / 60;
  if (oreFase <= 0) return 0;
  const { addetti, fornitori } = faseAssegnatari(op, fase.id);
  let tot = addetti.length * 1.0;
  fornitori.forEach(fr => { tot += Number(fr.allocazione != null ? fr.allocazione : 1.0); });
  return tot > 0 ? oreFase / tot : oreFase;
}
// Quota dell'utente sulle ore INTERE della commessa (modello aggregato,
// per chi è assegnato "a tutta la commessa").
function opQuotaOreUtente(op, uid) {
  const pesi = pesiEntitaCommessa(op.id);
  const peso = pesi.addetti.get(uid);
  if (!peso || pesi.totale <= 0) return opCalcOre(op);
  return opCalcOre(op) * (peso / pesi.totale);
}
// Consuntivo dei SOLI timbri dell'utente sulla commessa / sulla fase.
function opCalcOreRealiUtente(op, uid) {
  let sec = 0;
  state.sessioni.forEach(s => {
    if (s.operazione_id !== op.id || s.utente_id !== uid) return;
    sec += s.fine ? (s.durata_secondi || 0)
      : Math.max(0, Math.floor((Date.now() - new Date(s.inizio).getTime()) / 1000));
  });
  return sec / 3600;
}
function faseCalcOreRealiUtente(op, fase, uid) {
  let sec = 0;
  state.sessioni.forEach(s => {
    if (s.operazione_id !== op.id || s.utente_id !== uid || !faseSessioneMatch(s, fase)) return;
    sec += s.fine ? (s.durata_secondi || 0)
      : Math.max(0, Math.floor((Date.now() - new Date(s.inizio).getTime()) / 1000));
  });
  return sec / 3600;
}
// ════════════════════════════════════════════════════════════
// LIVELLAMENTO RISORSE (v1) — fila del lavoro residuo per operatore
// ════════════════════════════════════════════════════════════
// Mette in fila il lavoro RESIDUO di un operatore in avanti da oggi, senza
// sovrapposizioni. SOLO VISTA: nessuna data scritta su DB, si ricalcola a
// ogni render. Ordine fila: priorità manuale (numero basso = prima, chi non
// ce l'ha va in coda), scadenza a pareggio; dentro la stessa commessa le
// fasi restano nel loro ordine. Una fase alla volta, senza spezzarla.
// Capacità: 8h/giorno lavorativo meno le assenze valide dell'operatore.
// Esclude dipendenze incrociate tra operatori (v1): la fase di Tizio non
// aspetta che Caio finisca la precedente.
//
// Ritorna una mappa: chiave 'opId' (assegnazione a tutta la commessa)
// oppure 'opId|faseId' (assegnazione per fase) →
//   { inizio, fine, ore, scadenza, sfora, giorniSforo }
function livellaOperatore(uid, oggiIso) {
  const oggi = oggiIso || toLocalISO(new Date());

  // ── 1. Raccogli il lavoro residuo dell'operatore ──
  const items = [];
  (state.operazioni || []).forEach(o => {
    if (!o.scadenza) return;
    if (o.stato === 'spedita' || o.stato === 'completata') return;
    const mieRighe = (state.opAddetti || []).filter(r => r.operazione_id === o.id && r.utente_id === uid);
    if (!mieRighe.length) return;
    const pezzi = Math.max(0, Number(o.quantita || 0)
      - ((typeof quantitaConsegnata === 'function') ? quantitaConsegnata(o.id) : 0));
    if (pezzi <= 0) return;

    const fasi = opFasiPianif(o);
    const mieFasi = fasi.length
      ? mieRighe.map(r => r.fase_id).filter(fid => fid && fasi.some(f => f.id === fid))
      : [];

    if (fasi.length && mieFasi.length) {
      // Per fase: quota dell'operatore = ore fase / peso totale degli
      // assegnatari (stessa ripartizione di calcolaCaricoUtenteRange).
      const visti = new Set();
      mieFasi.forEach(fid => {
        if (visti.has(fid)) return;
        visti.add(fid);
        const f = fasi.find(x => x.id === fid);
        const oreFase = (pezzi * (Number(f.minuti_unitari) || 0)) / 60;
        if (oreFase <= 0) return;
        const { addetti, fornitori } = faseAssegnatari(o, fid);
        let totFase = addetti.length * 1.0;
        fornitori.forEach(fr => { totFase += Number(fr.allocazione != null ? fr.allocazione : 1.0); });
        items.push({ op: o, faseId: fid, ordineFase: Number(f.ordine) || 0,
          ore: totFase > 0 ? oreFase / totFase : oreFase });
      });
    } else {
      // Aggregato (nessuna fase, o assegnato a tutta la commessa)
      const pesi = pesiEntitaCommessa(o.id);
      const pesoUtente = pesi.addetti.get(uid);
      if (!pesoUtente || pesi.totale <= 0) return;
      const ore = opCalcOreResidue(o) * (pesoUtente / pesi.totale);
      if (ore <= 0) return;
      items.push({ op: o, faseId: null, ordineFase: 0, ore });
    }
  });

  // ── 2. Ordina la fila ──
  items.sort((x, y) => {
    if (x.op.id === y.op.id) return x.ordineFase - y.ordineFase;
    const pa = x.op.priorita, pb = y.op.priorita;
    const aHas = pa != null && pa !== '';
    const bHas = pb != null && pb !== '';
    if (aHas && bHas && Number(pa) !== Number(pb)) return Number(pa) - Number(pb);
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    const sa = x.op.scadenza || '9999', sb = y.op.scadenza || '9999';
    if (sa !== sb) return sa < sb ? -1 : 1;
    return x.ordineFase - y.ordineFase;
  });

  // ── 3. Accoda consumando la capacità giorno per giorno ──
  const capGiorno = (dObj) => {
    if (isGiornoNonLavorativo(dObj)) return 0;
    return Math.max(0, ORE_STANDARD_GIORNO - oreAssenzaUtenteGiorno(uid, toLocalISO(dObj)));
  };
  const out = {};
  const d = parseISODate(oggi);
  let guard = 0; // salvagente globale: max ~10 anni di calendario
  let capResidua = capGiorno(d);
  items.forEach(it => {
    let rest = it.ore;
    while (capResidua <= 1e-9 && guard < 3700) {
      d.setDate(d.getDate() + 1); capResidua = capGiorno(d); guard++;
    }
    const inizio = toLocalISO(d);
    while (rest > capResidua + 1e-9 && guard < 3700) {
      rest -= capResidua;
      do { d.setDate(d.getDate() + 1); capResidua = capGiorno(d); guard++; }
      while (capResidua <= 1e-9 && guard < 3700);
    }
    capResidua -= rest;
    const fine = toLocalISO(d);
    const sfora = fine > it.op.scadenza;
    let giorniSforo = 0;
    if (sfora) {
      const ds = parseISODate(it.op.scadenza);
      ds.setDate(ds.getDate() + 1);
      giorniSforo = contaGiorniLavorativi(toLocalISO(ds), fine);
    }
    out[it.op.id + (it.faseId ? '|' + it.faseId : '')] = {
      inizio, fine, ore: it.ore, scadenza: it.op.scadenza, sfora, giorniSforo,
    };
  });
  return out;
}

// ── Data REALISTICA per una commessa NUOVA (promessa onesta al cliente) ──
// Modello IN AVANTI: gli addetti scelti si liberano quando finisce la loro
// coda attuale (livellaOperatore, che rispetta ferie/chiusure/priorità);
// la commessa nuova parte dal più tardo dei "liberi" e le sue fasi corrono
// in catena sulla capacità della squadra scelta (assenze comprese).
// I fornitori aggiungono capacità e non hanno coda interna.
// fasiNuove: [{minuti_unitari}] · Ritorna { inizio, fine, oreTot, liberi } o null.
function stimaFineCommessaNuova(addettiIds, fornitoriRows, fasiNuove, pezzi, oggiIso) {
  const oggi = oggiIso || toLocalISO(new Date());
  const oreTot = (Number(pezzi) || 0)
    * (fasiNuove || []).reduce((s, f) => s + (Number(f.minuti_unitari) || 0), 0) / 60;
  if (oreTot <= 0) return null;
  if ((!addettiIds || !addettiIds.length) && (!fornitoriRows || !fornitoriRows.length)) return null;
  // Quando si libera ciascun addetto scelto (fine della sua coda attuale)
  const liberi = (addettiIds || []).map(uid => {
    const coda = livellaOperatore(uid, oggi);
    let libero = oggi;
    Object.values(coda).forEach(w => { if (w.fine > libero) libero = w.fine; });
    return { uid, libero };
  });
  // V1: squadra unita, fasi in catena → si parte quando è libero l'ULTIMO
  // (il giorno lavorativo successivo alla fine della sua coda).
  let inizio = oggi;
  liberi.forEach(l => { if (l.libero > inizio) inizio = l.libero; });
  if (inizio > oggi) inizio = avantiGiorniLavorativi(inizio, 1);
  const fine = avantiOreCapacita(inizio, oreTot, addettiIds || [], fornitoriRows || []);
  return { inizio, fine, oreTot, liberi };
}

// ── ANALISI CLIENTI: reale/pagato e ripartizione fasi (commesse CHIUSE) ──
// Per ogni cliente, sulle commesse spedite/completate con almeno 1h timbrata:
//  - rapporto ore reali / ore pagate: quanto sfora il prezzo, sistematicamente
//    (×1,45 = quel cliente costa il 45% più di quanto paga)
//  - €/ora incassati: ricavo ÷ ore timbrate, SOLO sulle commesse con prezzo
//    (stesso sottoinsieme sopra e sotto la frazione, altrimenti il numero
//    si sgonfia con le ore delle commesse senza prezzo)
//  - quota % media di ogni tipo di lavorazione, con deviazione standard
//    (deviazione alta = lavori troppo diversi, la media non predice)
// Tutto live dai timbri: nessun dato materializzato.
function analisiClienti() {
  const perOp = {};
  (state.operazioni || []).forEach(o => {
    if (o.stato !== 'spedita' && o.stato !== 'completata') return;
    perOp[o.id] = { cliente: o.cliente_id, perTipo: {}, tot: 0,
      pagatoOre: (Number(o.minuti_unitari) || 0) * (Number(o.quantita) || 0) / 60,
      ricavo: (Number(o.prezzo_unitario) || 0) * (Number(o.quantita) || 0) };
  });
  (state.sessioni || []).forEach(s => {
    const c = perOp[s.operazione_id];
    if (!c || !s.fine || !s.tipo_lavorazione_id) return;
    const h = (Number(s.durata_secondi) || 0) / 3600;
    c.perTipo[s.tipo_lavorazione_id] = (c.perTipo[s.tipo_lavorazione_id] || 0) + h;
    c.tot += h;
  });
  const perCliente = {};
  Object.values(perOp).forEach(c => {
    if (c.tot < 1) return; // sotto l'ora timbrata: rumore, fuori
    if (!perCliente[c.cliente]) {
      perCliente[c.cliente] = { quote: [], ratio: [], oreReali: 0, orePagate: 0,
        ricavo: 0, oreConPrezzo: 0, nConPrezzo: 0 };
    }
    const g = perCliente[c.cliente];
    const q = {};
    Object.entries(c.perTipo).forEach(([t, h]) => { q[t] = h / c.tot; });
    g.quote.push(q);
    g.oreReali += c.tot;
    if (c.pagatoOre > 0) { g.ratio.push(c.tot / c.pagatoOre); g.orePagate += c.pagatoOre; }
    if (c.ricavo > 0) { g.ricavo += c.ricavo; g.oreConPrezzo += c.tot; g.nConPrezzo += 1; }
  });
  const media = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const out = [];
  Object.entries(perCliente).forEach(([cid, g]) => {
    const tuttiTipi = [...new Set(g.quote.flatMap(q => Object.keys(q)))];
    const tipi = tuttiTipi.map(t => {
      const vals = g.quote.map(q => q[t] || 0);
      const m = media(vals);
      const dev = Math.sqrt(vals.reduce((s, x) => s + (x - m) ** 2, 0) / vals.length);
      return { tipoId: t, media: m, dev };
    }).filter(r => r.media >= 0.03).sort((a, b) => b.media - a.media);
    out.push({
      clienteId: cid,
      nCommesse: g.quote.length,
      ratio: g.ratio.length ? media(g.ratio) : null,
      oreReali: g.oreReali,
      orePagate: g.orePagate,
      euroOra: g.oreConPrezzo > 0 ? g.ricavo / g.oreConPrezzo : null,
      ricavo: g.ricavo,
      nConPrezzo: g.nConPrezzo,
      tipi,
    });
  });
  out.sort((a, b) => b.nCommesse - a.nCommesse);
  return out;
}

// ── ACCORPAMENTO COMMESSE: spalmatura di un timbro sul gruppo ──────────
// Le commesse con lo stesso `gruppo_id` sono viste come UNA al kiosk. Alla
// chiusura del timbro il tempo lavorato si divide tra le N commesse del gruppo
// IN PROPORZIONE al loro peso (quantità × minuti/pz = lavoro previsto), così
// una commessa da 7 pezzi assorbe più tempo di una da 2. Pesi uguali (o
// mancanti) → parti uguali. Crea N sessioni vere sfalsate nel tempo, non
// sovrapposte, che sommano ESATTAMENTE al totale.
// membri: [{ operazione_id, peso }] — il primo è la commessa già timbrata.
// Ritorna [{ operazione_id, inizio, fine, secondi }] — [0].inizio === inizioIso.
// durata_secondi la ricalcola il DB (colonna generata = fine - inizio).
function ripartisciTimbroGruppo(inizioIso, fineIso, membri) {
  const t0 = new Date(inizioIso).getTime();
  const t1 = new Date(fineIso).getTime();
  const totSec = Math.max(0, Math.round((t1 - t0) / 1000));
  const N = Math.max(1, membri.length);
  let pesi = membri.map(m => Math.max(0, Number(m.peso) || 0));
  let totPeso = pesi.reduce((s, p) => s + p, 0);
  if (totPeso <= 0) { pesi = membri.map(() => 1); totPeso = N; } // fallback ÷uguali
  // Ripartizione intera esatta col metodo del resto più grande.
  const quote = pesi.map(p => (totSec * p) / totPeso);
  const secondi = quote.map(q => Math.floor(q));
  const residuo = totSec - secondi.reduce((s, x) => s + x, 0);
  const ordineResti = quote.map((q, i) => ({ i, r: q - Math.floor(q) }))
    .sort((a, b) => b.r - a.r);
  for (let k = 0; k < residuo; k++) secondi[ordineResti[k % N].i] += 1;
  const out = [];
  let cursor = t0;
  membri.forEach((m, i) => {
    const start = cursor;
    const end = cursor + secondi[i] * 1000;
    out.push({
      operazione_id: m.operazione_id,
      inizio: new Date(start).toISOString(),
      fine: new Date(end).toISOString(),
      secondi: secondi[i],
    });
    cursor = end;
  });
  return out;
}
// Commesse che formano il gruppo lavorabile di una commessa: tutte quelle con
// lo stesso gruppo_id ancora aperte (spedite/completate escluse), col PESO =
// quantità × minuti/pz effettivi. La timbrata è sempre in testa (mappa alla
// sessione già aperta). Ritorna [{ operazione_id, peso }].
function commesseGruppoLavorabili(op) {
  if (!op) return [];
  const peso = (o) => (Number(o.quantita) || 0) * opMinutiEffettivi(o);
  if (!op.gruppo_id) return [{ operazione_id: op.id, peso: peso(op) }];
  const membri = (state.operazioni || [])
    .filter(o => o.gruppo_id === op.gruppo_id
      && o.stato !== 'spedita' && o.stato !== 'completata');
  const altri = membri.filter(o => o.id !== op.id);
  return [op, ...altri].map(o => ({ operazione_id: o.id, peso: peso(o) }));
}

// ── LISTINO VIVO: ultimo prezzo per (articolo, cliente) ────────────────
// Il "listino" non è una tabella: è derivato dai prezzi degli ordini passati.
// Pre-compila il prezzo di una riga nuova con l'ULTIMO usato (non la media:
// i prezzi si negoziano). Chiave articolo+cliente; se quel cliente non ha
// storico su quel codice, ripiega sull'ultimo prezzo con chiunque.
// Asse temporale: created_at dell'ordine (non la scadenza). Ritorna
// { prezzo, clienteId, data, proprioCliente } o null.
function prezzoListino(articoloId, clienteId) {
  if (!articoloId) return null;
  const conPrezzo = (state.operazioni || [])
    .filter(o => o.articolo_id === articoloId && Number(o.prezzo_unitario) > 0);
  if (!conPrezzo.length) return null;
  const piuRecente = (arr) => arr.slice().sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
  const stessoCli = clienteId ? conPrezzo.filter(o => o.cliente_id === clienteId) : [];
  const scelta = stessoCli.length ? piuRecente(stessoCli) : piuRecente(conPrezzo);
  return {
    prezzo: Number(scelta.prezzo_unitario),
    clienteId: scelta.cliente_id,
    data: scelta.created_at || scelta.scadenza || null,
    proprioCliente: stessoCli.length > 0,
  };
}
// Storico prezzi di un articolo: tutte le righe con prezzo, per il drill-down
// e l'andamento. Ordinate dal più recente. Ritorna [{ prezzo, clienteId,
// data, numero_ordine, quantita }].
function storicoPrezziArticolo(articoloId) {
  if (!articoloId) return [];
  return (state.operazioni || [])
    .filter(o => o.articolo_id === articoloId && Number(o.prezzo_unitario) > 0)
    .map(o => ({ prezzo: Number(o.prezzo_unitario), clienteId: o.cliente_id,
      data: o.created_at || o.scadenza || null, numero_ordine: o.numero_ordine,
      quantita: Number(o.quantita) || 0 }))
    .sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')));
}

// ── PREZZO consigliato dal TEMPO EFFETTIVO (consuntivo) ────────────────────
// Verso opposto alla regola tariffa cliente: lì il prezzo genera il tempo
// pagato, qui il tempo DAVVERO timbrato genera il prezzo da chiedere.
// Base = somma dei min/pz delle sole fasi con fonte 'storico' (il template è
// una stima, non un consuntivo: entra nel conteggio degli esclusi, mai nel
// numero). Stessa finestra del motore (ultime MEDIA_ULTIME_COMMESSE chiuse).
// nCommesse = il MINIMO tra le fasi: la fase col campione più magro decide
// quanto ci si può fidare. `debole` = una sola commessa alle spalle.
// Derivato e non vincolante: propone, non scrive mai (come tutto il resto).
// Ritorna { prezzo, minPz, ore, tariffa, nCommesse, debole, fasiConsuntivo,
//   fasiTotali, fasiSenzaStorico } o null.
function prezzoDaTempoEffettivo(articoloId, clienteId) {
  if (!articoloId || !clienteId) return null;
  const cli = (state.aziende || []).find(a => a.id === clienteId);
  const tariffa = Number(cli && cli.tariffa_cliente) || 0;
  if (!(tariffa > 0)) return null;
  const fasi = (typeof fasiEffettiveArticolo === 'function')
    ? fasiEffettiveArticolo(articoloId) : [];
  const cons = fasi.filter(f => f.fonte === 'storico' && Number(f.minuti_unitari) > 0);
  if (!cons.length) return null;
  let minPz = 0, nMin = Infinity;
  cons.forEach(f => {
    minPz += Number(f.minuti_unitari);
    nMin = Math.min(nMin, Number(f.nCommesse) || 0);
  });
  if (!(minPz > 0)) return null;
  return {
    prezzo: Math.round(minPz / 60 * tariffa * 100) / 100,
    minPz: Math.round(minPz * 10) / 10,
    ore: minPz / 60,
    tariffa,
    nCommesse: nMin === Infinity ? 0 : nMin,
    debole: nMin <= 1,
    fasiConsuntivo: cons.length,
    fasiTotali: fasi.length,
    fasiSenzaStorico: fasi.length - cons.length,
  };
}

// ── ORE ESTERNE a CONSUNTIVO di una commessa ───────────────────────────────
// Un posto solo per guardare il lavoro esterno già fatto, con DUE fonti che
// non si confondono mai (28 lug, decisione Nico):
//   ⏱ 'timbro'      → ore degli ESTERNI IN SEDE (utenti.esterno con azienda_id)
//                     ricavate dai timbri chiusi. DERIVATE, mai copiate:
//                     tariffa presa live da aziende.tariffa_oraria.
//   📄 'dichiarata'  → righe di `ore_esterne` inserite a mano da rapportino,
//                     per il lavoro fatto NELLA sede del fornitore, che qui
//                     nessuno può timbrare. Tariffa CONGELATA sulla riga: un
//                     costo già sostenuto è un fatto e non si riscrive quando
//                     l'anagrafica cambia (stesso principio di prezzo_unitario).
// NB: questo è CONSUNTIVO. La stima "prezzo suggerito" sulla riga fornitore è
// un PREVENTIVO e vive altrove: le due non vanno sommate.
// Le due fonti sono fisicamente disgiunte (lavoro fatto QUI vs DA LORO), ma il
// doppio conteggio è l'errore che si nasconderebbe meglio → le ditte presenti
// in ENTRAMBE le fonti finiscono in `conflitti`, da dichiarare in UI.
// Ritorna { righe, oreTot, costoTot, senzaTariffa, conflitti }.
function oreEsterneCommessa(operazioneId) {
  const vuoto = { righe: [], oreTot: 0, costoTot: 0, senzaTariffa: [], conflitti: [] };
  if (!operazioneId) return vuoto;
  const nomeAz = (id) => ((state.aziende || []).find(a => a.id === id) || {}).nome || 'Ditta sconosciuta';
  const tariffaAz = (id) => Number(((state.aziende || []).find(a => a.id === id) || {}).tariffa_oraria) || 0;
  const righe = [];

  // 1) TIMBRATE: sessioni chiuse di utenti esterni con una ditta dichiarata.
  //    Senza azienda_id non si sa a chi attribuirle → restano fuori (l'utente
  //    va completato in anagrafica, non indovinato qui).
  const perDitta = new Map();
  (state.sessioni || []).forEach(s => {
    if (s.operazione_id !== operazioneId) return;
    const u = (state.utenti || []).find(x => x.id === s.utente_id);
    if (!u || !u.esterno || !u.azienda_id) return;
    // Le sessioni APERTE contano fino a ora, come in opCalcOreReali: se le
    // escludessimo, "Ore consuntivate" (che le conta) attribuirebbe le ore di
    // un esterno ancora al lavoro alla quota INTERNA, per differenza.
    let sec;
    if (s.fine) sec = Number(s.durata_secondi) || 0;
    else {
      // `inizio` mancante o illeggibile: 0, non NaN. Un dato sporco non deve
      // propagare NaN nelle ore e far sparire un intero totale.
      const t = new Date(s.inizio).getTime();
      sec = Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 1000)) : 0;
    }
    if (!(sec > 0)) return;
    const cur = perDitta.get(u.azienda_id) || { sec: 0, nSess: 0, nAperte: 0 };
    cur.sec += sec; cur.nSess += 1; if (!s.fine) cur.nAperte += 1;
    perDitta.set(u.azienda_id, cur);
  });
  perDitta.forEach((v, aziendaId) => {
    const ore = v.sec / 3600;
    const tariffa = tariffaAz(aziendaId);
    righe.push({
      fonte: 'timbro', aziendaId, azienda: nomeAz(aziendaId),
      ore: Math.round(ore * 100) / 100, tariffa,
      costo: tariffa > 0 ? Math.round(ore * tariffa * 100) / 100 : null,
      nSessioni: v.nSess, nAperte: v.nAperte,
      faseId: null, data: null, riferimento: null, note: null, id: null,
    });
  });

  // 2) DICHIARATE: righe di ore_esterne (tariffa congelata; se la riga non ce
  //    l'ha si ripiega sull'anagrafica, dichiarandolo con tariffaDaAnagrafica).
  (state.oreEsterne || []).forEach(r => {
    if (r.operazione_id !== operazioneId) return;
    const ore = Number(r.ore) || 0;
    if (ore <= 0) return;
    const congelata = Number(r.tariffa) || 0;
    const tariffa = congelata > 0 ? congelata : tariffaAz(r.azienda_id);
    righe.push({
      fonte: 'dichiarata', aziendaId: r.azienda_id, azienda: nomeAz(r.azienda_id),
      ore: Math.round(ore * 100) / 100, tariffa,
      costo: tariffa > 0 ? Math.round(ore * tariffa * 100) / 100 : null,
      tariffaDaAnagrafica: !(congelata > 0),
      nSessioni: 0, faseId: r.fase_id || null, data: r.data || null,
      riferimento: r.riferimento || null, note: r.note || null, id: r.id,
    });
  });

  righe.sort((a, b) => (a.azienda || '').localeCompare(b.azienda || '')
    || (a.fonte === b.fonte ? 0 : (a.fonte === 'timbro' ? -1 : 1)));

  let oreTot = 0, costoTot = 0;
  const senzaTariffa = new Set();
  righe.forEach(r => {
    oreTot += r.ore;
    if (r.costo != null) costoTot += r.costo; else senzaTariffa.add(r.azienda);
  });
  // Ditte presenti in entrambe le fonti: possibile doppio conteggio.
  const conTimbro = new Set(righe.filter(r => r.fonte === 'timbro').map(r => r.aziendaId));
  const conDich = new Set(righe.filter(r => r.fonte === 'dichiarata').map(r => r.aziendaId));
  const conflitti = [...conTimbro].filter(id => conDich.has(id)).map(nomeAz);

  return {
    righe,
    oreTot: Math.round(oreTot * 100) / 100,
    costoTot: Math.round(costoTot * 100) / 100,
    senzaTariffa: [...senzaTariffa],
    conflitti,
  };
}

// ── FASI ORFANE di una commessa ────────────────────────────────────────────
// Una fase va tolta solo se non porta via NIENTE con sé:
//   1. non è (più) fra le fasi effettive dell'articolo — quindi non è lavoro
//      previsto che deve ancora partire, è un residuo;
//   2. non ha ore timbrate — nessun consuntivo da perdere;
//   3. non ha addetti assegnati — nessuna pianificazione da perdere.
// Le tre condizioni INSIEME. Una fase prevista e non ancora iniziata ha 0 ore
// e 0 addetti pure lei, ma è lavoro da fare: toglierla sarebbe un danno.
// Nascono così: al kiosk qualcuno timbra un tipo fuori piano → la fase viene
// creata al volo; poi il timbro si corregge o si cancella e resta il guscio,
// perché il salvataggio per progetto non cancella mai una fase.
// Ritorna l'elenco delle righe di operazioni_fasi rimovibili.
function fasiOrfaneCommessa(op) {
  if (!op) return [];
  const previste = new Set(((typeof fasiEffettiveArticolo === 'function' && op.articolo_id)
    ? fasiEffettiveArticolo(op.articolo_id) : []).map(e => e.tipo_lavorazione_id));
  return (state.opFasi || []).filter(f => {
    if (f.operazione_id !== op.id) return false;
    if (previste.has(f.tipo_lavorazione_id)) return false;
    const haOre = (state.sessioni || []).some(s => s.operazione_id === op.id
      && (s.fase_id === f.id
          || (!s.fase_id && s.tipo_lavorazione_id === f.tipo_lavorazione_id)));
    if (haOre) return false;
    const haAddetti = (state.opAddetti || []).some(a => a.operazione_id === op.id && a.fase_id === f.id);
    return !haAddetti;
  });
}

// ── MATERIALE MANCANTE (fabbisogno importato) ──────────────────────────────
// I mancanti arrivano da un'estrazione esterna ("Fabbisogno Massivo") e sono
// una FOTOGRAFIA: ogni import sostituisce il precedente. L'aggancio alla
// commessa è il numero OP scritto (`numero_op`), non un collegamento rigido:
// così le righe di OdL che nel gestionale non esistono (ancora) restano
// registrate e si agganciano DA SOLE quando la commessa nasce, senza
// reimportare. Coerente col resto: si tiene il dato, si deriva il legame.
// Converte l'OdL dell'estrazione nel formato del gestionale: 2026OP1727 →
// 2026/OP/01727. Ritorna null se il formato non è riconoscibile.
// Accetta TUTTE le forme in cui un OP si scrive nella vita reale, non solo
// quella canonica: 2026OP1727 (come lo stampa l'ERP e come sta sui documenti),
// 2026/OP/1727, 2026/OP/01727, 2026 OP 754, 2026-op-754. Ritorna sempre la
// forma canonica 2026/OP/01727, o null se non è riconoscibile.
// Serve in tre punti: import fabbisogno, inserimento ordini, ricerca al kiosk.
// Prima ognuno aveva la sua regola e la griglia buttava via in silenzio tutto
// ciò che non era già canonico.
function odlANumeroOp(odl) {
  const m = String(odl == null ? '' : odl).trim().toUpperCase()
    .match(/^(\d{4})\s*[\/\-\s]?\s*OP\s*[\/\-\s]?\s*(\d+)$/);
  return m ? m[1] + '/OP/' + m[2].padStart(5, '0') : null;
}
// I campi OP nascono precompilati con il solo prefisso dell'anno corrente
// ("2026/OP/"), perché quello è l'unico pezzo che si sa già. Se l'utente non
// scrive il numero, quel prefisso NON è un OP sbagliato: è un campo vuoto.
// Senza questa distinzione il salvataggio si fermerebbe su ogni riga lasciata
// in bianco, che è il caso normale (l'OP è opzionale).
function opSoloPrefisso(v) {
  return /^\d{4}\/OP\/$/.test(String(v == null ? '' : v).trim());
}
// Prefisso proposto nei campi OP: l'anno lo prende dall'orologio, quindi il
// 1 gennaio 2027 propone da solo "2027/OP/" senza toccare il codice.
function prefissoOpCorrente() {
  return new Date().getFullYear() + '/OP/';
}
// ⚠⚠ QUI C'ERA `mancantiRiflessi`, ED E' STATA TOLTA IL 16 SET.
// Rispondeva a una domanda vera dell'1 set: il fabbisogno di Alnus attribuisce
// ogni codice mancante a UNA commessa sola (la colonna `OdL Prossimo Impegno`),
// quindi una sorella dello stesso articolo poteva sembrare pulita mentre era
// ferma. Allora trovava 19 casi veri su 116 commesse.
//
// ⚠ DUE GIORNI DOPO quella domanda e' sparita: il 3 set e' arrivata
// `operazioni.materiali`, la lista congelata, e da quel momento ogni commessa
// che ce l'ha calcola il SUO mancante esatto invece di dedurlo da una sorella.
// Il riflesso e' rimasto acceso solo per chi la lista non ce l'ha.
//
// ⚠⚠ E per quelle il riflesso e' IMPOSSIBILE PER COSTRUZIONE, non raro:
// chi non ha la lista e' conto lavoro (46 dichiarato + 29 di fatto, sui dati
// del 16 set), il suo articolo non ha distinta, e la sorella — stesso articolo
// — non ha distinta nemmeno lei. Non c'e' niente da riflettere.
// Misurato: **fonte 1 (lista congelata) 39 badge su 60 commesse · fonte 2
// (righe Alnus sull'OP) 0 su 75 · fonte 3 (riflesso) 0**.
//
// **Un allarme che non puo' suonare e' peggio di nessun allarme**: non costa
// il codice che occupa, costa la casella mentale "se c'e' un problema lo vedo".
// Se un domani le liste tornassero a mancare su commesse CON distinta, il caso
// lo segnala gia' `riquadroListeMaterialiMancanti` — che invece di dedurre
// offre il bottone per creare le liste. Sta nella storia git.

// Una riga è BLOCCANTE se il pezzo è ancora da ordinare: nessuno l'ha
// comprato, quindi non c'è né data né speranza a breve. Se invece è già
// ordinato ha una consegna prevista: manca, ma arriva. La differenza è tutta
// qui, ed è quella che distingue una commessa ferma da una che parte.
// Il TIPO PARTE dell'estrazione (27 ago) divide i mancanti in tre mestieri
// diversi, che prima finivano tutti nello stesso rosso:
//   ACQ  = lo compriamo noi        -> c'e' un ordine da emettere
//   C/L  = conto lavoro            -> arriva dal CLIENTE, non si ordina
//   MAC  = materiale di consumo    -> il filo c'e' sempre, non ferma niente
// Sui dati del 27 ago: 24 ACQ, 222 C/L, 41 MAC. Senza questa distinzione
// 16 commesse su 31 mostravano un rosso da 48, 36, 28 codici "da ordinare"
// quando non c'era niente da ordinare: si aspettava il cliente.
const MANC_ACQUISTO = 'ACQ', MANC_CONTOLAVORO = 'C/L', MANC_CONSUMO = 'MAC';
function mancanteTipo(m) {
  return String((m && m.tipo_parte) || '').trim().toUpperCase();
}

// Categoria di una riga. UNA riga sta in una categoria sola, e l'ordine dei
// controlli e' la regola: prima cosa manca davvero, poi di chi e' la mossa.
//   'consumo'       -> non ferma la commessa
//   'in_arrivo'     -> ordinato, ha una data
//   'attesa_cliente'-> manca e lo deve mandare il cliente (C/L)
//   'da_ordinare'   -> manca e tocca a noi comprarlo
// ⚠ Se `tipo_parte` non c'e' (l'archivio importato PRIMA del 27 ago) ci si
// comporta esattamente come prima: da ordinare se la quantita' e' > 0. Un
// dato vecchio non deve cambiare significato solo perche' e' arrivata una
// colonna nuova.
// ⚠⚠ DAL 15 SET L'ARCHIVIO CONTIENE ANCHE I CODICI CHE STANNO BENE.
// Fino a ieri l'import scartava le righe sane (`Qta da ord <= 0` e
// `giacenza >= impegno`): in `mancanti` entrava solo cio' che era gia' un
// problema, e "esserci" bastava come diagnosi. Adesso entra tutto il file,
// perche' la scheda Materiali e' una lista di materiali e la giacenza di un
// codice sano e' proprio il dato che mancava.
// Quindi la domanda "questa riga e' un problema?" non si risponde piu'
// guardando SE la riga c'e': si risponde qui, con gli stessi due numeri che
// prima decidevano l'import. La regola non e' cambiata, e' solo passata
// dall'import alla lettura — cosi' un archivio importato prima e uno
// importato dopo si comportano allo stesso modo.
function mancanteSottoScorta(m) {
  if (!m) return false;
  if (Number(m.qta_da_ordinare) > 0) return true;
  const g = Number(m.giacenza), i = Number(m.impegno);
  return Number.isFinite(g) && Number.isFinite(i) && (g - i) < 0;
}

function mancanteCategoria(m) {
  // 'coperto' sta PRIMA di tutto: e' l'unica risposta che si legge sui numeri
  // invece che sul tipo parte, ed e' la piu' forte. Metterla dopo avrebbe
  // fatto chiamare "di consumo" un faston che non manca, e "in arrivo" un
  // codice che nessuno ha mai ordinato perche' non serviva ordinarlo.
  if (!mancanteSottoScorta(m)) return 'coperto';
  const tipo = mancanteTipo(m);
  if (tipo === MANC_CONSUMO) return 'consumo';
  if (!(Number(m && m.qta_da_ordinare) > 0)) return 'in_arrivo';
  if (tipo === MANC_CONTOLAVORO) return 'attesa_cliente';
  return 'da_ordinare';
}

// Una riga e' BLOCCANTE se il pezzo e' ancora da ordinare: nessuno l'ha
// comprato, quindi non c'e' ne' data ne' speranza a breve. Se invece e' gia'
// ordinato ha una consegna prevista: manca, ma arriva. La differenza e' tutta
// qui, ed e' quella che distingue una commessa ferma da una che parte.
// Dal 27 ago il conto lavoro NON e' piu' qui dentro: manca anche quello, ma
// non c'e' nessun ordine da emettere e mescolarlo svuotava il rosso di senso.
function mancanteBloccante(m) { return mancanteCategoria(m) === 'da_ordinare'; }
// Manca e ferma la commessa, ma la mossa e' del cliente, non nostra.
function mancanteAttesaCliente(m) { return mancanteCategoria(m) === 'attesa_cliente'; }
// Consegne previste di una riga, ordinate per data. Le righe arrivano dal
// fabbisogno con fino a 5 previsioni di entrata.
function mancanteConsegne(m) {
  const c = (m && m.consegne) || [];
  return (Array.isArray(c) ? c : []).filter(x => x && x.data)
    .slice().sort((a, b) => String(a.data).localeCompare(String(b.data)));
}
// LA DOMANDA DI CHI GUARDA UNA COMMESSA FERMA (2 set, chiesta da Nico):
// *"questo codice e in ritardo o manca l'ordine? e in che OF sta?"*
// Le categorie di `mancanteCategoria` non bastavano a rispondere: mettevano
// nello stesso `in_arrivo` la roba che arriva domani e quella che doveva
// arrivare a maggio. Qui `in_arrivo` si spacca in due sulla data, e si tira
// su l'ordine fornitore, che e la cosa che serve per andare a sollecitare.
// Ritorna { stato, data, of, fornitore, qta }.
//   da_ordinare    -> nessuno l'ha comprato: manca proprio l'ordine
//   in_ritardo     -> ordinato, ma la data e passata
//   in_arrivo      -> ordinato, con una data davanti
//   attesa_cliente -> conto lavoro: lo manda il cliente, non si ordina
//   consumo        -> non ferma niente
// In quale gruppo va una voce mancante del riquadro: UNO e UN SOLO gruppo.
// `v` = { st: statoMateriale(...), lavorazione: bool }.
//
// ⚠ LA REGOLA STA QUI E NON NELLA UI perche' e' esattamente il punto in cui
// si e' sbagliato (7 set, trovato da Nico): la UI toglieva le lavorazioni da
// ogni gruppo e le raccoglieva tutte sotto "da ordinare", anche quelle con
// l'OF gia' emesso. Due domande diverse schiacciate in una:
//   `lavorazione` dice DOVE si prende — da un terzista, non dallo scaffale
//   `st.stato`    dice SE e' gia' stata comprata
// Comanda lo STATO: per una lavorazione in ritardo la mossa e' sollecitare,
// non emettere un secondo ordine. Il gruppo delle lavorazioni resta per
// quelle che nessuno ha davvero ancora ordinato.
function gruppoMateriale(v) {
  const st = (v && v.st && v.st.stato) || 'da_ordinare';
  const lav = !!(v && v.lavorazione);
  if (st === 'in_ritardo') return 'in_ritardo';
  if (st === 'in_arrivo')  return 'in_arrivo';
  if (lav) return 'lavorazione';
  if (st === 'attesa_cliente') return 'attesa_cliente';
  if (st === 'consumo') return 'consumo';
  return 'da_ordinare';
}

function statoMateriale(m, oggiIso) {
  const cat = mancanteCategoria(m);
  if (cat === 'coperto' || cat === 'consumo' || cat === 'attesa_cliente' || cat === 'da_ordinare') {
    return { stato: cat, data: null, of: null, fornitore: null, qta: null };
  }
  const oggi = oggiIso || new Date().toISOString().slice(0, 10);
  const cons = mancanteConsegne(m);
  const prima = cons[0] || null;
  if (!prima) return { stato: 'in_arrivo', data: null, of: null, fornitore: null, qta: null };
  return {
    stato: prima.data < oggi ? 'in_ritardo' : 'in_arrivo',
    data: prima.data, of: prima.ordine || null,
    fornitore: prima.fornitore || null, qta: prima.qta != null ? prima.qta : null,
  };
}

// Lo stato di un codice PER UNA COMMESSA (2 nov). `statoMateriale` risponde
// sul codice intero: con 300 da ordinare per le commesse che scadono dopo,
// diceva "da ordinare" anche a quella il cui mancante e' tutto gia' ordinato.
// `q` = la riga di `materialiCommessa` ({ manca, ordinato, arrivo }): se la
// merce gia' ordinata, ripartita come la giacenza, copre tutto il mancante di
// questa commessa, la parola e' quella della consegna che glielo porta.
// Coperto solo in parte resta "da ordinare": qualcosa va ancora comprato.
// QUANTI IN ARRIVO E QUANTI DA ORDINARE (9 dic, Nico su 05 095 3410 nella
// 2026/OC/00542/0040: "lo stato e' fuorviante su quanti esattamente mancano o
// sono da ordinare"). Mancavano 50: 33 coperti dall'OF 779 e 17 da comprare, e
// lo stato diceva solo "mancano 50 · da ordinare". Ora, oltre alla parola,
// `inArrivo` (la parte del mancante gia' ordinata, ripartita come la giacenza)
// e `daOrdinare` (il resto), con data e OF della consegna che porta `inArrivo`
// (`arrivoStato`: in_arrivo / in_ritardo). La PAROLA non cambia: coperto in
// parte resta "da ordinare", perche' qualcosa va ancora comprato.
// Senza `q.ordinato` (non si sa) i due campi restano null.
function statoMaterialeCommessa(m, q, oggiIso) {
  const st = statoMateriale(m, oggiIso);
  if (!q || !(q.manca > 0) || q.ordinato == null) return st;
  const oggi = oggiIso || new Date().toISOString().slice(0, 10);
  const a = q.arrivo || {};
  const arrivoStato = a.data && a.data < oggi ? 'in_ritardo' : 'in_arrivo';
  if (st.stato === 'da_ordinare' && q.ordinato >= q.manca) {
    return { stato: arrivoStato, data: a.data || null, of: a.ordine || null, fornitore: a.fornitore || null,
      qta: null, inArrivo: q.manca, daOrdinare: 0 };
  }
  if (st.stato !== 'da_ordinare') return st;
  const inArrivo = +Math.max(0, Math.min(Number(q.ordinato) || 0, q.manca)).toFixed(4);
  const daOrdinare = +(q.manca - inArrivo).toFixed(4);
  if (!(inArrivo > 0)) return Object.assign({}, st, { inArrivo: 0, daOrdinare });
  return Object.assign({}, st, { inArrivo, daOrdinare, arrivoStato,
    data: a.data || null, of: a.ordine || null, fornitore: a.fornitore || null });
}

// Mancanti di una commessa + coerenza con la tendina "Preparazione materiale".
// `incoerente` = il fabbisogno dice che manca roba ma la preparazione è
// dichiarata completa: contraddizione da mostrare, non da nascondere.
// Ritorna { righe, nCodici, nBloccanti, nInArrivo, prossima, nRitardo,
//   incoerente, dataImport }.
function mancantiCommessa(op, oggiIso) {
  const vuoto = { righe: [], nCodici: 0, nBloccanti: 0, nInArrivo: 0,
    nAttesaCliente: 0, nConsumo: 0, nInArrivoVero: 0,
    prossima: null, nRitardo: 0, incoerente: false, dataImport: null };
  if (!op || !op.numero_op) return vuoto;
  const righe = (state.mancanti || [])
    // ⚠ Non basta piu' `m.numero_op`: da quando l'archivio contiene tutto
    // il file, le righe di un OP sono i suoi MATERIALI, non i suoi problemi.
    // Senza questo filtro il triangolino in Ordini cliente avrebbe cominciato
    // a scrivere "⚠83" su una commessa a posto.
    .filter(m => m.numero_op === op.numero_op && mancanteSottoScorta(m))
    .slice()
    // Bloccanti in cima: sono quelle su cui bisogna agire.
    .sort((a, b) => (mancanteBloccante(b) ? 1 : 0) - (mancanteBloccante(a) ? 1 : 0)
      || String(a.codice || '').localeCompare(String(b.codice || '')));
  if (!righe.length) return vuoto;
  const oggi = oggiIso || new Date().toISOString().slice(0, 10);
  const bloccanti = righe.filter(mancanteBloccante);
  const attesaCliente = righe.filter(mancanteAttesaCliente);
  const consumo = righe.filter(m => mancanteCategoria(m) === 'consumo');
  let prossima = null, nRitardo = 0;
  righe.forEach(m => {
    mancanteConsegne(m).forEach(c => {
      if (c.data < oggi) nRitardo++;
      else if (!prossima || c.data < prossima) prossima = c.data;
    });
  });
  return {
    righe,
    nCodici: righe.length,
    nBloccanti: bloccanti.length,
    // Le tre categorie nuove sono in AGGIUNTA: `nInArrivo` continua a valere
    // "quello che non blocca", com'era, così i punti che lo usano non cambiano
    // significato sotto i piedi. Chi vuole il dettaglio ha i campi sotto.
    nInArrivo: righe.length - bloccanti.length,
    nAttesaCliente: attesaCliente.length,
    nConsumo: consumo.length,
    nInArrivoVero: righe.length - bloccanti.length - attesaCliente.length - consumo.length,
    prossima,
    nRitardo,
    incoerente: op.stato_preparazione === 'completo',
    dataImport: righe.reduce((d, m) =>
      (!d || String(m.import_data || '') > d) ? (m.import_data || d) : d, null),
  };
}
// Tutte le consegne previste, appiattite e ordinate per data: una riga del
// fabbisogno può averne fino a 5. `scadute` = attese prima di oggi e mai
// arrivate — è il segnale più utile dell'intero file, e prima non si vedeva.
// Ritorna { prossime, scadute } con righe { data, qta, codice, descrizione,
//   numero_op, ordine, fornitore, mancante }.
// ⚠ Si guardano TUTTE le righe, anche quelle che non sono sotto scorta: un
// ordine fornitore in arrivo e' un fatto per conto suo, e nasconderlo perche'
// nel frattempo la giacenza basta vorrebbe dire smettere di vedere arrivare
// la merce che si e' comprata.
function consegnePreviste(oggiIso) {
  const oggi = oggiIso || new Date().toISOString().slice(0, 10);
  const prossime = [], scadute = [];
  (state.mancanti || []).forEach(m => {
    mancanteConsegne(m).forEach(c => {
      const riga = {
        data: c.data, qta: Number(c.qta) || null,
        codice: m.codice, descrizione: m.descrizione,
        numero_op: m.numero_op, ordine: c.ordine || null,
        fornitore: c.fornitore || null, mancante: m,
      };
      (c.data < oggi ? scadute : prossime).push(riga);
    });
  });
  const perData = (a, b) => String(a.data).localeCompare(String(b.data));
  return { prossime: prossime.sort(perData), scadute: scadute.sort(perData) };
}

// ── CONSUNTIVO COMPLETO di una commessa ────────────────────────────────────
// Il consuntivo conta TUTTO il lavoro fatto sul pezzo (28 lug, decisione Nico):
// timbri dei dipendenti + timbri degli esterni in sede + ore dichiarate dai
// fornitori su rapportino. Motivo: la differenza fra interno ed esterno è di
// COSTO, non di DURATA — un pezzo lavorato 24h è a 24h chiunque le abbia fatte.
// Escludere le esterne farebbe leggere il 14% su un pezzo che è al 32%.
//
// BASE DEL CONFRONTO — la regola che evita gli sfori falsi: se nel consuntivo
// conto ore esterne, allora nel preventivo devo ricontare anche il budget
// esterno. Prima di questa funzione il codice assumeva "i timbri sono solo
// interni" (vero finché gli esterni non timbravano): confrontava un consuntivo
// che le comprendeva con un preventivo che le escludeva.
//   nessuna ora esterna → base = previsto INTERNO   (comportamento storico)
//   almeno una          → base = previsto TOTALE    (omogeneo)
// Quando nessuna fase è esternalizzata i due valori coincidono e non cambia
// nulla: la regola morde solo dove serve.
// Ritorna { oreInterne, oreEsterneTimbrate, oreEsterneDichiarate, oreEsterne,
//   oreTot, base, baseTotale, perc, sforo, tolleranza }.
function consuntivoCommessa(op) {
  if (!op) return null;
  const oreTimbri = opCalcOreReali(op);   // dipendenti + esterni in sede
  const oe = (typeof oreEsterneCommessa === 'function')
    ? oreEsterneCommessa(op.id) : { righe: [] };
  const somma = (f) => oe.righe.filter(f).reduce((s, x) => s + x.ore, 0);
  const oreEsterneTimbrate = somma(x => x.fonte === 'timbro');
  const oreEsterneDichiarate = somma(x => x.fonte === 'dichiarata');
  const oreEsterne = oreEsterneTimbrate + oreEsterneDichiarate;
  // Le timbrate sono GIÀ dentro oreTimbri (sono sessioni); le dichiarate no.
  const oreInterne = Math.max(0, oreTimbri - oreEsterneTimbrate);
  const oreTot = oreTimbri + oreEsterneDichiarate;
  const prevTot = opCalcOre(op);
  const prevInt = opCalcOreInterne(op);
  const base = oreEsterne > 0 ? prevTot : prevInt;
  const tolleranza = tolleranzaOre(base);
  // Stessa regola applicata all'altro riferimento del sistema: il TEMPO PAGATO
  // (quello che il cliente riconosce), usato dalla barra ore in intestazione.
  // Se il consuntivo comprende ore esterne, il pagato di confronto è quello
  // INTERO e non la sola quota interna — altrimenti si confronta il lavoro di
  // tutti con la paga di una parte sola.
  const pagatoInt = pagatoOreInterne(op);
  const pagatoTot = (Number(op.minuti_unitari) || 0) * (Number(op.quantita) || 0) / 60;
  const pagato = oreEsterne > 0 ? pagatoTot : pagatoInt;
  const tollPagato = tolleranzaOre(pagato);
  return {
    oreInterne, oreEsterneTimbrate, oreEsterneDichiarate, oreEsterne, oreTot,
    base, baseTotale: oreEsterne > 0 && prevTot !== prevInt,
    perc: base > 0 ? Math.round(oreTot / base * 100) : 0,
    sforo: base > 0 && oreTot > base + tolleranza,
    tolleranza,
    pagato, pagatoTotale: oreEsterne > 0 && pagatoTot !== pagatoInt,
    percPagato: pagato > 0 ? Math.round(oreTot / pagato * 100) : 0,
    sforoPagato: pagato > 0 && oreTot > pagato + tollPagato,
  };
}

// ── CONTO DELLA COMMESSA (9 nov, Nico) ────────────────────────────────────
// "Dando un ordine a fornitore + ore fatte interne, ci stiamo come prezzo?"
// Prezzo totale − quanto costano i fornitori = quello che resta per il
// lavoro nostro; diviso le ore INTERNE timbrate = quanto ha reso davvero
// un'ora nostra (da confrontare con la tariffa del cliente).
// Costo di un fornitore, in quest'ordine:
//   'concordato' → l'importo fisso dell'ordine (operazioni_fornitori.importo,
//                  TOTALE dell'ordine; non serve la fase: conta quanto costa)
//   'prodotto'   → il suo €/pz scritto nella scheda prodotto (articoli.
//                  prezzi_fornitori, 9 nov) × i pezzi della commessa. Conta
//                  solo se il fornitore e' sulla commessa. Letto dal vivo:
//                  cambiare il prezzo cambia il conto delle commesse senza
//                  importo scritto (l'importo resta l'eccezione che vince).
//   'ore'        → le sue ore a consuntivo × tariffa (oreEsterneCommessa)
//   null         → nessun costo noto: si dichiara, non si conta zero in silenzio
// Ritorna { prezzo, fornitori:[{aziendaId, nome, costo, fonte}], costoFornitori,
//   senzaCosto, resta, oreInterne, euroOra, tariffa } — null senza prezzo.
// €/pz concordato con un fornitore nella scheda prodotto della commessa.
// articoli.prezzi_fornitori = [{ fornitore: <azienda_id>, prezzo_pz }].
// Ritorna { prezzoPz, pezzi, costo } o null.
function prezzoFornitoreProdotto(op, aziendaId) {
  if (!op || !op.articolo_id || !aziendaId) return null;
  const art = (state.articoli || []).find(a => a.id === op.articolo_id);
  const voce = art && Array.isArray(art.prezzi_fornitori)
    ? art.prezzi_fornitori.find(p => p && p.fornitore === aziendaId) : null;
  const prezzoPz = Number(voce && voce.prezzo_pz);
  if (!(prezzoPz > 0)) return null;
  const pezzi = Number(op.quantita) || 0;
  return { prezzoPz, pezzi, costo: Math.round(prezzoPz * pezzi * 100) / 100 };
}

// COSTO MATERIALI DELLA RIGA D'ORDINE (11 dic, Nico: "nel consuntivo possiamo scalare
// il costo materiali"; scelte: ACQ e MAC, prezzo = ultimo alla data dell'ordine). Il C/L
// e' del cliente: non costa. Per ogni riga ACQ/MAC della lista congelata: q.ta' =
// qta_pz × pezzi ordinati (stessa base del prezzo totale) × il prezzo dell'ultimo OF
// d'acquisto (non annullato, di Alnus o nostro) fino alla data dell'ordine cliente
// (`data_ordine`, se manca `created_at`); nessuno prima = il primo dopo. Codici senza
// prezzo: dichiarati, mai stimati. `tipoDi(riga)` facoltativo (in app il tipo come la
// lista reparto), altrimenti il tipo scritto sulla riga.
const TIPI_COSTO_MATERIALE = ['ACQ', 'MAC'];
// PREZZO DI RIFERIMENTO (11 dic, Nico, su 05 205 0016 mai in un OF importato): scritto a
// mano nella scheda articolo (`articoli.prezzo_rif`), vale SOLO se nessun OF d'acquisto ha
// un prezzo per il codice. `state.prezziRif` = Map(CODICE → { prezzo, data, nota, da }),
// null = colonne non ancora create.
function prezzoRiferimento(codice) {
  const m = state.prezziRif;
  if (!m || typeof m.get !== 'function') return null;
  return m.get(String(codice || '').trim().toUpperCase()) || null;
}
function prezzoAcquistoAllaData(codice, dataRif) {
  const c = String(codice || '').trim().toUpperCase();
  if (!c) return null;
  const d = String(dataRif || '').slice(0, 10);
  let prima = null, dopo = null;
  (state.ordiniFornitore || []).forEach(of => {
    if (of.tipo !== 'acquisto' || of.stato === 'annullato') return;
    const r = (of.righe || []).find(x => String(x.codice || '').trim().toUpperCase() === c && Number(x.prezzo) > 0);
    if (!r) return;
    const k = String(of.data || '').slice(0, 10) + '|' + String(of.anno).padStart(4, '0') + '|' + String(of.numero).padStart(8, '0');
    const v = { prezzo: Number(r.prezzo), data: of.data, numero: (of.serie || 'OF') + ' ' + of.numero + '/' + of.anno, um: r.um || '', k };
    if (!d || k.slice(0, 10) <= d) { if (!prima || k > prima.k) prima = v; }
    else if (!dopo || k < dopo.k) dopo = v;
  });
  const v = prima || dopo;
  if (!v) {
    // Nessun OF: il prezzo di riferimento scritto a mano nella scheda articolo (11 dic).
    const r = prezzoRiferimento(c);
    return r ? { prezzo: r.prezzo, data: r.data, numero: 'riferimento', um: '', dopo: false, rif: true, nota: r.nota } : null;
  }
  return { prezzo: v.prezzo, data: v.data, numero: v.numero, um: v.um, dopo: !prima, rif: false };
}
function costoMaterialiCommessa(op, tipoDi) {
  const pezzi = Number(op && op.quantita) || 0;
  const dataRif = (op && (op.data_ordine || op.created_at)) || null;
  const perCodice = new Map();
  ((op && op.materiali) || []).forEach(r => {
    const tipo = String((typeof tipoDi === 'function' ? tipoDi(r)
      : typeof tipoMateriale === 'function' ? tipoMateriale(r) : r && r.tipo) || '').trim().toUpperCase();
    if (!TIPI_COSTO_MATERIALE.includes(tipo)) return;
    const cod = String(r.codice || '').trim();
    if (!cod) return;
    const q = r.qta_pz != null && pezzi > 0 ? (Number(r.qta_pz) || 0) * pezzi : (Number(r.qta) || 0);
    if (!(q > 0)) return;
    const k = cod.toUpperCase();
    const g = perCodice.get(k) || { codice: cod, tipo, qta: 0, um: r.um || '' };
    g.qta += q; perCodice.set(k, g);
  });
  const righe = [...perCodice.values()].map(g => {
    const p = prezzoAcquistoAllaData(g.codice, dataRif);
    const qta = +g.qta.toFixed(6);
    return { ...g, qta, prezzo: p ? p.prezzo : null, of: p ? p.numero : null, dataOf: p ? p.data : null, dopo: !!(p && p.dopo), rif: !!(p && p.rif),
      costo: p ? Math.round(qta * p.prezzo * 100) / 100 : null };
  }).sort((a, b) => (b.costo || 0) - (a.costo || 0) || a.codice.localeCompare(b.codice));
  const costo = Math.round(righe.reduce((s, r) => s + (r.costo || 0), 0) * 100) / 100;
  return { costo, righe, senzaPrezzo: righe.filter(r => r.costo == null).length };
}
function contoCommessa(op) {
  if (!op) return null;
  const prezzo = (Number(op.prezzo_unitario) || 0) * (Number(op.quantita) || 0);
  if (!(prezzo > 0)) return null;
  const nomeAz = (id) => ((state.aziende || []).find(a => a.id === id) || {}).nome || '?';
  const oe = (typeof oreEsterneCommessa === 'function') ? oreEsterneCommessa(op.id) : { righe: [] };
  const ids = [...new Set([
    ...(state.opFornitori || []).filter(r => r.operazione_id === op.id).map(r => r.azienda_id),
    ...oe.righe.map(r => r.aziendaId)].filter(Boolean))];
  const fornitori = ids.map(id => {
    // Un fornitore su piu' fasi ha piu' righe con lo STESSO importo: si conta una volta.
    const imp = Math.max(0, ...(state.opFornitori || [])
      .filter(r => r.operazione_id === op.id && r.azienda_id === id).map(r => Number(r.importo) || 0));
    if (imp > 0) return { aziendaId: id, nome: nomeAz(id), costo: imp, fonte: 'concordato' };
    const pp = prezzoFornitoreProdotto(op, id);
    if (pp) return { aziendaId: id, nome: nomeAz(id), costo: pp.costo, fonte: 'prodotto',
      prezzoPz: pp.prezzoPz, pezzi: pp.pezzi };
    const sue = oe.righe.filter(r => r.aziendaId === id);
    const conCosto = sue.filter(r => r.costo != null);
    if (conCosto.length) return { aziendaId: id, nome: nomeAz(id),
      costo: Math.round(conCosto.reduce((s, r) => s + r.costo, 0) * 100) / 100, fonte: 'ore' };
    return { aziendaId: id, nome: nomeAz(id), costo: null, fonte: null };
  });
  const costoFornitori = Math.round(fornitori.reduce((s, f) => s + (f.costo || 0), 0) * 100) / 100;
  const cc = consuntivoCommessa(op);
  const oreInterne = cc ? cc.oreInterne : opCalcOreReali(op);
  // Materiali ACQ/MAC (11 dic): il tipo come la lista reparto, se l'app lo sa leggere.
  const materiali = costoMaterialiCommessa(op, typeof tipoMaterialeTerzista === 'function' ? tipoMaterialeTerzista : null);
  const resta = Math.round((prezzo - costoFornitori - materiali.costo) * 100) / 100;
  const cli = (state.aziende || []).find(a => a.id === op.cliente_id);
  return {
    prezzo: Math.round(prezzo * 100) / 100, fornitori, costoFornitori, materiali,
    senzaCosto: fornitori.filter(f => f.costo == null).length,
    resta, oreInterne,
    euroOra: oreInterne > 0.05 ? Math.round(resta / oreInterne * 100) / 100 : null,
    tariffa: Number(cli && cli.tariffa_cliente) || 0,
  };
}

// Scostamenti prezzo-vs-consuntivo di un cliente: per ogni suo articolo con
// prezzo, confronta il listino vivo (ultimo prezzo praticato) col prezzo che
// le ore realmente timbrate giustificherebbero. Ordinati per scarto assoluto:
// in cima quelli su cui si perde (o si guadagna) di più, in entrambi i versi.
// Solo articoli con consuntivo vero; chi non ha storico semplicemente non
// compare. Ritorna [{ articoloId, prezzo, suggerito, scarto, ... }].
function scostamentiPrezzoCliente(clienteId) {
  if (!clienteId) return [];
  const cli = (state.aziende || []).find(a => a.id === clienteId);
  if (!cli || !(Number(cli.tariffa_cliente) > 0)) return [];
  const artIds = [...new Set((state.operazioni || [])
    .filter(o => o.cliente_id === clienteId && o.articolo_id && Number(o.prezzo_unitario) > 0)
    .map(o => o.articolo_id))];
  const out = [];
  artIds.forEach(artId => {
    const list = prezzoListino(artId, clienteId);
    const s = prezzoDaTempoEffettivo(artId, clienteId);
    if (!list || !s || !(list.prezzo > 0) || !list.proprioCliente) return;
    out.push({
      articoloId: artId,
      prezzo: list.prezzo,
      suggerito: s.prezzo,
      scarto: s.prezzo / list.prezzo - 1,
      minPz: s.minPz,
      ore: s.ore,
      nCommesse: s.nCommesse,
      debole: s.debole,
      fasiSenzaStorico: s.fasiSenzaStorico,
    });
  });
  return out.sort((a, b) => Math.abs(b.scarto) - Math.abs(a.scarto));
}

// ── ASSENZE DENTRO UNA PRENOTAZIONE MEZZO ──────────────────────────────────
// Chi prenota un mezzo lo fa spesso PER UN ALTRO, e non ha davanti il
// calendario ferie: qui si guardano le assenze di OGNI operatore collegato,
// non solo di chi sta prenotando.
//
// Non decide niente e non blocca (decisione Nico, 5 ago): elenca e basta —
// stessa linea del resto dell'app, il gestionale dichiara e la persona decide.
// Un rientro anticipato o un permesso che non tocca la trasferta sono casi
// veri, e il gestionale non li conosce.
//
// GIORNATA INTERA vs PERMESSO: un permesso di 2 ore non impedisce una
// trasferta, una ferie sì. Le due cose vanno DETTE diverse, non trattate
// uguale. Soglia = ORE_STANDARD_GIORNO, la stessa già usata dalle card Live.
// Più righe nello stesso giorno si sommano (mattina + pomeriggio = intera).
//
// Ritorna [{ utenteId, giorni: [{ data, ore, intera, tipo }], nIntere,
//   nParziali }], un elemento per operatore che ha almeno un'assenza.
function assenzeInPrenotazione(utentiIds, dataInizioIso, dataFineIso) {
  const ids = [...new Set((utentiIds || []).filter(Boolean))];
  if (!ids.length || !dataInizioIso) return [];
  const fine = dataFineIso || dataInizioIso;
  // utenteId → data → ore sommate (e il tipo della prima riga del giorno)
  const perUtente = new Map();
  (state.assenze || []).forEach(a => {
    if (a.stato !== 'valida') return;
    if (!ids.includes(a.utente_id)) return;
    if (!a.data || a.data < dataInizioIso || a.data > fine) return;
    if (!perUtente.has(a.utente_id)) perUtente.set(a.utente_id, new Map());
    const giorni = perUtente.get(a.utente_id);
    const prec = giorni.get(a.data);
    const ore = (parseFloat(a.ore) || 0) + (prec ? prec.ore : 0);
    giorni.set(a.data, { ore, tipoId: prec ? prec.tipoId : a.tipo_assenza_id });
  });
  const out = [];
  // Si scorre `ids` e non la mappa: l'ordine è quello degli operatori scelti.
  ids.forEach(uid => {
    const giorni = perUtente.get(uid);
    if (!giorni || !giorni.size) return;
    const righe = [...giorni.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([data, g]) => {
        const tipo = (state.tipiAssenza || []).find(t => t.id === g.tipoId);
        return {
          data, ore: g.ore,
          // Senza ore scritte non si può dire che sia un mezzo permesso:
          // si considera intera, che è il caso da segnalare.
          intera: !(g.ore > 0) || g.ore >= ORE_STANDARD_GIORNO,
          tipo: (tipo && tipo.nome) || 'Assenza',
        };
      });
    out.push({
      utenteId: uid,
      giorni: righe,
      nIntere: righe.filter(r => r.intera).length,
      nParziali: righe.filter(r => !r.intera).length,
    });
  });
  return out;
}

// ── TIMBRATURE SOSPETTE ────────────────────────────────────────────────────
// Riepilogo delle timbrature che meritano un'occhiata. Puro: legge state e
// ritorna righe, non decide e non tocca niente.
//
// LA PARTE DIFFICILE NON È TROVARLE, È NON GRIDARE AL LUPO. Sui dati veri
// (2.208 sessioni) le coppie con lo STESSO identico intervallo erano 65, e
// sembravano ore contate due volte. Non lo erano:
//   · 41 sono lo SPLIT a mano di 2026/OC/00198 fra i due articoli gemelli
//     (posizione /20 e /40, 62,4 h per lato) — voluto da una persona;
//   · 24 sono le QUOTE dell'accorpamento, cioè un timbro spalmato sul gruppo —
//     il funzionamento previsto.
// Elencarle tutte avrebbe prodotto 65 righe di rumore e, in una settimana, un
// riquadro che nessuno guarda più. Per questo qui si segnala il doppione solo
// quando è sulla STESSA commessa: quello non ha nessuna spiegazione buona.
//
// Ritorna { righe, n, perTipo } — righe: { tipo, sessione, utenteId, quando,
// testo }. Tipi: 'aperta', 'lunga', 'doppione', 'sovrapposta'.
const SOSPETTE_ORE_APERTA = 7;
// L'ora della pausa pranzo, ripetuta qui perché il domain è PURO e non vede le
// costanti del kiosk. Se un giorno la pausa si sposta, va cambiata anche qui.
const PAUSA_ORA_SOSPETTE = 12;
const PAUSA_MIN_SOSPETTE = 30;
function timbratureSospette(soloOggiIso) {
  const ms = (s) => new Date(s.inizio).getTime();
  const fineMs = (s) => s.fine ? new Date(s.fine).getTime() : Date.now();
  const righe = [];
  const sessioni = (state.sessioni || []).filter(s => s && s.inizio);
  const nomeUt = (id) => {
    const u = (state.utenti || []).find(x => x.id === id);
    return (u && u.nome) || 'operatore';
  };
  const opDi = (s) => (state.operazioni || []).find(o => o.id === s.operazione_id);
  const dove = (s) => {
    const o = opDi(s);
    if (o) return (o.numero_ordine || '—') + '/' + (o.pos || '');
    if (s.attivita_id) {
      const a = (state.attivitaExtra || []).find(x => x.id === s.attivita_id);
      return (a && a.nome) || 'attività extra';
    }
    return '—';
  };
  const aggiungi = (tipo, s, testo) => righe.push({
    tipo, sessione: s, utenteId: s.utente_id,
    quando: toLocalISO(new Date(s.inizio)), testo,
  });

  // 1) DURATA ZERO: NON si segnala più (24 ago, decisione Nico).
  // Entrare pochi secondi in una commessa per chiuderla è un gesto VOLUTO e
  // frequente — lo stesso che il collega di Nico aveva raccontato per le fasi,
  // e che i dati confermano: dei 215 timbri sotto i 3 minuti, 112 sono su
  // commesse dove quell'operatore ha una fase completata, 86 entro 5 minuti,
  // mediana 6 secondi.
  // Se la commessa è raggruppata, lo split di quel tocco genera una quota a
  // zero per ogni membro: 15 righe su 19 dell'elenco venivano da lì. Erano il
  // sottoprodotto normale di un gesto normale, e riempivano la lista fino a
  // renderla inutile — che è il modo più rapido per far smettere di guardarla.
  // Lo split resta com'è (nessuna soglia minima): è il segnale a essere
  // sbagliato, non il meccanismo.

  sessioni.forEach(s => {
    const ore = (fineMs(s) - ms(s)) / 3600000;
    if (ore < SOSPETTE_ORE_APERTA) return;
    // 2) Aperta da troppo: l'unica che chiede un intervento ADESSO.
    if (!s.fine) {
      aggiungi('aperta', s, nomeUt(s.utente_id) + ' · ' + dove(s)
        + ' · aperta da ' + ore.toFixed(1).replace('.', ',') + ' h');
      return;
    }
    // 3) CHIUSA ma lunghissima: nessuno lavora 60 ore di fila, quindi da
    // qualche parte c'è un orario sbagliato. Va segnalata anche se è vecchia:
    // finché non la si corregge quelle ore restano dentro i conti (quella da
    // 62,6 h vale da sola il 28% di tutte le ore delle attività extra).
    // È il buco che aveva già il banner di Live, che guarda solo il presente.
    //
    // ECCEZIONE: se l'ha chiusa la PAUSA (fine alle 12:30 spaccate) non è
    // sfuggita a nessuno — l'ha chiusa il gestionale, e più di così non poteva
    // durare. Segnalarla vorrebbe dire gridare al lupo su una mattinata lunga:
    // chi attacca alle 5 arriva a 7,5 h prima di pranzo, ed è normale qui.
    const f = new Date(s.fine);
    if (f.getHours() === PAUSA_ORA_SOSPETTE && f.getMinutes() === PAUSA_MIN_SOSPETTE
        && f.getSeconds() === 0) return;
    aggiungi('lunga', s, nomeUt(s.utente_id) + ' · ' + dove(s) + ' · durata '
      + ore.toFixed(1).replace('.', ',') + ' h ('
      + fmtIT(toLocalISO(new Date(s.inizio))) + ' ' + fmtT(new Date(s.inizio))
      + ' → ' + fmtIT(toLocalISO(new Date(s.fine))) + ' ' + fmtT(new Date(s.fine)) + ')');
  });

  // 3) e 4): confronti a coppie, per persona e in ordine di inizio.
  const perUtente = new Map();
  sessioni.forEach(s => {
    if (!perUtente.has(s.utente_id)) perUtente.set(s.utente_id, []);
    perUtente.get(s.utente_id).push(s);
  });
  perUtente.forEach((lista, uid) => {
    lista.sort((a, b) => ms(a) - ms(b));
    for (let i = 1; i < lista.length; i++) {
      const p = lista[i - 1], c = lista[i];
      if (ms(c) >= fineMs(p) - 1000) continue;         // non si toccano
      const identico = Math.abs(ms(c) - ms(p)) < 2000
        && Math.abs(fineMs(c) - fineMs(p)) < 2000;
      if (identico) {
        // Stesso intervallo su commesse diverse = split o quote di gruppo:
        // spiegato, non si segnala (vedi commento in testa).
        if ((p.operazione_id || null) !== (c.operazione_id || null)) continue;
        aggiungi('doppione', c, nomeUt(uid) + ' · ' + dove(c)
          + ' · due timbri identici sulla stessa commessa');
        continue;
      }
      // Accavallamento parziale: una delle due ha un orario sbagliato.
      const oraP = fmtT(new Date(p.inizio)) + '→' + (p.fine ? fmtT(new Date(p.fine)) : 'aperta');
      const oraC = fmtT(new Date(c.inizio)) + '→' + (c.fine ? fmtT(new Date(c.fine)) : 'aperta');
      aggiungi('sovrapposta', c, nomeUt(uid) + ' · ' + oraP + ' si accavalla con ' + oraC);
    }
  });

  const filtrate = soloOggiIso ? righe.filter(r => r.quando === soloOggiIso) : righe;
  filtrate.sort((a, b) => String(b.quando).localeCompare(String(a.quando)));
  const perTipo = {};
  filtrate.forEach(r => { perTipo[r.tipo] = (perTipo[r.tipo] || 0) + 1; });
  return { righe: filtrate, n: filtrate.length, perTipo };
}

// ── ACCAVALLAMENTI: si impediscono, non si rincorrono ──────────────────────
// Una persona non può lavorare in due posti nello stesso momento: se due suoi
// timbri si sovrappongono, uno dei due ha un orario sbagliato e le ore sono
// contate due volte. Sui dati veri erano 5 casi (giugno-agosto).
// Ritorna la PRIMA sessione in conflitto, o null. `escludiId` serve quando si
// sta modificando una sessione esistente (non deve accavallarsi con sé stessa).
// Estremi che si toccano NON sono conflitto: chiudo alle 10:00 e riparto alle
// 10:00 è la cosa normale che succede tutto il giorno.
function sessioneInConflitto(utenteId, inizioIso, fineIso, escludiId) {
  if (!utenteId || !inizioIso) return null;
  const a1 = new Date(inizioIso).getTime();
  // Una sessione aperta occupa da qui in avanti: per il confronto vale "adesso"
  // se è già passata, altrimenti il suo stesso inizio.
  const a2 = fineIso ? new Date(fineIso).getTime() : Math.max(Date.now(), a1);
  if (!(a2 > a1)) return null;
  const trovata = (state.sessioni || []).find(s => {
    if (!s || s.utente_id !== utenteId || s.id === escludiId || !s.inizio) return null;
    const b1 = new Date(s.inizio).getTime();
    const b2 = s.fine ? new Date(s.fine).getTime() : Math.max(Date.now(), b1);
    if (!(b2 > b1)) return false;          // durata zero: non occupa niente
    return a1 < b2 && b1 < a2;             // si intersecano davvero
  });
  return trovata || null;
}

/* ═══════════════════════════════════════════════════════════════════
   IMPORT ORDINI DALL'ESTRAZIONE ERP (25 ago 2026)

   Funzione PURA: riceve le righe già lette dall'xlsx (array di oggetti
   intestazione→valore, come li dà SheetJS) più le anagrafiche, e ritorna
   il PIANO di import. Non scrive niente: decide e dichiara.
   Le regole stanno qui e non nella UI perché sono la parte che va
   verificata sui dati veri prima di toccare il database.

   Decisioni prese con Nico il 25 ago, tutte visibili nel codice sotto:
   · Sezionali OC e OD (gli OD dal 27 nov, Nico: "si' apri agli OD"; il 25 ago
     erano stati esclusi). Gli altri si scartano dichiarandoli.
   · Senzani + riferimento che inizia per EL → le righe si FONDONO in una
     sola commessa per ordine: articolo `BOX_<riferimento>`, descrizione
     `SBNE`, pos 0010, quantità 1, prezzo = somma degli imponibili.
     Riproduce esattamente le 11 commesse BOX già a sistema.
     ⚠ Fusione di righe DEL FILE, da non confondere con la funzione
     "⊞ Raggruppa" dell'app (`gruppo_id`), che è un'altra cosa: là si
     spalmano le ore fra commesse distinte, qui le righe dell'estrazione
     non diventano mai commesse. L'import non tocca nessun gruppo.
   · quantità = "Quantita UMI Ordine/Offerta" (l'ordinato, non la residua).
   · scadenza  = "Data Rich. Evasione". 2958465 = 9999-12-31 è la
     sentinella "nessuna data" dell'ERP, non una scadenza tra 8000 anni.
   · Il file è una FOTOGRAFIA: una commessa già presente si AGGIORNA
     (solo quantità, scadenza, prezzo), non si duplica. Tutto il resto —
     stato, fasi, addetti, note, gruppi — è lavoro fatto dentro il
     gestionale e l'import non lo tocca.
   · Una commessa completata o spedita NON si tocca mai, nemmeno per
     aggiornarla: si conta e si dichiara. Una fotografia dell'ERP non deve
     poter riaprire un lavoro finito.
   ═══════════════════════════════════════════════════════════════════ */

// Intestazioni cercate, in ordine di preferenza: prima i nomi veri
// dell'estrazione ERP, poi quelli dell'export del gestionale (così il giro
// esporta→reimporta continua a funzionare come prima).
const IMPORT_ORDINI_COLONNE = {
  eser:       ['eser', 'esercizio', 'anno'],
  sz:         ['sz cl', 'sz', 'sigla'],
  ord:        ['ord/off cliente', 'ord', 'ordine', 'numero'],
  riga:       ['riga', 'pos', 'posizione'],
  codArt:     ['codice articolo', 'codice', 'articolo'],
  descrArt:   ['descrizione articolo', 'descrizione'],
  scadenza:   ['data rich. evasione', 'data richiesta evasione', 'scadenza'],
  qta:        ['quantita umi ordine/offerta', 'quantita umi ordine/offerta',
               'quantita', 'qta'],
  cliente:    ['ragione sociale', 'cliente', 'nome cliente'],
  residua:    ['quantita residua', 'qta residua', 'residua'],
  rif:        ['riferimento cliente', 'rifer. cliente', 'riferimento'],
  // La SECONDA casella del riferimento, che l'ERP tiene in una colonna sua.
  // Non e' un doppione di 'rif': su questo foglio Elcotec scrive il suo ODP
  // SOLO qui e lascia vuota l'altra, quindi senza questa colonna i suoi
  // riferimenti (40 commesse su un import solo) entravano vuoti.
  // ⚠ Serve come RIPIEGO, mai come sostituto: dove tutte e due sono piene
  // vince 'rif'. Sacmi ci mette la posizione del SUO ordine (POS0040), che
  // non e' il riferimento; JMA ci ricopia lo stesso numero. Prendere questa
  // quando l'altra c'e' peggiorerebbe il dato invece di completarlo.
  rif2:       ['rifer. cliente'],
  prezzo:     ['prezzo netto riga', 'prezzo'],
  imponibile: ['impon. totale riga', 'imponibile'],
  // Data dell'ordine del cliente (2 dic, `operazioni.data_ordine`). Facoltativa: se il
  // foglio di Alnus non ce l'ha, le righe nuove entrano senza.
  dataOrdine: ['data ordine', 'data ord.', 'data documento', 'data doc.', 'data doc'],
  // Stato della riga nell'ERP: 50 aperta, 80 evasa (28 nov). Facoltativa.
  stRig:      ['st. rig', 'stato riga'],
};

// Senza queste il file non è un'estrazione ordini e non si va avanti.
const IMPORT_ORDINI_OBBLIGATORIE = ['ord', 'riga', 'codArt', 'scadenza', 'qta', 'cliente'];

// Data da cella Excel: Date (SheetJS con cellDates), seriale, o testo.
// Il seriale si converte in UTC e si affetta a 10 caratteri: costruirlo in
// ora locale e riformattarlo poi è la trappola della sezione ORARI —
// una data a mezzanotte torna indietro di un giorno.
function importOrdiniData(v) {
  if (v === null || v === undefined || v === '') return null;
  // La sentinella va riconosciuta su OGNI strada, non solo sul seriale:
  // l'app legge con cellDates:true, quindi 2958465 arriva come Date e il
  // controllo numerico qui sotto non la vedrebbe mai. Senza questo, una
  // commessa entrerebbe con scadenza 31/12/9999 invece di essere scartata.
  const fuoriScala = iso => (iso && Number(iso.slice(0, 4)) >= 9999) ? null : iso;
  // Riconosciuta dai metodi e non con `instanceof Date`: fra contesti diversi
  // (il banco di prova ne usa uno) `instanceof` e' falso su una Date perfetta,
  // e la data finirebbe nel ramo numerico senza che niente lo segnali.
  if (v && typeof v.getFullYear === 'function' && !isNaN(v.getTime())) {
    // SheetJS costruisce le date a mezzanotte LOCALE: si leggono in locale.
    // (Il seriale 45541 diventa 2024-09-05T22:00Z, cioe' il 6 settembre qui:
    // leggerlo in UTC lo farebbe arretrare di un giorno.)
    return fuoriScala(v.getFullYear() + '-' + String(v.getMonth() + 1).padStart(2, '0')
      + '-' + String(v.getDate()).padStart(2, '0'));
  }
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) {
    // 2958465 = 9999-12-31: l'ERP la usa per dire "nessuna data".
    if (n >= 2958465) return null;
    return new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (m) return fuoriScala(m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0'));
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return fuoriScala(m[1] + '-' + m[2] + '-' + m[3]);
  return null;
}

// Chiave per riconoscere DUE SCRITTURE DELLA STESSA DITTA (25 ago, dopo il
// danno). L'ERP scrive `CABLOTECH SRL`, il gestionale `Cablotech S.r.l.`:
// confrontando solo minuscole e spazi sembrano due aziende diverse, e
// l'import ne creava una nuova accanto a quella che c'era gia'.
// Si toglie tutto cio' che non e' lettera o cifra — punti, spazi, trattini,
// accenti — perche' la differenza sta sempre nella forma giuridica
// (SRL / S.r.l. / S.R.L., snc / S.n.c.), mai nel nome.
// Provata su tutte e 32 le aziende in anagrafica: 32 chiavi distinte,
// nessuna coppia di ditte diverse finisce sulla stessa chiave.
// Toglie gli accenti: serve sia alle intestazioni (l'ERP mescola "Quantita"
// e "Quantità" nello stesso foglio) sia ai nomi delle ditte.
function senzaAccenti(s) {
  return String(s === null || s === undefined ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function importOrdiniChiaveNome(nome) {
  return String(nome === null || nome === undefined ? '' : nome).toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

// IL RIFERIMENTO DI JMA E' DIVISO IN DUE (28 nov, Nico: "il file excel con gli OD, hai visto
// che ci sono due colonne rif. cliente e riferimento cliente? un brutto lavoro su Alnus").
// Sugli OD di JMA «Rifer. Cliente» porta una meta' (1063316) e «Riferimento Cliente» l'altra
// (70020749): si uniscono, «1063316 / 70020749» (forma scelta da Nico). Solo JMA e solo
// quando sono DIVERSE: sugli OC di JMA le due colonne ripetono lo stesso numero. Per tutti gli
// altri resta la regola di prima: «Riferimento Cliente», e se e' vuota «Rifer. Cliente».
function importOrdiniRiferimento(rif, rif2, nomeCliente) {
  const a = String(rif == null ? '' : rif).trim(), b = String(rif2 == null ? '' : rif2).trim();
  if (a && b && a !== b && /^jma/.test(importOrdiniChiaveNome(nomeCliente))) return b + ' / ' + a;
  return a || b;
}

// La fusione BOX vale per Senzani e per nessun altro: sui dati veri il
// prefisso EL è esclusivamente suo (177 righe su 177), ma il vincolo sul
// cliente resta esplicito perché un domani un altro cliente potrebbe usare
// la stessa sigla per cose sue.
function importOrdiniEBox(nomeCliente, riferimento) {
  return /senzani/i.test(String(nomeCliente || ''))
    && /^EL/i.test(String(riferimento || '').trim());
}

// Lo stesso kit, ma visto dal lato DATABASE. `importOrdiniEBox` giudica una
// riga del file (cliente + riferimento); qui la riga del file non c'e' per
// niente — e' esattamente il caso in esame — quindi il kit si riconosce da
// com'e' fatta la commessa. A sistema convivono due convenzioni: `BOX_EL000511`
// (le crea l'import) e `SZ-D34807_BOX` (le piu' vecchie, fatte a mano).
// `PJS-BOX_TOUCH` NON e' un kit: e' un prodotto vero, e infatti non e' di
// Senzani — per questo il vincolo sul cliente non si puo' togliere.
function importOrdiniCommessaBox(codiceArticolo, nomeCliente) {
  const c = String(codiceArticolo || '').trim();
  return /senzani/i.test(String(nomeCliente || ''))
    && (/^BOX_/i.test(c) || /_BOX$/i.test(c));
}

function analizzaImportOrdini(righe, ctx) {
  righe = righe || [];
  ctx = ctx || {};
  const articoli   = ctx.articoli   || [];
  const aziende    = ctx.aziende    || [];
  const operazioni = ctx.operazioni || [];
  const spedizioni = ctx.spedizioni || [];

  const out = {
    righeLette: righe.length, mappa: {}, colonneMancanti: [],
    scartate: [], scartatePerMotivo: {},
    box: [], nuove: [], aggiornamenti: [], bloccate: [], invariate: 0,
    clientiDaCreare: [], articoliDaCreare: [], clientiRiconosciuti: [],
    clientiDaRinominare: [], rinomineImpossibili: [], residuiDiscordanti: [],
    scadenzeDiscordanti: [],
    prezziDiscordanti: [],
    prezziFuoriStorico: [],
    senzaCodice: [], statiDiscordanti: { chiuseQui: [], viveQui: [], prodotteNonSpedite: [] },
  };
  if (!righe.length) return out;

  const norm = s => String(s === null || s === undefined ? '' : s).toLowerCase().trim();
  const headers = Object.keys(righe[0]);
  const quantiPieni = h => righe.reduce((n, r) =>
    n + ((r[h] !== '' && r[h] !== null && r[h] !== undefined) ? 1 : 0), 0);
  const trova = (cands) => {
    for (const c of cands) {
      // SheetJS rinomina le intestazioni doppie con un suffisso _1: l'estrazione
      // ERP ne ha due chiamate "Riferimento Cliente", e quella con i dati è la
      // seconda. Fra omonime vince quella che ha davvero qualcosa dentro,
      // altrimenti il riferimento — la chiave di tutta la regola Senzani —
      // arriverebbe vuoto senza che nessuno se ne accorga.
      // Il .trim() DOPO aver tolto il suffisso non e' pignoleria: le
      // intestazioni dell'ERP finiscono con uno spazio, quindi la seconda
      // omonima diventa "Riferimento Cliente _1" e senza questo trim
      // resterebbe "riferimento cliente " — che non combacia con niente.
      // Gli ACCENTI si tolgono da tutte e due le parti: l'ERP scrive
      // "Quantita UMI Ordine/Offerta" senza accento e "Quantità Residua" con,
      // nello stesso foglio. Inseguire le varianti a mano nella lista dei
      // candidati non finirebbe mai — e la colonna residua era gia' sfuggita
      // proprio cosi'.
      const match = headers.filter(h => senzaAccenti(norm(h)) === c
        || senzaAccenti(norm(h).replace(/_\d+$/, '').trim()) === c);
      if (match.length) return match.slice().sort((a, b) => quantiPieni(b) - quantiPieni(a))[0];
    }
    return null;
  };
  Object.keys(IMPORT_ORDINI_COLONNE).forEach(k => { out.mappa[k] = trova(IMPORT_ORDINI_COLONNE[k]); });
  out.colonneMancanti = IMPORT_ORDINI_OBBLIGATORIE.filter(k => !out.mappa[k]);
  if (out.colonneMancanti.length) return out;

  // Indici sulle anagrafiche
  const artByCod = {};
  articoli.forEach(a => { if (a.codice) artByCod[norm(a.codice)] = a; });

  // ── ULTIMO PREZZO CONOSCIUTO DI OGNI ARTICOLO ────────────────────────
  // Serve all'allerta sui prezzi delle commesse NUOVE (9 set, chiesto da
  // Nico): su quelle esistenti si confronta il prezzo con quello della
  // commessa stessa, ma una commessa nuova non ha un prima — e allora il
  // metro e' l'ultima volta che quel prodotto e' stato ordinato.
  // Stessa fonte e stesso ordine di `storicoPrezziArticolo`, che e' il
  // listino mostrato nella scheda prodotto: se le due cose divergessero, il
  // gestionale direbbe due cose diverse sullo stesso prezzo.
  const ultimoPrezzoArt = {};
  operazioni.forEach(o => {
    if (!o || !o.articolo_id || !(Number(o.prezzo_unitario) > 0)) return;
    const quando = String(o.created_at || o.scadenza || '');
    const gia = ultimoPrezzoArt[o.articolo_id];
    if (!gia || quando > gia.quando) {
      ultimoPrezzoArt[o.articolo_id] = {
        prezzo: Number(o.prezzo_unitario), quando,
        numeroOrdine: o.numero_ordine || null, clienteId: o.cliente_id || null,
      };
    }
  });
  // Un indice solo sui clienti, per chiave (la stessa ditta comunque scritta).
  // Se la stessa ditta compare piu' volte vince la scheda PIU' VECCHIA: e'
  // quella con le commesse e lo storico attaccati. Non e' teoria — finche' i
  // doppioni del 25 ago non sono ripuliti, cercare per nome esatto
  // aggancerebbe la scheda vuota nata quel giorno invece di quella vera.
  // A parita' di eta' vince il nome scritto identico al file.
  const cliByChiave = {};
  aziende.forEach(a => {
    const k = importOrdiniChiaveNome(a.nome);
    if (!k) return;
    const gia = cliByChiave[k];
    if (!gia) { cliByChiave[k] = a; return; }
    const piuVecchia = String(a.created_at || '') < String(gia.created_at || '');
    const stessaEta  = String(a.created_at || '') === String(gia.created_at || '');
    if (piuVecchia || (stessaEta && norm(a.nome) < norm(gia.nome))) cliByChiave[k] = a;
  });
  // La posizione si confronta come NUMERO, non come testo (25 ago, dopo il
  // danno). Le commesse piu' vecchie hanno `pos` senza zeri davanti — "40"
  // invece di "0040", 191 su 468 — e l'import, che scrive la forma con gli
  // zeri, non le riconosceva: invece di aggiornarle ne creava una accanto.
  // 55 commesse doppie in una passata sola.
  // Le NUOVE continuano a nascere con gli zeri (e' la forma dell'app): qui
  // cambia solo il modo di CERCARE quelle che ci sono gia'.
  const chiaveOp = (numOrd, pos) => {
    const p = (pos === null || pos === undefined || pos === '') ? '' : Number(pos);
    return (numOrd || '') + '|' + (Number.isFinite(p) ? p : String(pos).trim());
  };
  const opByChiave = {};
  operazioni.forEach(o => {
    const k = chiaveOp(o.numero_ordine, o.pos);
    // Se lo stesso ordine+posizione esiste gia' due volte (i doppioni del
    // 25 ago), vince la piu' VECCHIA: e' quella con la storia attaccata.
    const gia = opByChiave[k];
    if (!gia || String(o.created_at || '') < String(gia.created_at || '')) opByChiave[k] = o;
  });

  const val = (r, k) => {
    const col = out.mappa[k];
    if (!col) return '';
    const v = r[col];
    return (v === null || v === undefined) ? '' : String(v).trim();
  };
  // Il riferimento, con il ripiego sulla seconda colonna: si guarda RIGA PER
  // RIGA, non colonna per colonna. La scelta della colonna e' globale, ma
  // quale delle due sia piena cambia da cliente a cliente dentro lo stesso
  // foglio — Senzani sta solo nella prima, Elcotec solo nella seconda.
  const valRif = (r) => val(r, 'rif') || val(r, 'rif2');

  const scarta = (nRiga, motivo) => {
    out.scartate.push({ riga: nRiga, motivo });
    out.scartatePerMotivo[motivo] = (out.scartatePerMotivo[motivo] || 0) + 1;
  };

  // Passata 1: normalizzazione riga per riga
  const singole = [];
  const daFondere = {};            // "numeroOrdine::riferimento" -> righe del box
  // Tutte le chiavi ordine+posizione VISTE nel file, anche quelle di righe
  // poi scartate o fuse: servono a non far sembrare sparita da Alnus una
  // commessa la cui riga nel file c'e', solo non importabile.
  const chiaviViste = new Set();
  // Tutti i riferimenti Senzani presenti nel file, per giudicare i kit BOX
  // (vedi il blocco degli stati discordanti in fondo).
  const rifSenzaniFile = new Set();
  righe.forEach((r, i) => {
    const nRiga = i + 2;                     // +2: la riga 1 sono le intestazioni
    const sz = (val(r, 'sz') || 'OC').toUpperCase();
    if (sz !== 'OC' && sz !== 'OD') return scarta(nRiga, 'sezionale ' + sz + ' (si importano solo OC e OD)');
    // RIGHE EVASE (28 nov): l'import legge il file come «le righe ancora aperte» (assente =
    // chiusa per Alnus). Un'estrazione con TUTTI gli ordini il 28 nov ha creato 1135
    // commesse da fare con righe gia' spedite in Alnus. «St. Rig» 80 = evasa (50 = aperta):
    // si scarta e si dichiara, e NON conta come vista, cosi' per gli stati discordanti
    // vale come chiusa — che e' quello che dice Alnus. Senza la colonna, come prima.
    if (val(r, 'stRig') === '80') return scarta(nRiga, 'riga evasa in Alnus (St. Rig 80)');

    const ord = val(r, 'ord');
    if (!ord) return scarta(nRiga, 'numero ordine mancante');
    const eser = val(r, 'eser');
    const numeroOrdine = (eser ? eser + '/' : '') + sz + '/' + String(ord).padStart(5, '0');
    const pos = String(val(r, 'riga') || '').padStart(4, '0');
    chiaviViste.add(chiaveOp(numeroOrdine, pos));

    const clienteNome = val(r, 'cliente');
    if (!clienteNome) return scarta(nRiga, 'cliente mancante');

    // Il riferimento Senzani si registra QUI, prima di sapere se la riga si
    // importa: e' il solo legame fra le 15-18 righe di Alnus e il kit che da
    // noi e' una commessa sola. Anche una riga scartata piu' avanti (scadenza
    // mancante) resta la prova che quel kit in Alnus e' ancora aperto, e
    // raccoglierlo dopo gli scarti farebbe sparire proprio quella prova.
    // Si prendono TUTTI i riferimenti Senzani, non solo gli EL fusi in BOX:
    // i kit piu' vecchi hanno riferimenti di altra forma (A09102, D34807) e
    // vanno confrontati con la stessa domanda.
    if (/senzani/i.test(clienteNome)) {
      const rifSenz = String(valRif(r) || '').trim().toUpperCase();
      if (rifSenz) rifSenzaniFile.add(rifSenz);
    }

    const scadenza = importOrdiniData(r[out.mappa.scadenza]);
    if (!scadenza) return scarta(nRiga, 'scadenza mancante o sentinella 9999');

    const qta = Math.round(Number(val(r, 'qta')));
    if (!Number.isFinite(qta) || qta <= 0) return scarta(nRiga, 'quantita mancante o non valida');

    const prezzo     = Number(val(r, 'prezzo')) || 0;
    const imponibile = Number(val(r, 'imponibile')) || (prezzo * qta);
    const rif        = importOrdiniRiferimento(val(r, 'rif'), val(r, 'rif2'), clienteNome);

    const base = {
      nRiga, numeroOrdine, pos, clienteNome, scadenza, qta, prezzo, imponibile,
      riferimento: rif || null,
      dataOrdine: out.mappa.dataOrdine ? importOrdiniData(r[out.mappa.dataOrdine]) : null,
      // La residua NON si importa: il gestionale la sa gia' calcolare da solo
      // (ordinato meno spedito) ed e' un derivato — regola di casa, derivati
      // live e mai materializzati. Si tiene solo per CONFRONTARLA: dove i due
      // numeri non tornano, uno dei due sistemi e' indietro sulle spedizioni.
      residuaFile: val(r, 'residua') === '' ? null : Number(val(r, 'residua')),
      codArt: val(r, 'codArt'), descrArt: val(r, 'descrArt'),
    };

    if (importOrdiniEBox(clienteNome, rif)) {
      const k = numeroOrdine + '::' + rif.toUpperCase();
      (daFondere[k] = daFondere[k] || []).push(base);
      return;
    }
    if (!base.codArt) {
      // Senza codice articolo la riga NON si carica (regola di Nico, 27 ago):
      // sono voci descrittive — manodopera, minuteria — non pezzi da produrre.
      // ⚠ Il 25 ago la regola era l'opposta (\"il codice deve esserci sempre,
      // segnala l'errore\") e queste righe finivano in un riquadro rosso da
      // correggere in Alnus. Non era un errore: e' come l'ERP descrive certe
      // voci. Restano elencate perche' sapere cosa non e' entrato serve, ma
      // sono uno scarto normale e non una cosa da andare a sistemare.
      out.senzaCodice.push({
        numeroOrdine, pos, quantita: qta, prezzo,
        cliente: clienteNome, descrizione: base.descrArt || '(nessuna descrizione)',
      });
      return scarta(nRiga, 'riga descrittiva senza codice articolo (es. manodopera)');
    }
    singole.push(base);
  });

  // Passata 2: ogni insieme di righe Senzani diventa UNA commessa BOX.
  // La scadenza del box e' la PIU' VICINA del gruppo di righe: il kit e'
  // pronto quando e' pronto tutto, quindi comanda la data piu' stringente.
  // Sui dati di oggi le righe fuse hanno tutte la stessa data, ma non e'
  // garantito e un domani la differenza deve saltare fuori, non sparire.
  const voci = singole.map(v => Object.assign({ origine: 'riga', righeOrigine: [v.nRiga] }, v));
  Object.keys(daFondere).sort().forEach(k => {
    const arr = daFondere[k];
    const rif = k.split('::')[1];
    const scadenze = arr.map(x => x.scadenza).sort();
    const voce = {
      origine: 'box',
      nRiga: arr[0].nRiga,
      righeOrigine: arr.map(x => x.nRiga),
      numeroOrdine: arr[0].numeroOrdine,
      pos: '0010',
      clienteNome: arr[0].clienteNome,
      scadenza: scadenze[0],
      scadenzeDiverse: new Set(scadenze).size > 1,
      qta: 1,
      prezzo: Math.round(arr.reduce((s, x) => s + x.imponibile, 0) * 100) / 100,
      riferimento: rif,
      codArt: 'BOX_' + rif,
      descrArt: 'SBNE',
      nRigheFuse: arr.length,
    };
    voci.push(voce);
    out.box.push(voce);
  });

  // Passata 3: confronto con quello che c'e' gia'
  const clientiNuovi = {}, articoliNuovi = {}, riconosciuti = {}, rinomine = {};
  voci.forEach(v => {
    // Il cliente si cerca prima col nome esatto, poi con la chiave che ignora
    // la forma giuridica. La SCHEDA e' sempre quella che c'e' gia' (l'id non
    // cambia mai, quindi commesse e storico restano attaccati); quello che
    // cambia e' il NOME, che d'ora in poi lo detta Alnus.
    const cli = cliByChiave[importOrdiniChiaveNome(v.clienteNome)] || null;
    const art = artByCod[norm(v.codArt)] || null;
    v.cliente = cli;
    v.articolo = art;
    // Scritto diversamente: la scheda va RINOMINATA per allinearla al file
    // (decisione Nico 25 ago: Alnus e' la fonte del nome). Si raccoglie qui e
    // si dichiara nell'anteprima — un nome che cambia si vede in Gantt, negli
    // export e nelle analisi, quindi non puo' succedere in silenzio.
    v.clienteDicituraDiversa = (cli && cli.nome !== v.clienteNome) ? cli.nome : null;
    if (v.clienteDicituraDiversa) {
      riconosciuti[v.clienteNome] = cli.nome;
      (rinomine[cli.id] = rinomine[cli.id] || { id: cli.id, da: cli.nome, a: {} }).a[v.clienteNome] = true;
    }
    if (!cli) clientiNuovi[v.clienteNome] = true;
    if (!art) articoliNuovi[v.codArt] = v.descrArt || null;

    // Minuti pagati, stessa scala di priorita' di "+ Nuovo ordine": la regola
    // tariffa cliente (prezzo / euro-ora x 60) prima del default articolo.
    // `operazioni.minuti_unitari` e' INTEGER: sempre al minuto intero.
    const tariffa = Number(cli && cli.tariffa_cliente) || 0;
    v.minutiDaTariffa = (tariffa > 0 && v.prezzo > 0);
    v.minutiUnitari = v.minutiDaTariffa
      ? Math.round(v.prezzo / tariffa * 60)
      : ((art && art.minuti_unitari != null) ? Math.round(Number(art.minuti_unitari)) : 0);

    const op = opByChiave[chiaveOp(v.numeroOrdine, v.pos)] || null;
    v.esistente = op;
    if (!op) {
      // ── ALLERTA PREZZO SULLO STORICO ────────────────────────────────
      // Una commessa esistente il prezzo ce l'ha gia, e il confronto lo fa
      // `prezziDiscordanti`. Una NUOVA non ha un prima: finora entrava col
      // prezzo del file e nessuno guardava se fosse quello di sempre.
      // ⚠ I BOX restano fuori: il loro prezzo e la SOMMA degli imponibili
      // delle righe fuse, quindi cambia col contenuto ed e giusto che cambi.
      // Confrontarlo con l'ultima volta darebbe un allarme a ogni import.
      const ultimo = (art && v.origine !== 'box') ? ultimoPrezzoArt[art.id] : null;
      const pNuovo = v.prezzo > 0 ? v.prezzo : null;
      if (ultimo && pNuovo !== null && Math.abs(ultimo.prezzo - pNuovo) > 0.005) {
        const qta = Number(v.qta) || 0;
        out.prezziFuoriStorico.push({
          numeroOrdine: v.numeroOrdine, pos: v.pos, cliente: v.clienteNome,
          codArt: v.codArt, file: pNuovo, ultimo: ultimo.prezzo,
          ultimoOrdine: ultimo.numeroOrdine,
          ultimoQuando: ultimo.quando ? String(ultimo.quando).slice(0, 10) : null,
          // Lo stesso prodotto a un cliente diverso e un caso a se: sui dati
          // veri non succede mai (ogni codice e di un cliente solo), ma se
          // succedesse due prezzi diversi sarebbero legittimi, e chi guarda
          // deve poterlo capire dalla riga invece di dedurlo.
          altroCliente: !!(cli && ultimo.clienteId && cli.id !== ultimo.clienteId),
          qta,
          scarto: pNuovo - ultimo.prezzo,
          scartoPerc: ultimo.prezzo > 0
            ? Math.round((pNuovo - ultimo.prezzo) / ultimo.prezzo * 100) : null,
          impatto: (pNuovo - ultimo.prezzo) * qta,
        });
      }
      out.nuove.push(v);
      return;
    }
    if (op.stato === 'completata' || op.stato === 'spedita') { out.bloccate.push(v); return; }

    // Solo i campi che vengono davvero dall'ERP.
    const campi = [];
    if (Number(op.quantita) !== v.qta) campi.push({ campo: 'quantita', da: op.quantita, a: v.qta });
    // ⚠ LA SCADENZA NON SI RIALLINEA (7 set, deciso da Nico: "quando
    // importiamo ordini da Alnus, niente allineamento date di consegne...
    // valgono solo se importazione iniziale, poi se vengono modificate su
    // app si lasciano cosi'").
    // La data con cui una commessa NASCE viene da Alnus; da li' in poi e'
    // una decisione di pianificazione presa qui dentro — si sposta guardando
    // il carico, i fermi, le priorita' — e una fotografia dell'ERP non deve
    // poterla scavalcare. Era il caso peggiore di tutti: la data non torna
    // indietro da sola, e chi l'aveva spostata non se ne accorgeva.
    // Si DICHIARA la divergenza invece di imporla, come gia' si fa per le
    // residue: chi guarda decide, e la mossa la fa a mano.
    if ((op.scadenza || null) !== v.scadenza) {
      out.scadenzeDiscordanti.push({
        numeroOrdine: v.numeroOrdine, pos: v.pos, cliente: v.clienteNome,
        qui: op.scadenza || null, file: v.scadenza,
        // Il VERSO conta: una consegna anticipata stringe i tempi e va
        // guardata subito, una posticipata libera spazio. La mossa che
        // chiedono e' diversa, e metterle nello stesso mucchio le nasconde.
        verso: !op.scadenza ? 'qui non c e'
          : (String(v.scadenza) < String(op.scadenza) ? 'anticipata' : 'posticipata'),
      });
    }
    const prezzoNuovo   = v.prezzo > 0 ? v.prezzo : null;
    const prezzoVecchio = (op.prezzo_unitario === null || op.prezzo_unitario === undefined)
      ? null : Number(op.prezzo_unitario);
    const prezzoCambia = (prezzoVecchio === null) !== (prezzoNuovo === null)
      || (prezzoVecchio !== null && prezzoNuovo !== null && Math.abs(prezzoVecchio - prezzoNuovo) > 0.005);
    // ⚠ IL PREZZO NON SI RIALLINEA (9 set, confermato da Nico: funziona come
    // la data di scadenza — import la prima volta, poi le modifiche fatte in
    // app non devono essere riallineate).
    // Il prezzo con cui una commessa NASCE viene da Alnus. Da li in poi e una
    // decisione commerciale presa qui, e una fotografia dell'ERP non deve
    // poterla scavalcare in silenzio: sono soldi, e chi l'aveva corretto non
    // se ne accorgeva.
    // Si DICHIARA la divergenza invece di imporla, come per le scadenze e per
    // le residue: chi guarda decide, e la mossa la fa a mano.
    if (prezzoCambia) {
      const qta = Number(v.qta) || 0;
      out.prezziDiscordanti.push({
        numeroOrdine: v.numeroOrdine, pos: v.pos, cliente: v.clienteNome,
        codArt: v.codArt, qui: prezzoVecchio, file: prezzoNuovo, qta,
        // Lo scostamento in EURO sulla riga: e il numero con cui si decide se
        // vale la pena guardare. Un centesimo su un pezzo e rumore, lo stesso
        // centesimo su mille pezzi no.
        impatto: ((prezzoNuovo || 0) - (prezzoVecchio || 0)) * qta,
        verso: prezzoVecchio === null ? 'qui non c e'
          : prezzoNuovo === null ? 'Alnus non ce l ha'
          : (prezzoNuovo > prezzoVecchio ? 'in aumento' : 'in calo'),
      });
    }

    // Il RIFERIMENTO si riallinea come gli altri: nasce in Alnus, non e'
    // lavoro fatto qui dentro. Finche' restava fuori, una commessa importata
    // prima che si leggesse la seconda colonna teneva il riferimento vuoto
    // PER SEMPRE — rimportare non lo riempiva (le 40 Elcotec del 7 set).
    // ⚠ Solo DOVE IL FILE CE L'HA. Un foglio che su quella riga non porta
    // niente non cancella quello che c'e' gia': allineare vuol dire portare
    // quello che l'ERP SA, non svuotare in base a quello che non sa. Il
    // campo si scrive anche a mano dalla scheda commessa, e un'estrazione
    // parziale non deve poter azzerare quel lavoro.
    const rifVecchio = String(op.riferimento_cliente || '').trim();
    if (v.riferimento && v.riferimento !== rifVecchio) {
      campi.push({ campo: 'riferimento', da: op.riferimento_cliente || null, a: v.riferimento });
    }

    if (!campi.length) { out.invariate++; return; }
    out.aggiornamenti.push({ voce: v, op, campi });
  });

  out.clientiDaCreare  = Object.keys(clientiNuovi).sort();
  // ── Controllo incrociato sulla quantita' residua ──
  // Alnus dice quanto resta da evadere; qui lo si ricalcola da ordinato meno
  // spedito. Se i due non tornano, non c'e' un numero da correggere: c'e' una
  // spedizione che uno dei due sistemi non ha registrato. Si dichiara e basta,
  // non si tocca niente — quale dei due sia indietro lo sa solo chi guarda.
  // I BOX restano fuori: la loro quantita' e' 1 kit, non confrontabile con le
  // residue delle righe che ci sono state fuse dentro.
  const spedPerOp = {};
  spedizioni.forEach(s => {
    spedPerOp[s.operazione_id] = (spedPerOp[s.operazione_id] || 0) + Number(s.quantita || 0);
  });
  voci.forEach(v => {
    if (v.origine === 'box' || !v.esistente) return;
    if (v.residuaFile === null || !Number.isFinite(v.residuaFile)) return;
    const spedito = spedPerOp[v.esistente.id] || 0;
    const residuoQui = Number(v.esistente.quantita || 0) - spedito;
    if (residuoQui === v.residuaFile) return;
    out.residuiDiscordanti.push({
      numeroOrdine: v.numeroOrdine, pos: v.pos, stato: v.esistente.stato,
      ordinato: Number(v.esistente.quantita || 0), spedito, residuoQui,
      residuaFile: v.residuaFile,
      // Se anche l'ORDINATO e' diverso, le due residue non sono nemmeno
      // calcolate sulla stessa base e dirlo cambia la lettura della riga.
      // Succede sulle commesse chiuse, che l'import non aggiorna mai.
      ordinatoFile: v.qta,
      basiDiverse: Number(v.esistente.quantita || 0) !== Number(v.qta),
      // Chi dei due e' indietro, per come si legge il numero:
      // se qui risulta spedito piu' che la', e' Alnus a non saperlo.
      chiIndietro: residuoQui < v.residuaFile ? 'alnus' : 'gestionale',
    });
  });
  // ── I due sistemi viaggiano in parallelo? ──
  // L'estrazione contiene SOLO gli ordini ancora in corso su Alnus (scelta
  // voluta). Quindi la presenza o l'ASSENZA di una riga nel file e' essa
  // stessa un'informazione di stato, e si legge nei due versi:
  //   · c'e' nel file ma qui e' chiusa   -> per Alnus e' ancora da fare
  //   · qui e' viva ma nel file non c'e' -> per Alnus e' finita
  // Non si tocca niente: nessuno dei due sistemi ha ragione per definizione.
  // I BOX Senzani restano fuori (decisione Nico): la' la divergenza e'
  // strutturale — Alnus segue le 15-18 righe singole e le chiude quando sono
  // evase tutte, qui c'e' un kit solo — e sarebbe rumore fisso a ogni import.
  // ⚠ Le chiavi si prendono da TUTTE le righe OC lette, non dalle sole voci
  // importabili. Una riga scartata (codice articolo mancante) o fusa in un BOX
  // sta comunque nel file: se si guardassero solo le voci, la sua commessa
  // risulterebbe "sparita da Alnus" quando invece e' li'. Sono le righe
  // Senzani fuse — 177 — e quelle senza codice.
  const ordiniFile = new Set();
  voci.forEach(v => ordiniFile.add(v.numeroOrdine));
  const codiceDi  = o => (articoli.find(a => a.id === o.articolo_id) || {}).codice || '';
  const clienteDi = o => (aziende.find(a => a.id === o.cliente_id) || {}).nome || '';
  const descriviOp = o => ({
    numeroOrdine: o.numero_ordine, pos: o.pos, stato: o.stato, scadenza: o.scadenza,
    codice: codiceDi(o), cliente: clienteDi(o),
  });
  // Il riferimento di un kit, per riagganciarlo alle righe di Alnus.
  // ⚠ Il CODICE ARTICOLO batte la colonna `riferimento_cliente`: su
  // BOX_EL000515 la colonna dice `EL0000515`, uno zero di troppo, e presa da
  // sola avrebbe dichiarato finito un kit con 18 righe ancora aperte in
  // Alnus. Il codice lo genera l'import da quello stesso riferimento, la
  // colonna la scrive una persona.
  const rifDiCommessa = o => {
    const m = /^BOX_(.+)$/i.exec(String(codiceDi(o) || '').trim());
    return (m ? m[1] : String(o.riferimento_cliente || '')).trim().toUpperCase();
  };
  // ⚠ `completata` NON è una divergenza (27 ago, segnalato da Nico).
  // I due sistemi chiudono in momenti diversi: qui `completata` vuol dire
  // "la produzione ha finito", in Alnus l'ordine si chiude solo quando è
  // stato SPEDITO tutto. Quindi prodotta-ma-non-spedita è lo stato normale
  // di ogni commessa finita e in attesa di partire, e segnalarla riempiva
  // l'elenco di roba giusta: 14 righe su 18.
  // La divergenza vera è `spedita` qui e ancora aperta là: la merce è
  // partita e Alnus non lo sa.
  const chiuseNonBox = out.bloccate.filter(v => v.origine !== 'box');
  out.statiDiscordanti.chiuseQui = chiuseNonBox
    .filter(v => v.esistente.stato === 'spedita')
    .map(v => Object.assign(descriviOp(v.esistente), { origine: 'file' }));
  out.statiDiscordanti.prodotteNonSpedite = chiuseNonBox
    .filter(v => v.esistente.stato === 'completata')
    .map(v => Object.assign(descriviOp(v.esistente), { origine: 'file' }));
  // ⚠ Qui il verso e' l'OPPOSTO, e la regola di sopra non si puo' ricopiare
  // (28 ago, trovato da Nico su 2026/OC/00174/0030-0040). Sopra la riga C'E'
  // nel file, e `completata` va taciuta: Alnus aspetta la spedizione, noi
  // abbiamo finito di produrre, tutto normale. Qui la riga NON c'e', e per
  // Alnus assente vuol dire chiuso, cioe' SPEDITO. Una commessa `completata`
  // con zero spedizioni registrate dice quindi il contrario di Alnus, esatta-
  // mente come una `aperta`: la merce per loro e' partita, per noi no.
  // Solo `spedita` mette d'accordo i due archivi, ed e' l'unico stato che si
  // tace. Trattare `completata` come "chiusa" ne nascondeva 10.
  // Un KIT non si giudica dalla chiave ordine+posizione (28 ago, chiesto da
  // Nico: "con i box come si fa?"). Qui il kit e' UNA commessa, in Alnus sono
  // le 15-18 righe da cui e' stato fuso, e le posizioni non combaciano: i kit
  // piu' vecchi stanno in pos 0020, l'import ne crea a 0010. Confrontare le
  // posizioni li dichiarava sempre spariti, e per questo erano stati esclusi
  // in blocco — ma esclusi in blocco vuol dire non guardarli mai.
  // Il legame con Alnus pero' c'e' gia' nei dati, e la domanda giusta e'
  // un'altra: di quel riferimento e' rimasta qualche riga nel file? Nessuna
  // riga = per Alnus il kit e' finito. Sui dati del 28 ago: 11 kit ancora
  // aperti di la' (giusto tacerli), 3 spediti e d'accordo, 2 divergenze vere
  // che prima non si vedevano. Zero falsi allarmi.
  const kitFinitoPerAlnus = o => {
    const rif = rifDiCommessa(o);
    // Senza riferimento non c'e' legame da seguire: si torna alla regola
    // generale invece di tacere. Tacere per mancanza di dati e' il buco che
    // stavamo chiudendo, non la soluzione.
    if (!rif) return !chiaviViste.has(chiaveOp(o.numero_ordine, o.pos));
    return !rifSenzaniFile.has(rif);
  };
  out.statiDiscordanti.viveQui = operazioni
    .filter(o => {
      if (o.stato === 'spedita') return false;
      return importOrdiniCommessaBox(codiceDi(o), clienteDi(o))
        ? kitFinitoPerAlnus(o)
        : !chiaviViste.has(chiaveOp(o.numero_ordine, o.pos));
    })
    .map(o => Object.assign(descriviOp(o), {
      // Se l'ORDINE c'e' ancora nel file ma la riga no, non e' sparito
      // l'ordine: e' sparita quella posizione. Si legge diversamente.
      ordineNelFile: ordiniFile.has(o.numero_ordine),
      // I kit si dichiarano per quello che sono: chi legge deve sapere che
      // quella riga e' stata giudicata sul riferimento, non sulla posizione.
      kit: importOrdiniCommessaBox(codiceDi(o), clienteDi(o))
        ? (rifDiCommessa(o) || null) : undefined,
    }));
  const perOrdinePos = (a, b) => String(a.numeroOrdine).localeCompare(String(b.numeroOrdine))
    || Number(a.pos) - Number(b.pos);
  out.statiDiscordanti.chiuseQui.sort(perOrdinePos);
  out.statiDiscordanti.prodotteNonSpedite.sort(perOrdinePos);
  out.statiDiscordanti.viveQui.sort(perOrdinePos);

  // Prima le ANTICIPATE, e fra quelle la piu' vicina: e' l'ordine in cui
  // conviene guardarle, perche' e' l'ordine in cui fanno male.
  // Prima quelle che PESANO di piu, in valore assoluto: e l'ordine in cui
  // conviene guardarle, perche e l'ordine in cui costano.
  out.prezziDiscordanti.sort((a, b) => Math.abs(b.impatto) - Math.abs(a.impatto));
  // Qui comanda la PERCENTUALE, non gli euro: su una commessa nuova la
  // domanda e se il prezzo e sbagliato, e un errore di battitura si vede dal
  // salto percentuale, non dal valore della riga.
  out.prezziFuoriStorico.sort((a, b) =>
    Math.abs(b.scartoPerc || 0) - Math.abs(a.scartoPerc || 0)
    || Math.abs(b.impatto) - Math.abs(a.impatto));
  out.scadenzeDiscordanti.sort((a, b) =>
    (a.verso === 'anticipata' ? 0 : 1) - (b.verso === 'anticipata' ? 0 : 1)
    || String(a.file || '9999').localeCompare(String(b.file || '9999')));
  out.residuiDiscordanti.sort((a, b) =>
    String(a.numeroOrdine).localeCompare(String(b.numeroOrdine)) || Number(a.pos) - Number(b.pos));

  out.clientiRiconosciuti = Object.keys(riconosciuti).sort()
    .map(daFile => ({ daFile, inAnagrafica: riconosciuti[daFile] }));

  // Rinomine da applicare, con le due situazioni in cui NON si rinomina.
  // Un nome sbagliato e' peggio di un nome vecchio: nel dubbio non si tocca
  // e si dichiara perche'.
  const nomiEsistenti = {};
  aziende.forEach(a => { if (a.nome) (nomiEsistenti[a.nome] = nomiEsistenti[a.nome] || []).push(a.id); });
  Object.values(rinomine).forEach(r => {
    const scritture = Object.keys(r.a);
    if (scritture.length > 1) {
      // Lo stesso cliente scritto in due modi diversi DENTRO LO STESSO FILE:
      // non c'e' un nome giusto da scegliere, si lascia com'e'.
      out.rinomineImpossibili.push({ id: r.id, da: r.da, motivo:
        'nel file compare con ' + scritture.length + ' diciture diverse (' + scritture.join(', ') + ')' });
      return;
    }
    const nuovo = scritture[0];
    const occupanti = (nomiEsistenti[nuovo] || []).filter(id => id !== r.id);
    if (occupanti.length) {
      // Un'ALTRA scheda si chiama gia' cosi' (tipicamente un doppione non
      // ancora ripulito): rinominare creerebbe due schede con lo stesso nome.
      out.rinomineImpossibili.push({ id: r.id, da: r.da, a: nuovo, motivo:
        'esiste gia un\'altra scheda che si chiama "' + nuovo + '"' });
      return;
    }
    out.clientiDaRinominare.push({ id: r.id, da: r.da, a: nuovo });
  });
  out.clientiDaRinominare.sort((x, y) => x.da.localeCompare(y.da));
  out.articoliDaCreare = Object.keys(articoliNuovi).sort()
    .map(c => ({ codice: c, descrizione: articoliNuovi[c] }));
  return out;
}

// La POSIZIONE si scrive SEMPRE a 4 cifre con gli zeri davanti (`0010`, non
// `10`). Non e' estetica: fino al 25 ago il database aveva 191 commesse su
// 417 con la forma corta, perche' create prima che la convenzione esistesse
// o digitate a mano, e l'import ci ha sbattuto contro creando 51 doppioni.
// Il confronto adesso e' numerico e regge comunque, ma tenere UNA forma sola
// evita che la prossima cosa che confronta le pos come testo ricaschi li'.
// Quello che non e' un numero da 1 a 4 cifre si lascia com'e': non si
// indovina la forma di qualcosa che non si capisce.
function posNormalizzata(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  if (!s) return null;
  return /^\d{1,4}$/.test(s) ? s.padStart(4, '0') : s;
}

/* ═══════════════════════════════════════════════════════════════════
   DOVE STA UNA COMMESSA (27 ago 2026)

   Regola unica per Ordini cliente e Storico, così le due schede non
   possono contraddirsi. Prima non c'era, e il risultato era un buco:
   21 commesse — spedite, senza spedizioni registrate e senza addetti —
   non comparivano in NESSUNA scheda. Ordini cliente nascondeva le
   spedite, lo Storico elencava le SPEDIZIONI e il Gantt il LAVORO
   ASSEGNATO: nessuno dei tre insiemi le conteneva.

   Adesso: o sei in Ordini cliente, o sei nello Storico. Sempre.
     · non spedita                        -> Ordini cliente
     · spedita da meno di 30 giorni       -> Ordini cliente (chip SPEDITE)
     · spedita da più di 30              -> Storico
     · spedita ma senza data di spedizione -> Storico
   L'ultimo caso sono le 34 caricate il 19 mag 2026 col primo
   popolamento: già chiuse all'epoca, nessuna spedizione da registrare.
   Non avendo una data da cui contare il mese, la loro casa è lo Storico.
   ═══════════════════════════════════════════════════════════════════ */

// Quanto una commessa spedita resta ancora in Ordini cliente. Trenta giorni
// scelti con Nico: tiene sott'occhio quello che è appena partito senza
// allungare la lista di un terzo tutti i giorni.
const GIORNI_SPEDITE_IN_ORDINI = 30;

// L'ultima spedizione registrata di una commessa, o null se non ce n'è.
// `spedizioni` si passa esplicitamente: il domain non legge lo stato globale.
// SPEDIZIONE PREPARATA: la riga esiste, col DDT e il destinatario, ma la
// quantita' non c'e' ancora (8 set, chiesto da un collega di Nico: poter
// riportare il numero di DDT che Alnus ha gia' assegnato PRIMA che la merce
// parta). Non e' una spedizione: e' il foglio pronto.
//
// ⚠ Vale ZERO in ogni conto, e non per una guardia sparsa in giro: tutti i
// punti che sommano lo spedito fanno gia' `Number(s.quantita || 0)`, quindi
// `null` fa zero da solo. Questa funzione serve a DIRLO — chi legge il
// codice deve poter capire che quelle righe esistono — e a filtrarle dove
// il conto non e' una somma ma una data.
function spedizionePreparata(s) {
  return !!s && (s.quantita === null || s.quantita === undefined || Number(s.quantita) === 0);
}

function ultimaSpedizione(opId, spedizioni) {
  let ultima = null;
  (spedizioni || []).forEach(s => {
    if (!s || s.operazione_id !== opId) return;
    // Una preparata non e' mai "l'ultima spedizione": non e' partito niente.
    // Senza questa riga una bozza con data futura terrebbe una commessa
    // spedita fuori dallo Storico finche' qualcuno non se ne accorgeva.
    if (spedizionePreparata(s)) return;
    const d = String(s.data || '').slice(0, 10);
    if (d && (!ultima || d > ultima)) ultima = d;
  });
  return ultima;
}

// true = la commessa appartiene allo Storico. false = a Ordini cliente.
// Non esiste un terzo posto, ed è tutto il punto.
function commessaInStorico(op, spedizioni, oggiIso) {
  if (!op || op.stato !== 'spedita') return false;
  const ultima = ultimaSpedizione(op.id, spedizioni);
  // Spedita senza sapere quando: nello Storico. Tenerla in Ordini cliente
  // vorrebbe dire tenercela per sempre, non avendo una data che scada.
  if (!ultima) return true;
  const oggi = oggiIso || new Date().toISOString().slice(0, 10);
  const limite = new Date(new Date(oggi + 'T00:00:00Z').getTime()
    - GIORNI_SPEDITE_IN_ORDINI * 86400000).toISOString().slice(0, 10);
  return ultima < limite;
}

// ── Descrizione del timbro all'avvio (6 ott, richiesta Cocco) ──────────
// Alcuni tipi di lavorazione ("Varie e modifiche") non dicono da soli cosa si
// e' fatto: chi li sceglie deve scriverlo PRIMA che il timbro parta. Quali sono
// lo dichiara l'anagrafica (`tipi_lavorazione.chiedi_descrizione`), non un nome
// scritto nel codice. Colonna assente = nessuno la chiede, come prima.
function tipoChiedeDescrizione(tipo) {
  return !!(tipo && tipo.chiedi_descrizione === true);
}
// La descrizione buona: spazi compattati. Vuota = non scritta.
function descrizioneTimbro(testo) {
  return String(testo || '').trim().replace(/\s+/g, ' ');
}

// ══ DDT IN USCITA DAGLI ORDINI (28 nov 2026) ══════════════════════════
// Nico: "devo trovare un modo che dal DDT, pesco dagli ordini le quantita'
// che spedisco e di conseguenza produce". Una bolla copre piu' commesse dello
// stesso cliente; prima si registrava commessa per commessa (BO 898: cinque
// volte lo stesso numero). Decisioni (domande del 28 nov):
//   * OC: si spediscono SOLO i pronti (prodotti − spediti). Oltre, la riga si
//     blocca: resta «prima la produzione».
//   * OD: tutto il residuo; i pezzi non ancora prodotti li produce la
//     spedizione stessa (lotto prima, come il riquadro Spedizione dal 27 nov).
//   * Tutto o niente: lo fa la funzione `ddt_uscita_da_ordini` a database.
// Queste sono le stesse regole viste dal browser, per proporre e avvisare
// prima di chiamarla: il database le ricontrolla da se'.
// ══ RIGA DI RIVENDITA (2 dic 2026) ══
// Nico: "se vendo un ACQ non servono tutte le schede come ciclo produttivo, lavorazione e
// consuntivo [...] inserisco l'articolo, metto il prezzo a cui lo rivendo e mi scala dalla
// disponibilita' quando emetto il DDT". Una riga d'ordine il cui articolo NON lo costruiamo
// (tipo ACQ, C/L o MAC in anagrafica) e' una riga di rivendita: niente produzione, niente
// lotto; si spedisce da quello che c'e' a magazzino. Il tipo viene dall'anagrafica
// `materiali` (`tipi`: Map CODICE MAIUSCOLO -> tipo, da `caricaTipiArticoli` in core/db.js).
// ⚠ La stessa regola sta nel database (`ddt_uscita_da_ordini`, `mov_carica_prodotto`).
const TIPI_NON_COSTRUITI = ['ACQ', 'C/L', 'MAC'];
function tipoNonCostruito(tipo) { return TIPI_NON_COSTRUITI.includes(String(tipo || '').trim().toUpperCase()); }
function eRigaRivendita(op, articoli, tipi) {
  if (!op || !op.articolo_id || !tipi || typeof tipi.get !== 'function') return false;
  const a = (articoli || []).find(x => x && x.id === op.articolo_id);
  return !!a && tipoNonCostruito(tipi.get(String(a.codice || '').trim().toUpperCase()));
}
function ordineDaSpedireOD(numeroOrdine) {
  return /\/OD\//i.test(String(numeroOrdine || ''));
}
// Le righe d'ordine del cliente che questo DDT puo' portare via.
// `prodottiDi(id)` e `speditiDi(id)` danno i pezzi della commessa.
// Una OC entra solo con dei pronti; un OD con del residuo.
// `disponibiliDi(op)` (facoltativo, 2 dic): per una riga di RIVENDITA ritorna i pezzi a
// magazzino (numero, o null se non si sa); per le altre righe `undefined`. Una rivendita
// non produce: i suoi pronti sono quelli a magazzino (null = li decide il database).
function righeOrdiniDaSpedire(operazioni, clienteId, prodottiDi, speditiDi, disponibiliDi) {
  if (!clienteId) return [];
  return (operazioni || [])
    .filter(o => o && o.cliente_id === clienteId && o.stato !== 'spedita')
    .map(o => {
      const ordinati = Number(o.quantita) || 0;
      const prodotti = Number(prodottiDi(o.id)) || 0;
      const spediti = Number(speditiDi(o.id)) || 0;
      const residuo = Math.max(0, ordinati - spediti);
      const od = ordineDaSpedireOD(o.numero_ordine);
      const disp = typeof disponibiliDi === 'function' ? disponibiliDi(o) : undefined;
      if (disp !== undefined) {
        const d = disp == null ? null : Math.max(0, Number(disp) || 0);
        const pr = d == null ? residuo : Math.min(residuo, d);
        return { op: o, od, rivendita: true, disponibili: d, ordinati, prodotti, spediti, residuo, pronti: pr, max: pr };
      }
      const pronti = Math.min(residuo, Math.max(0, prodotti - spediti));
      return { op: o, od, ordinati, prodotti, spediti, residuo, pronti, max: od ? residuo : pronti };
    })
    .filter(r => r.max > 0)
    .sort((a, b) => String(a.op.numero_ordine || '').localeCompare(String(b.op.numero_ordine || ''), 'it', { numeric: true })
      || String(a.op.pos || '').localeCompare(String(b.op.pos || ''), 'it', { numeric: true }));
}
// Il controllo di una riga: { pezzi, lotto, errore }. Vuoto = riga non usata
// (pezzi 0, nessun errore). `lotto` = pezzi che la spedizione produce (solo OD).
function controllaRigaDdtOrdine(riga, testo) {
  const s = String(testo == null ? '' : testo).trim();
  if (s === '') return { pezzi: 0, lotto: 0, errore: '' };
  const n = Number(s.replace(',', '.'));
  if (!Number.isInteger(n) || n <= 0) return { pezzi: 0, lotto: 0, errore: 'pezzi interi maggiori di zero' };
  if (n > riga.residuo) return { pezzi: n, lotto: 0, errore: 'da spedire ' + riga.residuo };
  if (riga.rivendita) return riga.disponibili != null && n > riga.disponibili
    ? { pezzi: n, lotto: 0, errore: 'a magazzino ' + riga.disponibili } : { pezzi: n, lotto: 0, errore: '' };
  if (!riga.od && n > riga.pronti) return { pezzi: n, lotto: 0, errore: 'pronti ' + riga.pronti + ': prima la produzione' };
  return { pezzi: n, lotto: riga.od ? Math.max(0, n - riga.pronti) : 0, errore: '' };
}
// NOTE DELLA RIGA (28 nov nate come «matricole», 29 nov rese GENERICHE, Nico: "invece del
// campo + matricole, si può lasciare un nome comune per tutti i clienti tipo note?").
// Testo libero sotto la riga del DDT, per tutti i clienti: per JMA la colonna di matricole
// incollata da Excel, per altri una scritta qualunque. Si tiene COM'E' SCRITTO, riga per
// riga: si tolgono solo gli spazi in fondo e le righe vuote. Niente divisione su virgole,
// niente doppioni tolti, niente conto contro i pezzi (erano regole da matricole).
// Si salva in `spedizioni.matricole` (text[], il nome della colonna e' rimasto quello).
function righeNotaDaTesto(testo) {
  return String(testo == null ? '' : testo).split(/\r?\n|\r/).map(x => x.replace(/\s+$/, '')).filter(x => x.trim() !== '');
}
// Molte righe corte (matricole, codici) stanno meglio in colonne; un testo normale no.
function notaInColonne(righe) {
  return Array.isArray(righe) && righe.length >= 4 && righe.every(r => String(r).trim().length <= 16);
}
