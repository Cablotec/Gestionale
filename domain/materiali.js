// ═══════════════════════════════════════════════════════════════════
// MOTORE MATERIALI — esplosione della distinta e ripartizione della
// giacenza. PURO: niente DOM, niente Supabase, niente `state`.
//
// ⚠ NON e ancora agganciato ai gusci HTML: lo usa solo
// `strumenti/prova-fabbisogno.js`. Si aggiunge lo <script> quando una
// scheda comincera a usarlo davvero — prima si verificano i numeri.
//
// Le tre funzioni rispondono a tre domande diverse, e vanno tenute
// distinte perche sbagliano in modi diversi:
//   esplodiDistinta   -> di questo articolo, quali materiali servono?
//   fabbisognoPerCodice -> di questo materiale, CHI ne vuole e quanto?
//   ripartisciGiacenza  -> a chi tocca quello che c e?
//
// ⚠ `fabbisognoPerCodice` (dalla DISTINTA di oggi) NON la chiama piu' nessuno
// dal 15 set: la usava solo la vista "fabbisogno calcolato", tolta perche' non
// la usava nessuno. Quella VIVA e' `fabbisognoDaListe`, che parte dalle liste
// congelate delle commesse. Le due rispondono alla stessa domanda su due basi
// diverse, e il giorno che tornassero a convivere vanno guardate insieme:
// contare sulla distinta di oggi mentre la commessa mostra le quantita'
// congelate ieri fa dire due cose diverse alle due schermate.
// ═══════════════════════════════════════════════════════════════════

// Profondita massima dell esplosione. Sul file del 2 set il piu profondo
// arriva a 3 livelli e i cicli sono zero, ma la guardia resta: una distinta
// modificata domani puo chiudersi ad anello, e senza guardia il calcolo non
// darebbe un numero sbagliato — girerebbe per sempre.
const DISTINTA_PROFONDITA_MAX = 20;

// ── SEGNAPOSTO: righe di distinta che non sono materiali ───────────
// `COMP GENERICO` compare in 3.409 distinte, `VARIE` in 404, nessuno dei due
// e mai un padre e tutti e due sono in `nr`: sono riempitivi che il
// progettista mette dove il dettaglio non serve, non pezzi da comprare.
// Sommarli produceva il primo posto della classifica dei fabbisogni con un
// numero che non vuole dire niente (27.577 di "COMP GENERICO" contro i 21
// che ne dichiara Alnus).
// ⚠ Si escludono QUI, al calcolo, e non all'import: a database le righe
// restano come stanno nel file. Un dato non si cancella perche non lo si sa
// usare — si cancella la pretesa di usarlo.
// Aggiungerne uno: basta scriverlo in questa lista.
const MATERIALI_SEGNAPOSTO = ['COMP GENERICO', 'VARIE'];
const _segnaposto = new Set(MATERIALI_SEGNAPOSTO.map(c => c.toUpperCase()));
function eSegnaposto(codice) {
  return _segnaposto.has(String(codice == null ? '' : codice).trim().toUpperCase());
}

// I codici che finiscono in `_K` / `_KF` sono LAVORAZIONI, non pezzi da
// magazzino: `30 010 0510_K` e "Lavorazione Botturi", il promemoria che quella
// lavorazione va ordinata a un terzista (detto da Nico, 2 set). Non hanno
// sottodistinta e non devono averla — nell'esplosione sono foglie.
// Vanno mostrate a parte: mescolarle ai materiali fa cercare in magazzino una
// cosa che si ordina, e il gesto per rimediare e completamente diverso.
function eLavorazione(codice) {
  return /_K[A-Z]?$/i.test(String(codice == null ? '' : codice).trim());
}

// ⚠⚠⚠ IL TIPO DI UN CODICE STA SOLO NELLA SCHEDA (16 dic, Nico: "devono puntare
// tutti li'"). ACQ / C/L / MAC / PRD si leggono dall'anagrafica (`articoli.tipo_parte`),
// MAI dalla riga di una distinta o di una lista: il CEMBRE 84715CEMB00000034002, MAC
// in anagrafica, nella lista dell'OP 2026/OP/02624 aveva il tipo vuoto e risultava
// «mancano 7». Due posti che dicono il tipo finiscono per dirne due diversi.
// L'app passa la tabella con `impostaTipiScheda` appena letta l'anagrafica; finche'
// non l'ha passata (prove in node, pagina appena aperta) vale ancora il tipo della riga.
// Ogni regola che chiede «e' MAC? e' C/L?» su una riga passa da `tipoMateriale(r)`.
let _tipiScheda = null;
function impostaTipiScheda(mappa) {
  if (!mappa) { _tipiScheda = null; return; }
  const m = new Map();
  mappa.forEach((t, c) => { if (t) m.set(String(c).trim().toUpperCase(), String(t).trim().toUpperCase()); });
  _tipiScheda = m;
}
function tipoMateriale(r) {
  const cod = typeof r === 'string' ? r : (r && r.codice);
  if (_tipiScheda) return _tipiScheda.get(String(cod == null ? '' : cod).trim().toUpperCase()) || '';
  return String((r && typeof r === 'object' && r.tipo) || '').trim().toUpperCase();
}

// Esplode `codice` per `qta` pezzi, scendendo tutta la distinta.
// `figliDi`: Map codice -> [{ figlio, qta }].
// Ritorna { materiali: Map codice->qta, cicli: Set, tagliati: n }.
//
// ⚠ Le FOGLIE sono il risultato: un codice senza figli e un materiale vero
// da comprare o prelevare. E quello che rende corretto trattare i codici di
// LAVORAZIONE (`_K`, `_KF`: "va ordinata a Botturi") come foglie invece che
// come distinte mancanti — non hanno figli perche non devono averne.
function esplodiDistinta(codice, qta, figliDi, acc) {
  const out = acc || { materiali: new Map(), segnaposto: new Map(), consumo: new Map(),
    origini: new Map(), tipi: new Map(), cicli: new Set(), tagliati: 0 };
  if (!out.consumo) out.consumo = new Map();   // `acc` costruito da chi chiamava prima
  if (!out.origini) out.origini = new Map();
  if (!out.tipi) out.tipi = new Map();
  const radice = codice;
  scendi(codice, Number(qta) || 0, new Set(), 0, null, null);
  return out;

  // DA DOVE VIENE questo materiale: il sottoassieme che lo contiene (7 set,
  // chiesto da Nico dopo essersi trovato in commessa un codice che nella
  // distinta non c'era). Nella distinta si vede UN livello; nella lista
  // della commessa ci sono le foglie, e fra le due cose mancava il filo.
  //
  // ⚠ Un INSIEME, non un nome solo: lo stesso codice puo' stare sotto due
  // sottoassiemi diversi, ed e' legittimo. Dirne uno solo sarebbe mandare
  // a cercarlo nel posto sbagliato meta' delle volte.
  // Chi sta gia' nella distinta di primo livello non ha origine da
  // dichiarare: e' li' dove lo si e' scritto.
  function daPadre(cod, padre) {
    if (!padre || padre === radice) return;
    if (!out.origini.has(cod)) out.origini.set(cod, new Set());
    out.origini.get(cod).add(padre);
  }

  function scendi(cod, q, inCammino, prof, tipo, padre) {
    if (!cod || !(q > 0)) return;
    if (prof > DISTINTA_PROFONDITA_MAX) { out.tagliati++; return; }
    // CONSUMO (MAC): si ferma qui come il segnaposto e per la stessa
    // ragione — non e' una domanda da girare al magazzino. Si conta a
    // parte, cosi' non sparisce in silenzio e la commessa se lo ritrova.
    // Non si scende nemmeno: la minuteria non ha sottodistinta, e se un
    // domani l'avesse resterebbe comunque minuteria.
    // Il tipo della foglia dalla SCHEDA del codice (16 dic), non dall'arco.
    tipo = tipoMateriale({ codice: cod, tipo }) || null;
    if (tipo === 'MAC') { daPadre(cod, padre); out.consumo.set(cod, (out.consumo.get(cod) || 0) + q); return; }
    const figli = figliDi.get(cod);
    if (!figli || !figli.length) {
      // ⚠⚠ LA RADICE NON E MAI UN MATERIALE (17 set). Qui sotto una foglia e
      // un pezzo da prelevare, ma la radice e il prodotto che FACCIAMO:
      // senza questa riga un prodotto senza figli finisce nella sua stessa
      // lista, e la commessa dice "prelevare 2 pz di se stesso".
      // ⚠ Non e un caso di scuola, e successo: commessa 2026/OC/00407, l unico
      // dei 363 articoli con la distinta dichiarata VUOTA. Ed e proprio la
      // dichiarazione a innescarlo — `[]` vince su Alnus (deciso il 4 set),
      // quindi il prodotto ENTRA nell albero, con zero figli, e di qui esce
      // come foglia. Un `null` invece nell albero non entra affatto.
      // ⚠ La guardia dei chiamanti chiedeva la cosa sbagliata: `figliDi.has()`
      // e "e dichiarato?", e `[]` E dichiarato. Passava.
      // La stessa regola stava gia scritta in `fabbisognoPerCodice`, trovata
      // il 7 set su 65 codici di 807, tutti prodotti finiti. Scriverla due
      // volte in due modi e il motivo per cui la seconda si e dimenticata:
      // adesso sta QUI, dove l esplosione la puo garantire a tutti.
      if (cod === radice) return;
      // Il segnaposto si ferma qui: non e un materiale, non diventa
      // fabbisogno. Si conta a parte, cosi non sparisce in silenzio.
      if (eSegnaposto(cod)) { daPadre(cod, padre); out.segnaposto.set(cod, (out.segnaposto.get(cod) || 0) + q); return; }
      daPadre(cod, padre);
      out.materiali.set(cod, (out.materiali.get(cod) || 0) + q);
      // IL TIPO DELLA FOGLIA (13 ott): C/L o ACQ, come lo dice l'arco che la
      // porta qui. Serviva per sapere quali codici manda il cliente — la
      // commessa con "Materiali da DDT" li conta dai DDT e non da Alnus.
      // Un INSIEME come le origini: lo stesso codice sotto due archi con due
      // tipi diversi e' un'incoerenza della distinta, e chi la legge deve
      // poterla vedere invece di trovarsi deciso uno dei due a caso.
      if (tipo) {
        if (!out.tipi.has(cod)) out.tipi.set(cod, new Set());
        out.tipi.get(cod).add(String(tipo).trim().toUpperCase());
      }
      return;
    }
    // Il ciclo si riconosce sul CAMMINO, non sui codici gia visti in
    // assoluto: lo stesso sottoassieme puo comparire sotto due padri
    // diversi senza che sia un anello — e succede, e legittimo.
    if (inCammino.has(cod)) { out.cicli.add(cod); return; }
    inCammino.add(cod);
    figli.forEach(f => scendi(f.figlio, q * (Number(f.qta) || 0), inCammino, prof + 1, f.tipo, cod));
    inCammino.delete(cod);
  }
}

// Ribalta la domanda: per ogni materiale, l elenco di CHI lo vuole.
// `commesse`: [{ id, numero_op, codiceArticolo, quantita, scadenza, ... }].
// Ritorna Map codice -> [{ commessa, qta }], ogni elenco ordinato per
// priorita' dell'ordine e poi scadenza (vedi ordineDiServizio).
//
// ⚠ E QUI sta la differenza con Alnus. La sua estrazione attribuisce un
// mancante a UNA commessa sola — quella del "prossimo impegno" — e le altre
// che vogliono lo stesso codice risultano pulite. Qui il codice sa di tutte,
// perche la domanda si costruisce dalle commesse e non dal magazzino.
function fabbisognoPerCodice(commesse, figliDi) {
  const perCodice = new Map();
  (commesse || []).forEach(c => {
    if (!c || !c.codiceArticolo) return;
    // ⚠ UN PRODOTTO SENZA DISTINTA NON E UN MATERIALE. Nell esplosione una
    // foglia e un pezzo da comprare, ma la RADICE e il prodotto: senza
    // questa guardia un articolo di cui non si conosce la distinta finiva
    // nella lista dei fabbisogni come se fosse un componente da ordinare —
    // 65 codici su 807, tutti prodotti finiti. Chiedersi cosa manca per
    // costruirlo e rispondere "lui stesso" e peggio di non rispondere.
    const suoiFigli = figliDi.get(c.codiceArticolo);
    if (!suoiFigli || !suoiFigli.length) return;
    const e = esplodiDistinta(c.codiceArticolo, c.quantita, figliDi);
    e.materiali.forEach((q, cod) => {
      if (!perCodice.has(cod)) perCodice.set(cod, []);
      perCodice.get(cod).push({ commessa: c, qta: q });
    });
  });
  perCodice.forEach(righe => righe.sort((a, b) => ordineDiServizio(a.commessa, b.commessa)));
  return perCodice;
}

// ⚠⚠ LA GIACENZA NON E TUTTA NOSTRA DA DISTRIBUIRE (2 set, chiesto da Nico:
// *"stai tenendo conto anche degli impegni giusto?"*).
// Alnus dichiara per ogni codice un `impegno`: quanto ne e gia promesso a
// qualcuno. Noi la domanda ce la calcoliamo dalle commesse VIVE NEL
// GESTIONALE. Se il suo impegno e piu grande della nostra domanda, la
// differenza e domanda che NON VEDIAMO — commesse chiuse qui e aperte la,
// ordini che non passano da noi, scorte gia promesse — e quella parte di
// magazzino e gia parlata.
// Distribuirla lo stesso vorrebbe dire dire a una commessa che e coperta
// mentre il pezzo e destinato a un altro: l'errore piu caro di tutti, perche
// si scopre in linea.
// Quando invece la nostra domanda e >= al suo impegno, non c'e niente di
// nascosto e la giacenza e tutta disponibile.
function disponibilePerNoi(giacenza, impegnoAlnus, nostraDomanda) {
  const g = Number(giacenza) || 0;
  const imp = Number(impegnoAlnus) || 0;
  const nostra = Number(nostraDomanda) || 0;
  const riservato = Math.max(0, imp - nostra);
  return { disponibile: Math.max(0, g - riservato), riservato };
}

// QUANTO MANCA DI UN CODICE, contando ANCHE la domanda che Alnus non vede
// (30 ott, Nico su `05 095 0155`: *"mi dice mancante 100, ma il totale da
// ordinare e' 300"*). Alnus impegna solo gli ordini di produzione gia'
// LANCIATI: 00433/0020 (OP 02074) 100 pz si', 00492/0060 (ancora senza OP)
// 200 pz no. Il suo "da ordinare" diceva 100, le nostre liste 300.
// E' il rovescio di `disponibilePerNoi`: li' la domanda che NOI non vediamo
// (impegno > nostra) si toglie dalla giacenza; qui quella che non vede
// ALNUS (nostra > impegno) si aggiunge al suo mancante.
//   mancaAlnus = quello che Alnus dice di comprare (gia' al netto di
//                giacenza e ordinato contro il SUO impegno), 0 se coperto
//   extra      = nostra − impegno, la domanda in piu' che vediamo solo noi
//   libero     = quanta giacenza avanza oltre l'impegno, che l'extra puo'
//                ancora prendere. Se Alnus gia' dice che manca, non avanza
//                niente. ⚠ L'ordinato in arrivo oltre l'impegno non si sa
//                (l'estrazione non lo dice): si conta solo la giacenza, cioe'
//                si sbaglia verso il "manca", che e' il verso che si vede.
// Ritorna { manca, mancaAlnus, extra }: chi disegna dice anche da dove viene.
function mancaSuDomanda(mancaAlnus, giacenza, impegno, nostraDomanda) {
  const base = +Math.max(0, Number(mancaAlnus) || 0).toFixed(4);
  const g = Number(giacenza) || 0, i = Number(impegno) || 0;
  const extra = Math.max(0, (Number(nostraDomanda) || 0) - i);
  const libero = base > 0 ? 0 : Math.max(0, g - i);
  return { manca: +(base + Math.max(0, extra - libero)).toFixed(4), mancaAlnus: base, extra: +extra.toFixed(4) };
}

// ⚠⚠ IL CONTO SI FA DALLE LISTE CONGELATE, NON DALLA DISTINTA (3 set).
// Da quando ogni commessa porta la sua `materiali`, la domanda di ogni codice
// si ricostruisce SENZA scaricare niente: e tutta in memoria. Vuol dire che
// il triangolino in Ordini cliente puo essere calcolato riga per riga mentre
// si disegna la tabella, invece di arrivare dopo.
// E soprattutto: la stessa lista che si vede nella commessa e quella su cui
// si conta. Contare sulla distinta di OGGI mentre la commessa mostra le
// quantita congelate ieri farebbe dire due cose diverse alle due schermate.
// `commesse`: [{ ..., materiali:[{codice, qta}] }].
function fabbisognoDaListe(commesse) {
  const perCodice = new Map();
  (commesse || []).forEach(c => {
    if (!c || !Array.isArray(c.materiali)) return;
    c.materiali.forEach(m => {
      const cod = String((m && m.codice) || '').trim();
      const q = Number(m && m.qta) || 0;
      // ⚠ QUI il segnaposto si toglie, ed e l unico posto dove si toglie.
      // Dal 4 set resta nella lista della commessa — chi lavora lo vede —
      // ma non deve entrare nella domanda: `COMP GENERICO` compare in 3.409
      // distinte e sommandolo diventava il primo fabbisogno dell azienda con
      // 27.577 pezzi, contro i 21 che ne dichiarava Alnus.
      if (!cod || !(q > 0) || eSegnaposto(cod)) return;
      // Il CONSUMO esce QUI, accanto al segnaposto e per la stessa ragione:
      // resta nella lista della commessa perche' chi lavora lo vede, ma la
      // minuteria non e' una domanda da girare al magazzino (7 set).
      if (tipoMateriale(m) === 'MAC') return;
      if (!perCodice.has(cod)) perCodice.set(cod, []);
      perCodice.get(cod).push({ commessa: c, qta: q });
    });
  });
  perCodice.forEach(righe => righe.sort((a, b) => ordineDiServizio(a.commessa, b.commessa)));
  return perCodice;
}

// IN CHE ORDINE si serve la giacenza (2 ott, Nico): prima la PRIORITA'
// dell'ordine (1 = per primo, 999 = default, la scrive l'ufficio in Ordini
// cliente perche' i clienti spostano date e urgenze), poi la scadenza.
// Prima era la sola scadenza: con tutti a 999 il risultato e' identico.
// Un ordine senza il campo (colonna non ancora a database) vale 999.
const PRIORITA_ORDINE_DEFAULT = 999;
function prioritaOrdine(c) {
  const p = c && c.priorita_ordine;
  return (p === null || p === undefined || p === '' || !Number.isFinite(Number(p)))
    ? PRIORITA_ORDINE_DEFAULT : Number(p);
}
function ordineDiServizio(a, b) {
  const d = prioritaOrdine(a) - prioritaOrdine(b);
  if (d) return d;
  const senzaData = '9999-12-31';
  return String((a && a.scadenza) || senzaData).localeCompare(String((b && b.scadenza) || senzaData));
}

// Cosa manca a UNA commessa, con la giacenza gia ripartita fra tutte quelle
// che vogliono lo stesso codice. Sincrona: legge solo cio che sta in memoria.
// `mancantiPerCodice`: mappa codice -> riga del fabbisogno Alnus (giacenza,
// impegno). Un codice che li NON c e non manca: vuol dire che non e sotto
// scorta, cioe che ce n e abbastanza.
// Ritorna Map codice -> { serve, coperto, manca, segnalato, giacenza, riservato }.
function materialiCommessa(op, commesse, mancantiPerCodice) {
  const out = new Map();
  if (!op || !Array.isArray(op.materiali)) return out;
  const perCodice = fabbisognoDaListe(commesse);
  perCodice.forEach((righe, cod) => {
    const mie = righe.filter(r => r.commessa.id === op.id);
    if (!mie.length) return;
    const serve = mie.reduce((a, r) => a + r.qta, 0);
    const m = mancantiPerCodice ? mancantiPerCodice[cod] : null;
    if (!m) { out.set(cod, { serve, coperto: serve, manca: 0, segnalato: false, riservato: 0 }); return; }
    const nostra = righe.reduce((a, r) => a + r.qta, 0);
    const g = Number(m.giacenza) || 0;
    const { disponibile, riservato } = disponibilePerNoi(g, m.impegno, nostra);
    const { esito } = ripartisciGiacenza(righe, disponibile);
    const mia = esito.find(e => e.commessa.id === op.id);
    if (!mia) return;
    // La parte riservata che la giacenza non basta a coprire si prende per
    // prima anche la merce in arrivo: e' domanda di altri, arrivata prima.
    const arrivi = ripartisciOrdinato(esito, m.consegne, Math.max(0, riservato - g));
    const a = arrivi.get(op.id) || { ordinato: 0, arrivo: null };
    out.set(cod, { serve: mia.qta, coperto: mia.coperto, manca: mia.scoperto,
      segnalato: true, giacenza: g, riservato, ordinato: a.ordinato, arrivo: a.arrivo });
  });
  return out;
}

// LA MERCE GIA' ORDINATA SI RIPARTISCE COME LA GIACENZA (2 nov, Nico su
// `30 010 0615_K` in 00385/0050: *"perche' mi dice da ordinare al terzista?
// li ho gia' ordinati"*). La parola si decideva sul CODICE: Alnus diceva
// "300 da ordinare" e ogni commessa a cui ne mancava anche uno diventava
// "da ordinare" — ma i 35 che mancavano alla 00385 erano proprio i 35
// dell'OF655, e i 300 servivano alle due 00492 che scadono dopo.
// Stessa regola della giacenza (`ordineDiServizio`, chi viene prima serve
// prima), consegne in ordine di data: ogni commessa sa quanto del suo
// mancante e' gia' ordinato e con QUALE consegna arriva l'ultimo pezzo.
// `esito`: da `ripartisciGiacenza`. `consegne`: [{ qta, data, ordine, fornitore }].
// `primaAltri`: quanto delle consegne spetta a domanda che non vediamo.
// Ritorna Map id commessa -> { ordinato, arrivo }.
function ripartisciOrdinato(esito, consegne, primaAltri) {
  const coda = (Array.isArray(consegne) ? consegne : [])
    .filter(x => x && Number(x.qta) > 0)
    .slice().sort((a, b) => String(a.data || '9999-12-31').localeCompare(String(b.data || '9999-12-31')))
    .map(x => ({ resta: Number(x.qta), c: x }));
  let salta = Number(primaAltri) || 0;
  const prendi = (vuole) => {
    let preso = 0, ultima = null;
    for (const x of coda) {
      if (preso >= vuole) break;
      const q = Math.min(x.resta, vuole - preso);
      if (q <= 0) continue;
      x.resta -= q; preso += q; ultima = x.c;
    }
    return { preso: +preso.toFixed(4), ultima };
  };
  if (salta > 0) prendi(salta);
  const out = new Map();
  (esito || []).forEach(e => {
    if (!(e.scoperto > 0)) return;
    const { preso, ultima } = prendi(e.scoperto);
    if (e.commessa && e.commessa.id != null) out.set(e.commessa.id, { ordinato: preso,
      arrivo: ultima ? { data: ultima.data || null, ordine: ultima.ordine || null,
        fornitore: ultima.fornitore || null } : null });
  });
  return out;
}

// ── MATERIALI DA DDT (13 ott 2026, pilota Enviro) ─────────────────────
// Una commessa con `materiali_da_ddt` conta i suoi codici C/L dai CARICHI
// registrati in `movimenti_magazzino` (letti dai DDT), non dalla giacenza di
// Alnus. Primo pezzo del magazzino proprio, che un giorno sostituira' Alnus.
//
// ⚠ Solo C/L: e' quello che manda il cliente e che arriva coi suoi DDT. ACQ
// (lo compriamo noi) resta su Alnus finche' anche gli acquisti non passano
// di qui; MAC resta consumo.
// ⚠ Quello che e' arrivato si ripartisce fra TUTTE le commesse col flag che
// vogliono quel codice, con la stessa regola della giacenza Alnus
// (`ordineDiServizio`): due ordini Enviro aperti non devono contare due
// volte lo stesso DDT.
// SCARICHI (14 ott): un lotto di produzione scrive da solo, via trigger, lo
// scarico dei C/L (`strumenti/migrazione-scarichi-produzione.sql`). Qui non
// c'e' niente da fare di diverso: "arrivato" e' la SOMMA di tutti i
// movimenti del codice (carichi − scarichi ± rettifiche), cioe' quello che
// c'e' ancora sullo scaffale, e la commessa chiede solo il suo residuo
// (`commessaSuResiduo`, stesso lotto). I due conti si muovono insieme.
//
// `movimenti`: [{ codice, qta, documento_numero, documento_data, tipo }].
// Ritorna Map codice -> { serve, arrivato, manca, documenti:[{numero,data}] }
// per i soli codici C/L di `op`.
function eCL(r) { return tipoMateriale(r) === 'C/L'; }

// ── FASI ESTERNE DEL PRODOTTO (5 nov 2026) ───────────────────────────
// Quello che di un prodotto va a un terzista, per FORNITORE, con la SUA
// quantita' per pezzo: di 100 di un codice, 30 possono andare fuori e 70
// restare in casa (Nico). Per questo non e' un segno sulla riga di distinta
// ma una sezione a parte della scheda prodotto:
//   articoli.fasi_esterne = [{ fornitore: <azienda_id>, righe: [{ codice, qta }] }]
// `qta` e' PER PEZZO, come in distinta. La distinta resta quella che e'.
// La lavorazione che fa il terzista non c'e': conta a chi va (Nico, 5 nov).
//
// Ritorna Map codice -> Map fornitore -> qta per pezzo (righe vuote o a zero
// scartate, lo stesso codice due volte per lo stesso fornitore si somma).
function quoteFasiEsterne(fasiEsterne) {
  const out = new Map();
  (Array.isArray(fasiEsterne) ? fasiEsterne : []).forEach(f => {
    if (!f || !f.fornitore) return;
    (Array.isArray(f.righe) ? f.righe : []).forEach(r => {
      const cod = String((r && r.codice) || '').trim();
      const q = Number(r && r.qta);
      if (!cod || !(q > 0)) return;
      if (!out.has(cod)) out.set(cod, new Map());
      const m = out.get(cod);
      m.set(f.fornitore, +((m.get(f.fornitore) || 0) + q).toFixed(6));
    });
  });
  return out;
}

// Per la sezione: di ogni codice mandato fuori, quanto ne chiede la distinta
// per pezzo, quanto va fuori in tutto (tutti i terzisti), quanto resta in casa.
// `perPezzo`: Map codice -> qta della distinta ESPLOSA per 1 pezzo.
// Ritorna Map codice -> { distinta, fuori, inCasa, eccede, sconosciuto }.
//   eccede      = va fuori piu' di quanto la distinta ne chiede
//   sconosciuto = il codice non e' (piu') nella distinta
function ripartoFasiEsterne(perPezzo, fasiEsterne) {
  const out = new Map();
  quoteFasiEsterne(fasiEsterne).forEach((perFor, cod) => {
    const fuori = +[...perFor.values()].reduce((a, q) => a + q, 0).toFixed(6);
    const dist = perPezzo && perPezzo.has(cod) ? Number(perPezzo.get(cod)) || 0 : 0;
    out.set(cod, { distinta: dist, fuori, inCasa: +Math.max(0, dist - fuori).toFixed(6),
      eccede: fuori > dist + 1e-9, sconosciuto: !(perPezzo && perPezzo.has(cod)) });
  });
  return out;
}

// RIGENERARE SENZA PERDERE LE SCELTE DELLA COMMESSA (18 nov, Nico: "tutto
// questo rimane legato all'ordine?"). La lista rigenerata porta le quote per
// terzista della SCHEDA PRODOTTO; la commessa puo' aver cambiato terzista
// («⇄ Cambia») o tolto una fase («✕ Togli fase»). Si tengono quantita' e
// codici del prodotto, e i TERZISTI della commessa:
//   - terzista del prodotto che e' sulla commessa  -> resta
//   - terzista del prodotto che NON c'e' piu'       -> la sua quota va a chi
//     lo ha sostituito (sulla vecchia lista lo stesso codice era di un
//     terzista della commessa che il prodotto non nomina), altrimenti
//     resta in casa (fase tolta)
// Il sostituto si cerca prima sulla riga dello stesso codice, poi fra quelli
// visti sulle altre righe (un codice nuovo del prodotto segue lo scambio).
// `nuove`: righe da generaMaterialiCommessa (fasi_esterne: { id: qta_pz } o null).
// `vecchie`: la lista attuale della commessa. `fornitori`: id sulla commessa.
// Ritorna le righe nuove con `fasi_esterne` riscritto (null se vuoto).
function terzistiDellaCommessa(nuove, vecchie, fornitori) {
  const sulla = new Set(fornitori || []);
  const vecchiaDi = new Map();
  (vecchie || []).forEach(r => { if (r && r.codice != null) vecchiaDi.set(String(r.codice), r); });
  const feDi = (r) => (r && r.fasi_esterne && typeof r.fasi_esterne === 'object') ? r.fasi_esterne : {};
  // Sostituti dalla riga dello stesso codice: chi sulla vecchia c'era e il prodotto non nomina.
  const sostitutoRiga = (prodFe, vecFe) => Object.keys(vecFe)
    .filter(id => sulla.has(id) && !(id in prodFe) && Number(vecFe[id]) > 0)[0] || null;
  const sostGlobale = new Map();
  (nuove || []).forEach(r => {
    const prodFe = feDi(r);
    const vec = vecchiaDi.get(String(r && r.codice));
    if (!vec) return;
    const s = sostitutoRiga(prodFe, feDi(vec));
    if (!s) return;
    Object.keys(prodFe).forEach(t => { if (!sulla.has(t) && !sostGlobale.has(t)) sostGlobale.set(t, s); });
  });
  return (nuove || []).map(r => {
    const prodFe = feDi(r);
    if (!Object.keys(prodFe).length) return r;
    const vec = vecchiaDi.get(String(r.codice));
    const sRiga = vec ? sostitutoRiga(prodFe, feDi(vec)) : null;
    const out = {};
    Object.entries(prodFe).forEach(([t, q]) => {
      const dove = sulla.has(t) ? t : (sRiga || sostGlobale.get(t) || null);
      if (!dove || !(Number(q) > 0)) return;
      out[dove] = +((Number(out[dove]) || 0) + Number(q)).toFixed(6);
    });
    return Object.assign({}, r, { fasi_esterne: Object.keys(out).length ? out : null });
  });
}

// RICHIESTA PER PIU' COMMESSE (Nico, 6 nov): una quantita' da preparare
// per un codice si divide fra le commesse con la regola di sempre
// (`ordineDiServizio`: priorita' dell'ordine, poi scadenza). Chi viene prima
// prende tutto quello che gli serve, poi il successivo.
// `voci`: [{ commessa, serve }]; `quanto`: il totale da dividere.
// Ritorna un array NELLO STESSO ORDINE di `voci` con la quota di ognuna.
// Se `quanto` supera la somma di quello che serve, l'avanzo va alla prima
// in ordine di servizio (si e' scelto di mandarne di piu': a qualcuno va).
function assegnaPerServizio(voci, quanto) {
  const lista = (Array.isArray(voci) ? voci : []).map((v, i) => ({ i, v }));
  const ord = lista.slice().sort((a, b) => ordineDiServizio(a.v.commessa, b.v.commessa) || a.i - b.i);
  const out = lista.map(() => 0);
  let resta = Math.max(0, Number(quanto) || 0);
  ord.forEach(({ i, v }) => {
    const q = Math.min(resta, Math.max(0, Number(v.serve) || 0));
    out[i] = +q.toFixed(4); resta = +(resta - q).toFixed(4);
  });
  if (resta > 0 && ord.length) out[ord[0].i] = +(out[ord[0].i] + resta).toFixed(4);
  return out;
}

// FUORI GIACENZA (5 nov): i movimenti dei materiali che il gestionale non
// conta (MAC, ACQ) partiti per un terzista. Restano registrati — si vede
// cosa e' partito — ma nessun conto li somma: un MAC mai caricato andrebbe
// in negativo e diventerebbe un codice "del gestionale" al posto di Alnus.
function inConto(movimenti) { return (movimenti || []).filter(m => m && !m.fuori_giacenza); }

// ── MATERIALE PRESSO I TERZISTI (5 nov 2026, pilota Enviro) ───────────
// Un invio a terzista e' un TRASFERIMENTO, non uno scarico: il materiale
// resta nostro e cambia solo posto. Due movimenti con lo stesso `invio_id`:
// −q in sede (`presso_id` null) e +q presso il terzista (`presso_id` = la
// sua azienda), tutti e due con la commessa per cui parte (`operazione_id`).
// Il totale di un codice non cambia, quindi i conti di giacenza restano
// quelli di prima; cambia solo DOVE sta. Al lotto il trigger scarica prima
// quello che sta dal terzista per quella commessa, poi la sede.
// ⚠ Un movimento senza `presso_id` (tutti quelli prima del 5 nov) e' in sede.
//
// Ritorna Map codice -> [{ operazione_id, presso_id, qta }] con qta > 0.
function pressoTerzisti(movimenti) {
  const acc = new Map();
  inConto(movimenti).forEach(m => {
    if (!m || !m.presso_id) return;
    const cod = String(m.codice || '').trim();
    if (!cod) return;
    const k = cod + '\u0001' + (m.operazione_id || '') + '\u0001' + m.presso_id;
    const x = acc.get(k) || { codice: cod, operazione_id: m.operazione_id || null,
      presso_id: m.presso_id, qta: 0 };
    x.qta += Number(m.qta) || 0;
    acc.set(k, x);
  });
  const out = new Map();
  acc.forEach(x => {
    const q = +x.qta.toFixed(4);
    if (q <= 0) return;
    if (!out.has(x.codice)) out.set(x.codice, []);
    out.get(x.codice).push({ operazione_id: x.operazione_id, presso_id: x.presso_id, qta: q });
  });
  return out;
}

// BLOCCO AL LOTTO (30 nov, Nico: "deve prendere solo dai materiali preparati e allocati
// per quell'ordine in WIP"; se manca, "Blocca il lotto"). Nato il 27 nov come avviso (il
// lotto allora prendeva il resto dalla SEDE, anche sotto zero); dal 30 nov il lotto scarica
// solo dai posti della commessa (reparto, terzisti) e `mov_scarica_lotto` rifiuta se non
// basta. Questa funzione dice PRIMA cosa manca: per ogni riga che il lotto scarica (non MAC,
// non lavorazione `_K`; `opz.scarica(riga)` restringe come la funzione del database),
// serve = qta_pz × pezzi, nei posti = quanto la commessa ha nei suoi posti
// (`pressoTerzisti`). Ritorna [{ codice, descrizione, serve, neiPosti, manca }]
// (`dallaSede` = `manca`, nome di prima).
function codiciFuoriRepartoAlLotto(materiali, pezzi, movimenti, operazioneId, opz) {
  const scarica = (opz && typeof opz.scarica === 'function') ? opz.scarica : null;
  const qtaOrdine = Number(opz && opz.quantita) || 0;
  const posti = new Map();
  pressoTerzisti(movimenti || []).forEach((voci, cod) => voci.forEach(v => {
    if (v.operazione_id !== operazioneId) return;
    const c = String(cod).trim().toUpperCase();
    posti.set(c, +((posti.get(c) || 0) + v.qta).toFixed(6));
  }));
  const per = new Map();
  (materiali || []).forEach(r => {
    if (!r || tipoMateriale(r) === 'MAC' || eLavorazione(r.codice)) return;
    if (scarica && !scarica(r)) return;
    const c = String(r.codice || '').trim().toUpperCase();
    if (!c) return;
    // Come il database: qta_pz, altrimenti qta / pezzi della commessa.
    const qpz = Number(r.qta_pz) || (qtaOrdine > 0 ? (Number(r.qta) || 0) / qtaOrdine : 0);
    const q = qpz * (Number(pezzi) || 0);
    if (!(q > 0)) return;
    const x = per.get(c) || { codice: String(r.codice).trim(), descrizione: r.descrizione || '', serve: 0 };
    x.serve = +(x.serve + q).toFixed(6);
    per.set(c, x);
  });
  const out = [];
  per.forEach((x, c) => {
    const nei = posti.get(c) || 0;
    if (x.serve - nei > 0.0005) {
      const manca = +(x.serve - Math.max(0, nei)).toFixed(6);
      out.push(Object.assign(x, { neiPosti: nei, manca, dallaSede: manca }));
    }
  });
  return out.sort((a, b) => a.codice.localeCompare(b.codice, 'it', { numeric: true }));
}

// Quanto di un codice e' sullo scaffale in SEDE: i movimenti senza `presso_id`.
// Ritorna Map codice -> qta (puo' essere negativa: un dato da guardare, non
// da nascondere).
function saldoInSede(movimenti) {
  const out = new Map();
  inConto(movimenti).forEach(m => {
    if (!m || m.presso_id) return;
    const cod = String(m.codice || '').trim();
    if (!cod) return;
    out.set(cod, +((out.get(cod) || 0) + (Number(m.qta) || 0)).toFixed(4));
  });
  return out;
}

function arriviDaDdt(op, commesse, movimenti) {
  const out = new Map();
  if (!op || !Array.isArray(op.materiali)) return out;
  // Quello che sta dal terzista e' gia' DI una commessa: non entra nella
  // ripartizione del magazzino unico, va a lei e basta. Senza, la commessa
  // che scade prima si prenderebbe sulla carta il materiale che un terzista
  // sta lavorando per un'altra.
  const presso = pressoTerzisti(movimenti);
  const entrato = new Map(), documenti = new Map();
  inConto(movimenti).forEach(m => {
    const cod = String((m && m.codice) || '').trim();
    if (!cod) return;
    entrato.set(cod, (entrato.get(cod) || 0) + (Number(m.qta) || 0));
    // Fra i "documenti" solo i CARICHI: gli scarichi di produzione e le loro
    // rettifiche (14 ott) muovono la giacenza ma non sono "arrivato con".
    // ⚠ `tipo` mancante = carico: le righe lette prima che il campo fosse
    // selezionato non devono sparire dall'elenco.
    if (m.documento_numero && (Number(m.qta) || 0) > 0 && (!m.tipo || m.tipo === 'carico')) {
      if (!documenti.has(cod)) documenti.set(cod, new Map());
      documenti.get(cod).set(m.documento_numero, m.documento_data || null);
    }
  });
  const conFlag = (commesse || []).filter(c => c && c.materiali_da_ddt && Array.isArray(c.materiali));
  if (!conFlag.some(c => c.id === op.id)) conFlag.push(op);
  op.materiali.filter(eCL).forEach(r => {
    const cod = String(r.codice || '').trim();
    if (!cod || out.has(cod)) return;
    const righe = conFlag
      .map(c => ({ commessa: c, qta: c.materiali.filter(x => eCL(x) && String(x.codice || '').trim() === cod)
        .reduce((a, x) => a + (Number(x.qta) || 0), 0) }))
      .filter(x => x.qta > 0)
      .sort((a, b) => ordineDiServizio(a.commessa, b.commessa));
    const pressoCod = presso.get(cod) || [];
    const riservato = (id) => pressoCod.filter(p => p.operazione_id === id)
      .reduce((a, p) => a + p.qta, 0);
    const fuori = pressoCod.reduce((a, p) => a + p.qta, 0);
    // Ognuna chiede alla sede solo quello che il suo terzista non ha gia'.
    const daSede = righe.map(x => {
      const ris = Math.min(x.qta, riservato(x.commessa.id));
      return { commessa: x.commessa, qta: +(x.qta - ris).toFixed(4), ris };
    });
    const { esito } = ripartisciGiacenza(daSede, (entrato.get(cod) || 0) - fuori);
    const i = esito.findIndex(e => e.commessa.id === op.id);
    if (i < 0) return;
    const mia = esito[i], ris = daSede[i].ris;
    out.set(cod, { serve: +(mia.qta + ris).toFixed(4), arrivato: +(mia.coperto + ris).toFixed(4),
      manca: mia.scoperto,
      presso: pressoCod.filter(p => p.operazione_id === op.id)
        .map(p => ({ presso_id: p.presso_id, qta: p.qta })),
      documenti: [...(documenti.get(cod) || new Map())]
        .map(([numero, data]) => ({ numero, data }))
        .sort((a, b) => String(a.data || '').localeCompare(String(b.data || ''))) });
  });
  return out;
}

// ── GIACENZE DEL GESTIONALE nella scheda Materiali (14 ott) ───────────
// Nico: "la vista giacenze integrata a materiali? non e' la stessa cosa in
// fondo?". Si': una scheda Giacenze a parte sarebbe stata un secondo posto
// dove lo stesso codice ha un'altra giacenza. Qui si costruiscono, per i
// codici che il gestionale conta da se', righe con LA STESSA FORMA di quelle
// dell'estrazione Alnus (`mancanti`), cosi' la lista, i filtri e le
// categorie (`mancanteCategoria`) le trattano senza un caso nuovo.
// Un codice e' "del gestionale" se ha movimenti o se e' un C/L di una
// commessa viva con "Materiali da DDT".
//   giacenza  = saldo dei movimenti (carichi − scarichi ± rettifiche)
//   impegno   = quanto ne chiedono le commesse col flag (gia' a residuo)
//   qta_da_ordinare = la differenza, se manca: per un C/L vuol dire
//     "attesa cliente" — e' il campo che `mancanteCategoria` guarda.
// `commesseConFlag`: commesse vive col flag, gia' passate da commessaSuResiduo.
// Ritorna [{ ...riga come `mancanti`, fonte:'gestionale', n_movimenti }].
function righeGiacenzaGestionale(movimenti, commesseConFlag) {
  const per = new Map();
  const prendi = (cod) => {
    if (!per.has(cod)) per.set(cod, { codice: cod, descrizione: null, um: null,
      giacenza: 0, impegno: 0, n_movimenti: 0, presso_terzisti: 0 });
    return per.get(cod);
  };
  inConto(movimenti).forEach(m => {
    const cod = String((m && m.codice) || '').trim();
    if (!cod) return;
    const r = prendi(cod);
    r.giacenza += Number(m.qta) || 0;
    // Il totale resta la giacenza (il materiale dal terzista e' nostro);
    // quanto ne sta fuori si dice a parte.
    if (m.presso_id) r.presso_terzisti += Number(m.qta) || 0;
    r.n_movimenti++;
    if (!r.descrizione && m.descrizione) r.descrizione = m.descrizione;
    if (!r.um && m.um) r.um = m.um;
  });
  (commesseConFlag || []).forEach(c => (c && Array.isArray(c.materiali) ? c.materiali : []).forEach(x => {
    if (!eCL(x)) return;
    const cod = String(x.codice || '').trim();
    if (!cod) return;
    const r = prendi(cod);
    r.impegno += Number(x.qta) || 0;
    if (!r.descrizione && x.descrizione) r.descrizione = x.descrizione;
    if (!r.um && x.um) r.um = x.um;
  }));
  return [...per.values()].map(r => {
    const g = +r.giacenza.toFixed(4), i = +r.impegno.toFixed(4);
    const manca = Math.max(0, +(i - g).toFixed(4));
    return Object.assign(r, { giacenza: g, impegno: i, tipo_parte: 'C/L',
      presso_terzisti: Math.max(0, +r.presso_terzisti.toFixed(4)),
      qta_richiesta: manca, qta_da_ordinare: manca, consegne: [], fonte: 'gestionale' });
  }).sort((a, b) => a.codice.localeCompare(b.codice));
}

// Ripartisce quello che c e fra chi lo vuole, nell'ordine in cui arriva (priorita', poi scadenza).
// `righe`: [{ commessa, qta }] gia ordinate. `disponibile`: numero.
// Ritorna [{ commessa, qta, coperto, scoperto }] piu il residuo.
//
// La regola e dichiarata, non implicita: **chi viene prima serve prima** — priorita' dell'ordine, poi scadenza.
// Una regola qualunque, purche scritta, batte l attribuzione silenziosa a
// una commessa sola — perche si puo discutere e cambiare, e soprattutto
// perche ogni commessa vede la SUA copertura invece di ereditare quella
// della sorella.
function ripartisciGiacenza(righe, disponibile) {
  let resta = Number(disponibile) || 0;
  const esito = (righe || []).map(r => {
    const vuole = Number(r.qta) || 0;
    const coperto = Math.min(vuole, Math.max(0, resta));
    resta -= coperto;
    return { commessa: r.commessa, qta: vuole, coperto, scoperto: +(vuole - coperto).toFixed(4) };
  });
  return { esito, residuo: Math.max(0, resta) };
}

// Costruisce l'indice padre -> figli dalle distinte dei PRODOTTI, che dal
// 4 set sono l'unica origine: la tabella `distinta` di Alnus e stata
// travasata dentro `articoli.distinta` e non la legge piu nessuno.
// Si chiamava `applicaDistinteProdotti` quando le origini erano due e questa
// era quella che vinceva; adesso non c e piu niente da cui distinguersi.
// `articoli`: [{ codice, distinta:[{codice,qta,um}] }].
function applicaDistinteProdotti(figliDi, articoli) {
  const locali = new Set();
  (articoli || []).forEach(a => {
    const d = a && a.distinta;
    // ⚠ Un elenco VUOTO vince lo stesso (4 set): da quando l adozione e a
    // senso unico, `[]` vuol dire "questo prodotto non ha materiali" ed e
    // una dichiarazione. Saltarlo rimetterebbe in gioco quella di Alnus
    // proprio dove qualcuno ha detto il contrario. `null` invece vuol dire
    // "mai adottata", e li Alnus comanda ancora.
    if (!a || !a.codice || !Array.isArray(d)) return;
    figliDi.set(a.codice, d
      .filter(r => r && r.codice)
      .map(r => ({ figlio: String(r.codice).trim(), qta: Number(r.qta) || 0, um: r.um || null,
        // Il tipo sta sull'ARCO, non sul codice: e' la riga di distinta a
        // dire che quel componente li' e' di consumo.
        tipo: r.tipo || null })));
    locali.add(a.codice);
  });
  return locali;
}

// ── OF D'ACQUISTO ANCORA APERTI (20 nov, Nico: OF massivi) ─────────────
// Il «da ordinare» viene da Alnus, che non sa niente degli OF fatti qui: senza
// toglierli, lo stesso codice si riproporrebbe a ogni ordine. Aperto = quanto
// e' negli OF d'acquisto EMESSI meno quanto e' gia' arrivato con DDT che citano
// quell'ordine (`ordine_rif` «OFS 3/2026», anche «OF 3/2026» o «3/2026» dopo OF).
// Quello che e' arrivato non si toglie piu': e' gia' nella giacenza di Alnus.
// ⚠ Regge solo se gli OF d'acquisto si fanno QUI e non anche in Alnus.
// `movimenti` null (non letti) = nessun arrivo contato: si toglie l'ordine intero,
// meglio una proposta corta che un ordine doppio.
// SERIE (20 nov, OF di Alnus nel gestionale): «OF» acquisto e «OL» conto lavoro,
// col numero di Alnus; gli ordini fatti nel gestionale proseguono la serie OF
// (Nico: "vorrei avere solo OF"). Un vecchio testo «OFS» vale come OF.
// La chiave e' 'SERIE anno/numero'.
// Un ordine sincronizzato da Alnus (`sincronizzato_il`) ha gia' scalato quanto era
// arrivato prima: contano solo i carichi DOPO quell'ora. Righe con `qta_residua`
// (Alnus): conta il residuo, non l'ordinato.
function chiaveOfDaRif(rif) {
  const m = /\b(OFS|OF|OL)\s*(?:n\.?\s*)?(\d+)\s*\/\s*(\d{4})\b/i.exec(String(rif || ''));
  if (!m) return null;
  const serie = m[1].toUpperCase() === 'OL' ? 'OL' : 'OF';
  return serie + ' ' + Number(m[3]) + '/' + Number(m[2]);
}
function chiaveOf(of) { return (String((of && of.serie) || 'OF').toUpperCase() === 'OL' ? 'OL' : 'OF') + ' ' + Number(of.anno) + '/' + Number(of.numero); }
// ⚠⚠ GLI OF DI ALNUS LI CHIUDIAMO NOI (27 nov, Nico: "possiamo trovare il modo di
// caricare tutti gli OF aperti in modo che li chiuda io correttamente?"). Stessa regola
// della giacenza dal 25 nov: da Alnus si prende COSA e' stato ordinato, non quanto e'
// arrivato. Per ogni riga di un OF di Alnus:
//   PARTENZA = quello che mancava al punto zero (l'ultima APERTURA fra i movimenti):
//              residuo di Alnus di oggi + gli arrivi di Alnus (righe ALNUS, EA1 con
//              «OF anno/numero» nella nota) registrati dopo il punto zero, mai oltre
//              l'ordinato. Un OF con la data dopo il giorno del punto zero parte intero.
//              Si ricalcola a ogni import: se in Alnus cambiano quantita' o codici
//              (OF 775, 805) torna da solo. ⚠ Importare i movimenti PRIMA degli OF:
//              un EA1 non ancora importato fa partire la riga piu' bassa.
//   APERTO   = partenza − i NOSTRI carichi (DDT con l'ordine) registrati dopo il punto
//              zero, assegnati alle righe del codice nell'ordine.
// Alnus non chiude e non riapre piu' niente: «chiuso» lo decide solo chi salda a mano.
// Senza punto zero (movimenti non letti) e per gli ordini del gestionale vale la regola
// di prima: residuo (o ordinato) meno i carichi dopo la sincronizzazione.
function puntoZeroMovimenti(movimenti) {
  let t = null;
  (movimenti || []).forEach(m => {
    if (!m || m.documento_tipo !== 'APERTURA' || !m.creato_il) return;
    const x = Date.parse(m.creato_il);
    if (!isNaN(x) && (t == null || x > t)) t = x;
  });
  return t;
}
// L'OF di una riga di Alnus dalla nota «Alnus · EA1 · mag 01 · OF 2026/839 · ESA».
function chiaveOfDaNotaAlnus(note) {
  const m = /\b(OF|OL)\s+(\d{4})\/(\d+)\b/.exec(String(note || ''));
  return m ? m[1] + ' ' + Number(m[2]) + '/' + Number(m[3]) : null;
}
function giornoLocale(ms) {
  const d = new Date(ms), p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
// Gli arrivi per 'SERIE anno/numero|CODICE', una volta sola per tutti gli ordini.
function indiceArriviOf(movimenti) {
  const zero = puntoZeroMovimenti(movimenti);
  const nostri = new Map(), alnus = new Map();
  (movimenti || []).forEach(m => {
    if (!m || m.tipo !== 'carico' || !(Number(m.qta) > 0)) return;
    const c = String(m.codice || '').trim().toUpperCase();
    // L'ora in cui il carico e' stato REGISTRATO (25 nov): con la sola data, un DDT del
    // giorno della sincronizzazione non scalava (Comet 7467 sull'OF 730).
    const t = Date.parse(m.creato_il || m.data);
    if (m.documento_tipo === 'ALNUS') {
      const k = chiaveOfDaNotaAlnus(m.note);
      if (!k || zero == null || !(t > zero)) return;
      alnus.set(k + '|' + c, (alnus.get(k + '|' + c) || 0) + Number(m.qta));
      return;
    }
    if (m.documento_tipo === 'APERTURA') return;
    const k = chiaveOfDaRif(m.ordine_rif);
    if (!k) return;
    if (!nostri.has(k + '|' + c)) nostri.set(k + '|' + c, []);
    nostri.get(k + '|' + c).push({ qta: Number(m.qta), t, m });
  });
  return { zero, nostri, alnus };
}
// Le righe di un OF con partenza, arrivato (nostro) e aperto. `idx` da indiceArriviOf.
// Ritorna { dalZero, righe: [{ riga, codice, ordinato, residuoAlnus, partenza, arrivato,
// aperto, consegna }], arrivi: [movimenti nostri che lo scalano] }.
function righeApertoOf(of, idx) {
  const zero = idx ? idx.zero : null;
  const dalZero = !!of && of.origine === 'alnus' && zero != null;
  const k = chiaveOf(of);
  const dopo = dalZero ? zero : (of && of.sincronizzato_il ? Date.parse(of.sincronizzato_il) : null);
  const nuovo = dalZero && !!of.data && String(of.data).slice(0, 10) > giornoLocale(zero);
  const restoAlnus = new Map(), restoNostro = new Map(), arrivi = [];
  const righe = ((of && of.righe) || []).map(r => {
    const c = String((r && r.codice) || '').trim().toUpperCase();
    const ordinato = Number(r && r.qta) || 0;
    const residuoAlnus = r && r.qta_residua != null ? Number(r.qta_residua) || 0 : null;
    let partenza = residuoAlnus != null ? residuoAlnus : ordinato;
    if (dalZero && c) {
      if (nuovo) partenza = Math.max(partenza, ordinato);
      else {
        if (!restoAlnus.has(c)) restoAlnus.set(c, idx.alnus.get(k + '|' + c) || 0);
        const ridai = Math.min(Math.max(0, ordinato - partenza), restoAlnus.get(c));
        restoAlnus.set(c, +(restoAlnus.get(c) - ridai).toFixed(6));
        partenza = +(partenza + ridai).toFixed(6);
      }
    }
    if (c && !restoNostro.has(c)) {
      const lista = ((idx && idx.nostri.get(k + '|' + c)) || []).filter(a => dopo == null || isNaN(dopo) || a.t > dopo);
      lista.forEach(a => arrivi.push(a.m));
      restoNostro.set(c, lista.reduce((s2, a) => s2 + a.qta, 0));
    }
    const preso = c ? Math.min(Math.max(0, partenza), restoNostro.get(c)) : 0;
    if (c) restoNostro.set(c, +(restoNostro.get(c) - preso).toFixed(6));
    return { riga: r && r.riga != null ? r.riga : null, codice: c, ordinato, residuoAlnus, partenza,
      arrivato: +preso.toFixed(6), aperto: Math.max(0, +(partenza - preso).toFixed(6)),
      consegna: (r && r.consegna) || (of && of.consegna) || null };
  });
  return { dalZero, righe, arrivi };
}
// COLLAUDO DEGLI OF (27 nov): per ogni riga d'OF di Alnus, il residuo di Alnus contro il
// nostro aperto. Un OF che manca dall'ultima estrazione (`sincronizzato_il` piu' vecchio
// dell'ultimo import) non ha piu' un residuo di Alnus: conta se da noi e' ancora aperto.
// Ritorna [{ of, codice, descrizione, alnus (null = assente), nostro, perche }]:
//   'manca_ddt' Alnus l'ha ricevuto, da noi manca il DDT; 'assente' non piu' in Alnus;
//   'solo_nostro' arrivato da noi, non in Alnus; 'chiuso_a_mano' saldato qui, aperto la'.
function collaudoOf(ordini, movimenti) {
  const idx = indiceArriviOf(movimenti);
  if (idx.zero == null) return null;
  const alnus = (ordini || []).filter(o => o && o.origine === 'alnus' && o.tipo === 'acquisto' && o.stato !== 'annullato');
  const ultimo = alnus.reduce((m, o) => (o.sincronizzato_il && o.sincronizzato_il > m ? o.sincronizzato_il : m), '');
  const out = [];
  alnus.forEach(of => {
    const assente = !!ultimo && String(of.sincronizzato_il || '') < ultimo;
    const aMano = of.stato === 'chiuso';
    righeApertoOf(of, idx).righe.forEach((x, i) => {
      if (!x.codice) return;
      const nostro = aMano ? 0 : x.aperto;
      const ra = assente ? null : (x.residuoAlnus != null ? x.residuoAlnus : x.ordinato);
      let perche = null;
      if (ra == null) { if (nostro > 0) perche = 'assente'; }
      else if (Math.abs(ra - nostro) >= 0.0005) perche = ra < nostro ? 'manca_ddt' : aMano ? 'chiuso_a_mano' : 'solo_nostro';
      if (perche) out.push({ of, riga: x.riga, codice: x.codice, descrizione: ((of.righe || [])[i] || {}).descrizione || '',
        alnus: ra, nostro, perche });
    });
  });
  return out;
}
function ordinatoApertoOf(ordini, movimenti, escludiId) {
  const idx = indiceArriviOf(movimenti);
  const per = new Map();        // CODICE -> { aperto, ordini:[{ id, serie, anno, numero, ordinato, arrivato, aperto, consegna }] }
  (ordini || []).forEach(of => {
    if (!of || of.tipo !== 'acquisto' || of.stato !== 'emesso' || of.id === escludiId) return;
    const somma = new Map();    // CODICE -> { q (partenza), arr, ap, consegna }
    righeApertoOf(of, idx).righe.forEach(r => {
      if (!r.codice || !(r.partenza > 0)) return;
      const v = somma.get(r.codice) || { q: 0, arr: 0, ap: 0, consegna: null };
      v.q = +(v.q + r.partenza).toFixed(6); v.arr = +(v.arr + r.arrivato).toFixed(6); v.ap = +(v.ap + r.aperto).toFixed(6);
      const d = r.consegna;
      // La consegna che conta e' quella delle righe ancora aperte (tutte evase: la prima).
      if (d && (!v.consegna || (r.aperto > 0 && !v.cAperta) || ((r.aperto > 0) === !!v.cAperta && String(d) < v.consegna))) {
        v.consegna = String(d).slice(0, 10); v.cAperta = r.aperto > 0;
      }
      somma.set(r.codice, v);
    });
    somma.forEach((v, c) => {
      if (!per.has(c)) per.set(c, { aperto: 0, ordini: [] });
      const x = per.get(c);
      x.aperto = +(x.aperto + v.ap).toFixed(6);
      x.ordini.push({ id: of.id, serie: String(of.serie || 'OF').toUpperCase(), anno: of.anno, numero: of.numero,
        ordinato: v.q, arrivato: v.arr, aperto: v.ap, consegna: v.consegna, fornitore_id: of.fornitore_id || null,
        origine: of.origine || 'gestionale' });
    });
  });
  return per;
}

// CODICI NON RICONOSCIUTI NEI DDT (20 nov, Nico: "i movimenti dei cod. che non
// trovano riscontro dove finiscono?"). Un carico entrato «fuori giacenza» con un
// codice che non e' nell'anagrafica materiali e' quasi sempre il codice del
// FORNITORE non tradotto nel nostro (Lovato GX1691U25 = 2900KLOVA00GX1691U25):
// nel confronto con Alnus diventa un codice in piu' e un nostro codice in meno.
// I carichi in giacenza (TS- di Tema, C/L con flag) non contano: sono codici veri
// del gestionale. `codiciNoti` = Set dei codici dell'anagrafica (MAIUSCOLI).
// `ordini` = ordini_fornitore: se una riga d'ordine dello stesso fornitore ha quel
// codice fornitore, si propone il nostro. Ritorna una voce per codice + mittente.
// CHIAVI DI UN CODICE FORNITORE (23 nov, DDT Fabbi 91469/S01): Alnus scrive il codice del
// fornitore con la MARCA davanti («SIE 3VA99880BL33», «WEI 1651970000»), il DDT di Fabbi
// solo «3VA99880BL33». Si confronta senza spazi ne' punteggiatura, col codice intero
// oppure senza la prima parola di 2-4 lettere. Stessa regola in DDT_arrivi/invia-movimenti.js.
function chiaviCodiceFornitore(cf) {
  const t = String(cf == null ? '' : cf).trim().toUpperCase();
  const N = s => s.replace(/[^A-Z0-9]/g, '');
  const out = [N(t)];
  const m = t.match(/^([A-Z]{2,4})\s+(.+)$/);
  if (m) out.push(N(m[2]));
  return out.filter(Boolean);
}
// Il nostro codice per (fornitore, suo codice) da un elenco di { azienda_id, codice_fornitore,
// codice }. Una chiave che porta a due nostri codici diversi non risponde (null).
function trovaCodiceNostro(elenco, aziendaId, codiceFornitore) {
  const v = voceCodiceFornitore(elenco, aziendaId, codiceFornitore);
  return v ? v.codice : null;
}
// La VOCE intera: nostro codice e codice del fornitore COME LO SCRIVE LUI (23 nov, Nico:
// "in Fabbi 5SY63027 va scritto coi primi 3 caratteri staccati: SIE 5SY63027"). La prima
// voce dell'elenco che combacia da' la forma; `nostro` (facoltativo) restringe a quel codice.
function voceCodiceFornitore(elenco, aziendaId, codiceFornitore, nostro) {
  const cerca = chiaviCodiceFornitore(codiceFornitore)[0];
  if (!cerca || !aziendaId) return null;
  const N = nostro ? String(nostro).trim().toUpperCase() : null;
  const trovate = (elenco || []).filter(z => z && z.azienda_id === aziendaId && z.codice && z.codice_fornitore
    && (!N || String(z.codice).trim().toUpperCase() === N) && chiaviCodiceFornitore(z.codice_fornitore).includes(cerca));
  const codici = new Set(trovate.map(z => String(z.codice).trim().toUpperCase()));
  if (codici.size !== 1) return null;
  return { codice: String(trovate[0].codice).trim(), codice_fornitore: String(trovate[0].codice_fornitore).trim() };
}

// I CANDIDATI per una riga di DDT da abbinare (23 nov, Nico: "non e' pratico cosi'
// abbinare le righe"). `riga` = { codice_mittente, descrizione, qta, ordine (chiave OF
// citata, 'OF anno/numero') }. `voci` = [{ codice, codice_fornitore, descrizione, ordine
// (testo 'OF 763/2026' o ''), aperto, fonte }] (righe d'OF del fornitore, scheda del codice).
// Punteggio, dal piu' forte: codice fornitore uguale (anche con la marca davanti), OF citato
// sul DDT, stessa quantita' che l'ordine aspetta, codice simile (uno contiene l'altro, o
// stesso inizio), parole della descrizione in comune, ordine ancora aperto. Ogni punto dice
// il suo motivo. Una voce per nostro codice + ordine, ordinate per punteggio.
function candidatiRicevimento(riga, voci) {
  const N = s => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const suoK = chiaviCodiceFornitore(riga && riga.codice_mittente);
  const suo = suoK[suoK.length - 1] || '';
  const parole = s => new Set(String(s || '').toUpperCase().split(/[^A-Z0-9]+/).filter(p => p.length >= 3 && !/^\d+$/.test(p)));
  const pr = parole(riga && riga.descrizione);
  const q = Number(riga && riga.qta) || 0;
  const visti = new Map();
  (voci || []).forEach(v => {
    if (!v || !v.codice) return;
    let p = 0; const perche = [];
    const vk = chiaviCodiceFornitore(v.codice_fornitore);
    if (suo && vk.length && vk.some(k => suoK.includes(k))) { p += 100; perche.push('stesso codice fornitore'); }
    else if (suo.length >= 4) {
      const cands = vk.concat([N(v.codice)]);
      // Un carattere solo di differenza con un pezzo del codice (la scansione legge 050ASL,
      // il nostro e' …050DSL): conta come quasi uguale.
      const quasi = (k) => { if (!k || suo.length < 5 || k.length < suo.length) return false;
        for (let i = 0; i + suo.length <= k.length; i++) { let d = 0; for (let j = 0; j < suo.length && d <= 1; j++) if (k[i + j] !== suo[j]) d++; if (d <= 1) return true; }
        return false; };
      if (cands.some(k => k && k.length >= 4 && (k.includes(suo) || suo.includes(k)))) { p += 35; perche.push('codice simile'); }
      else if (cands.some(quasi)) { p += 25; perche.push('codice quasi uguale'); }
      else if (cands.some(k => { let i = 0; while (i < k.length && i < suo.length && k[i] === suo[i]) i++; return i >= 5; })) { p += 15; perche.push('codice che inizia uguale'); }
    }
    const citato = riga && riga.ordine && v.ordine && chiaveOfDaRif(v.ordine) === riga.ordine;
    if (citato) { p += 40; perche.push('ordine citato sul DDT'); }
    const ap = Number(v.aperto) || 0;
    const ord = Number(v.ordinato) || 0;
    if (q > 0 && ap > 0 && Math.abs(ap - q) < 1e-9) { p += 25; perche.push('aspetta proprio ' + q); }
    else if (q > 0 && ord > 0 && Math.abs(ord - q) < 1e-9) { p += 20; perche.push('ordinati proprio ' + q); }
    else if (ap > 0) { p += 5; perche.push('ordine aperto'); }
    if (pr.size) {
      const comuni = [...parole(v.descrizione)].filter(x => pr.has(x)).length;
      if (comuni) { p += Math.min(20, comuni * 6); perche.push(comuni + (comuni === 1 ? ' parola' : ' parole') + ' in comune'); }
    }
    const k = String(v.codice).trim().toUpperCase() + '|' + (v.ordine || '');
    const x = visti.get(k);
    if (!x || x.punteggio < p) visti.set(k, Object.assign({}, v, { punteggio: p, perche }));
  });
  return [...visti.values()].sort((a, b) => (b.punteggio - a.punteggio) || ((Number(b.aperto) || 0) - (Number(a.aperto) || 0)));
}

// opz.saltaMittente(azienda_id) → true per i DDT dei clienti (C/L di Tema: i TS- non
// sono in anagrafica e non sono codici del fornitore). `codiciNoti` basta che abbia .has().
function carichiCodiceSconosciuto(movimenti, codiciNoti, ordini, opz) {
  const o = opz || {};
  const K = c => String(c == null ? '' : c).trim().toUpperCase();
  const righeOf = [];   // { azienda_id, codice_fornitore, codice, ordine }
  (ordini || []).forEach(o => (o.righe || []).forEach(r => {
    if (!r || !r.codice_fornitore || !r.codice) return;
    righeOf.push({ azienda_id: o.fornitore_id || '', codice_fornitore: r.codice_fornitore, codice: String(r.codice).trim(),
      ordine: (o.serie || 'OF') + ' ' + o.numero + '/' + o.anno });
  }));
  const proposta = (az, cf) => { const c = trovaCodiceNostro(righeOf, az, cf);
    return c ? { codice: c, ordine: righeOf.find(x => x.azienda_id === az && x.codice === c).ordine } : null; };
  const per = new Map();
  (movimenti || []).forEach(m => {
    if (!m || m.tipo !== 'carico') return;
    // 26 nov: dal 25 nov le righe di Alnus sono fuori giacenza (EA1 = carico) e i nostri
    // DDT sono IN giacenza: si guardano i DDT, non piu' il solo «fuori giacenza».
    if (m.documento_tipo === 'ALNUS' || m.documento_tipo === 'APERTURA') return;
    if (!m.fuori_giacenza && m.documento_tipo !== 'DDT') return;
    if (typeof o.saltaMittente === 'function' && o.saltaMittente(m.azienda_id)) return;
    const cod = K(m.codice);
    if (!cod || codiciNoti.has(cod)) return;
    const k = cod + '|' + (m.azienda_id || m.mittente || '');
    if (!per.has(k)) per.set(k, { codice: String(m.codice).trim(), azienda_id: m.azienda_id || null, mittente: m.mittente || '',
      descrizione: m.descrizione || '', qta: 0, righe: 0, documenti: [],
      proposta: proposta(m.azienda_id || '', m.codice_mittente || m.codice) });
    const v = per.get(k);
    v.qta = +(v.qta + (Number(m.qta) || 0)).toFixed(6); v.righe++;
    if (m.documento_numero && !v.documenti.includes(m.documento_numero)) v.documenti.push(m.documento_numero);
  });
  return [...per.values()].sort((a, b) => a.codice.localeCompare(b.codice, 'it', { numeric: true }));
}

// ── VARIANTI DELLA LISTA DI UNA COMMESSA (24 nov, Nico: "spesso aggiungono,
// modificano e tolgono dalle distinte i materiali", Teknox OP 2135) ──
// La lista di una commessa = lista della DISTINTA del prodotto + VARIANTI
// dell'ordine (`operazioni.materiali_varianti`). Le varianti si salvano per
// pezzo, cosi' «⟳ Rigenera dalla distinta» le riapplica anche con pezzi o
// distinta cambiati. La scheda prodotto non si tocca: tutto sull'ordine.
// Una variante: { tipo: 'tolto'|'quantita'|'sostituito'|'aggiunto', codice,
//   nuovo? (sostituito), qta_pz?, fasi_esterne?, al_posto_di?, descrizione?, um?,
//   tipo_parte?, motivo, il, chi }.
// DOVE VA (24 nov, Nico: le liste si cambiano dalla fase, terzista o reparto):
// `fasi_esterne` = quota per pezzo di ogni terzista ({ id: qta_pz }), il resto
// va in reparto. Una variante che lo porta lo riscrive sulla riga.
const _kv = (c) => String(c == null ? '' : c).trim().toUpperCase();
const _r4 = (n) => +(+n).toFixed(4);
// Le quote dei terzisti in forma confrontabile: solo > 0, chiavi in ordine.
function _fe(x) {
  if (!x || typeof x !== 'object') return null;
  const e = Object.entries(x).filter(([, q]) => Number(q) > 1e-9).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return e.length ? Object.fromEntries(e.map(([k, q]) => [k, _r4(q)])) : null;
}
const _feUguali = (a, b) => JSON.stringify(_fe(a)) === JSON.stringify(_fe(b));
// Riapplica le varianti a una lista generata. Ritorna { righe, saltate }:
// `saltate` = varianti che non trovano piu' il loro codice (la distinta e'
// cambiata), da dire a chi rigenera.
function applicaVarianti(base, varianti, pezzi) {
  const P = Number(pezzi) || 0;
  let righe = (base || []).map(r => Object.assign({}, r));
  const trova = (c) => righe.findIndex(r => _kv(r.codice) === _kv(c));
  const conPz = (r, qpz) => Object.assign(r, { qta_pz: _r4(qpz), qta: _r4(qpz * P) });
  const conFe = (r, v) => { if (v && 'fasi_esterne' in v) r.fasi_esterne = _fe(v.fasi_esterne); return r; };
  const saltate = [];
  (varianti || []).forEach(v => {
    // Portata nella distinta del prodotto (27 nov): la base la contiene gia'.
    if (!v || !v.tipo || !v.codice || v.in_distinta) return;
    const i = trova(v.codice);
    if (v.tipo === 'tolto') { if (i < 0) saltate.push(v); else righe.splice(i, 1); return; }
    if (v.tipo === 'quantita') {
      if (i < 0) { saltate.push(v); return; }
      const r = righe[i];
      if (r.qta_pz_distinta == null) r.qta_pz_distinta = r.qta_pz;
      conFe(conPz(r, v.qta_pz != null ? Number(v.qta_pz) || 0 : Number(r.qta_pz) || 0), v); r.variante = 'quantita'; return;
    }
    if (v.tipo === 'sostituito') {
      if (i < 0 || !v.nuovo) { saltate.push(v); return; }
      const r = righe[i];
      const qpz = v.qta_pz != null ? Number(v.qta_pz) : Number(r.qta_pz) || 0;
      righe[i] = conFe(conPz(Object.assign({}, r, { codice: String(v.nuovo).trim(), descrizione: v.descrizione || r.descrizione,
        um: v.um || r.um, tipo: v.tipo_parte !== undefined ? v.tipo_parte : r.tipo, al_posto_di: r.codice, variante: 'sostituito' }), qpz), v);
      return;
    }
    if (v.tipo === 'aggiunto') {
      if (i >= 0) { const r = righe[i]; if (r.qta_pz_distinta == null) r.qta_pz_distinta = r.qta_pz;
        conFe(conPz(r, Number(v.qta_pz) || 0), v); r.variante = 'quantita'; return; }
      const n = conFe(conPz({ codice: String(v.codice).trim(), descrizione: v.descrizione || null, um: v.um || null,
        tipo: v.tipo_parte || null, da: null, fasi_esterne: null, variante: 'aggiunto' }, Number(v.qta_pz) || 0), v);
      if (v.al_posto_di) n.al_posto_di = v.al_posto_di;
      righe.push(n);
    }
  });
  return { righe, saltate };
}
// Quanto di una riga va in una FASE, per pezzo: un terzista ha la sua quota,
// il reparto il resto. `fase`: { id, reparto: bool }.
function quotaInFase(r, fase) {
  const fe = (r && r.fasi_esterne && typeof r.fasi_esterne === 'object') ? r.fasi_esterne : {};
  if (!fase || !fase.reparto) return Number(fe[fase && fase.id]) || 0;
  const fuori = Object.values(fe).reduce((a, q) => a + (Number(q) || 0), 0);
  return Math.max(0, _r4((Number(r && r.qta_pz) || 0) - fuori));
}
// Le modifiche fatte DALLA FASE, riportate sulla lista totale. Ogni modifica
// tocca solo la quota di quella fase: la riga totale cresce o cala della
// stessa differenza, le quote degli altri restano. `modifiche`:
//   { tipo: 'quantita', codice, qta_pz }         nuova quota nella fase
//   { tipo: 'tolto', codice }                     quota a zero
//   { tipo: 'aggiunto', codice, qta_pz, descrizione?, um?, tipo_parte? }
//   { tipo: 'sostituito', codice, nuovo, qta_pz?, descrizione?, um?, tipo_parte? }
// Ritorna { righe, sostituzioni: [{ da, a }] } (righe a zero tolte, qta = qta_pz × pezzi).
function modificaInFase(righe, fase, modifiche, pezzi) {
  const P = Number(pezzi) || 0;
  const out = (righe || []).map(r => Object.assign({}, r, { fasi_esterne: r.fasi_esterne ? Object.assign({}, r.fasi_esterne) : null }));
  const trova = (c) => out.find(r => _kv(r.codice) === _kv(c));
  const metti = (r, q) => {
    const vecchia = quotaInFase(r, fase);
    q = Math.max(0, Number(q) || 0);
    if (!fase.reparto) { const fe = Object.assign({}, r.fasi_esterne || {}); if (q > 0) fe[fase.id] = _r4(q); else delete fe[fase.id];
      r.fasi_esterne = _fe(fe); }
    r.qta_pz = _r4((Number(r.qta_pz) || 0) - vecchia + q);
  };
  const aggiungi = (m, codice, q, alPosto) => {
    const r = trova(codice);
    if (r) { metti(r, quotaInFase(r, fase) + (Number(q) || 0)); return; }
    const n = { codice: String(codice).trim(), descrizione: m.descrizione || null, um: m.um || null, tipo: m.tipo_parte || null,
      da: null, qta_pz: 0, fasi_esterne: null };
    if (alPosto) n.al_posto_di = alPosto;
    out.push(n); metti(n, q);
  };
  const sostituzioni = [];
  (modifiche || []).forEach(m => {
    if (!m || !m.tipo || !m.codice) return;
    const r = trova(m.codice);
    if (m.tipo === 'quantita') { if (r) metti(r, m.qta_pz); return; }
    if (m.tipo === 'tolto') { if (r) metti(r, 0); return; }
    if (m.tipo === 'aggiunto') { aggiungi(m, m.codice, m.qta_pz, null); return; }
    if (m.tipo === 'sostituito' && m.nuovo && r) {
      const q = m.qta_pz != null ? Number(m.qta_pz) : quotaInFase(r, fase);
      metti(r, 0);
      aggiungi(m, m.nuovo, q, r.al_posto_di || r.codice);
      sostituzioni.push({ da: r.al_posto_di || r.codice, a: String(m.nuovo).trim() });
    }
  });
  const vive = out.filter(r => (Number(r.qta_pz) || 0) > 1e-9);
  vive.forEach(r => { r.qta = _r4((Number(r.qta_pz) || 0) * P); });
  return { righe: vive, sostituzioni };
}

// Le varianti che portano dalla lista della distinta (`base`) a quella voluta.
// `sostituzioni`: [{ da, a }] dichiarate da chi modifica (altrimenti un cambio
// di codice e' un tolto + un aggiunto). `vecchie`: le varianti di prima, per
// tenere motivo, data e autore di quelle che non cambiano. `meta`: { motivo, il, chi }
// delle nuove.
function variantiDaConfronto(base, voluta, sostituzioni, vecchie, meta) {
  const B = new Map(), V = new Map();
  (base || []).forEach(r => { const k = _kv(r.codice); if (k) B.set(k, r); });
  (voluta || []).forEach(r => { const k = _kv(r.codice); if (k) V.set(k, r); });
  const uguali = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 1e-9;
  const out = [];
  const usatiB = new Set(), usatiV = new Set();
  (sostituzioni || []).forEach(s => {
    const da = _kv(s && s.da), a = _kv(s && s.a);
    // Sostituzione = il vecchio sparisce del tutto. Se resta (sostituito solo in
    // una fase) e' una quantita' + un aggiunto.
    if (!da || !a || !B.has(da) || V.has(da) || !V.has(a) || B.has(a) || usatiB.has(da)) return;
    usatiB.add(da); usatiV.add(a);
    const rb = B.get(da), rv = V.get(a);
    const v = { tipo: 'sostituito', codice: rb.codice, nuovo: rv.codice,
      qta_pz: uguali(rv.qta_pz, rb.qta_pz) ? null : _r4(rv.qta_pz), descrizione: rv.descrizione || null, um: rv.um || null, tipo_parte: rv.tipo || null };
    if (!_feUguali(rv.fasi_esterne, rb.fasi_esterne)) v.fasi_esterne = _fe(rv.fasi_esterne);
    out.push(v);
  });
  B.forEach((rb, k) => { if (!usatiB.has(k) && !V.has(k)) out.push({ tipo: 'tolto', codice: rb.codice }); });
  B.forEach((rb, k) => { const rv = V.get(k); if (!rv || usatiB.has(k)) return;
    const q = !uguali(rv.qta_pz, rb.qta_pz), f = !_feUguali(rv.fasi_esterne, rb.fasi_esterne);
    if (q || f) out.push({ tipo: 'quantita', codice: rb.codice, qta_pz: _r4(rv.qta_pz), fasi_esterne: _fe(rv.fasi_esterne) }); });
  V.forEach((rv, k) => { if (!usatiV.has(k) && !B.has(k)) {
    const v = { tipo: 'aggiunto', codice: rv.codice, qta_pz: _r4(rv.qta_pz), fasi_esterne: _fe(rv.fasi_esterne),
      descrizione: rv.descrizione || null, um: rv.um || null, tipo_parte: rv.tipo || null };
    if (rv.al_posto_di) v.al_posto_di = rv.al_posto_di;
    out.push(v); } });
  const firma = (v) => [v.tipo, _kv(v.codice), _kv(v.nuovo), v.qta_pz == null ? '' : _r4(v.qta_pz), JSON.stringify(_fe(v.fasi_esterne))].join('|');
  const prima = new Map((vecchie || []).map(v => [firma(v), v]));
  const m = meta || {};
  return out.map(v => { const p = prima.get(firma(v));
    return Object.assign(v, p ? { motivo: p.motivo || null, il: p.il || null, chi: p.chi || null }
      : { motivo: m.motivo || null, il: m.il || null, chi: m.chi || null }); })
    // Le varianti gia' portate nella distinta (27 nov) non sono piu' differenze, ma
    // restano come storia della commessa («✓ nella distinta dal …»).
    .concat((vecchie || []).filter(v => v && v.in_distinta));
}

// ⚠⚠ PORTARE UNA VARIANTE NELLA DISTINTA DEL PRODOTTO (27 nov, Nico: "come potremmo
// chiedere all'operatore di andare a modificare la distinta base originale. Mi dice
// Claudio che capita che alcune modifiche apportate in corso d'opera, poi siano
// definitive anche per quelle future"). Le varianti di una commessa sono per PEZZO;
// la distinta del prodotto (`articoli.distinta`, righe { codice, qta per pezzo, um,
// tipo?, descrizione? }) e' a UN livello (al 27/11 nessun prodotto ha sottoassiemi).
// Ritorna { distinta (nuova, copia), applicate, saltate: [{ v, perche }] }:
//   tolto      → le righe del codice tolte;
//   quantita   → il codice a qta_pz (piu' righe dello stesso codice diventano una);
//   sostituito → il codice diventa `nuovo`, qta = qta_pz della variante o quella di prima;
//   aggiunto   → riga nuova, o la quantita' se il codice c'e' gia'.
// Le quote ai terzisti della variante NON passano: stanno in «Fasi» della scheda prodotto.
function distintaConVarianti(distinta, varianti) {
  let righe = (Array.isArray(distinta) ? distinta : []).map(r => Object.assign({}, r));
  const applicate = [], saltate = [];
  const idx = (c) => righe.reduce((a, r, i) => (_kv(r.codice) === _kv(c) ? a.concat(i) : a), []);
  const unaSola = (c) => { const ii = idx(c); if (ii.length > 1) righe = righe.filter((r, i) => !ii.slice(1).includes(i)); return ii.length ? ii[0] : -1; };
  (varianti || []).forEach(v => {
    if (!v || !v.tipo || !v.codice) return;
    if (v.in_distinta) { saltate.push({ v, perche: 'gia\' nella distinta' }); return; }
    const c = String(v.codice).trim();
    if (v.tipo === 'tolto') {
      const ii = idx(c);
      if (!ii.length) { saltate.push({ v, perche: 'il codice non e\' piu\' nella distinta' }); return; }
      righe = righe.filter((r, i) => !ii.includes(i)); applicate.push(v); return;
    }
    if (v.tipo === 'quantita') {
      const i = unaSola(c);
      if (i < 0) { saltate.push({ v, perche: 'il codice non e\' piu\' nella distinta' }); return; }
      if (v.qta_pz == null) { saltate.push({ v, perche: 'quantita\' mancante' }); return; }
      righe[i].qta = _r4(v.qta_pz); applicate.push(v); return;
    }
    if (v.tipo === 'sostituito') {
      if (!v.nuovo) { saltate.push({ v, perche: 'manca il codice nuovo' }); return; }
      const i = unaSola(c);
      if (i < 0) { saltate.push({ v, perche: 'il codice non e\' piu\' nella distinta' }); return; }
      if (idx(v.nuovo).length) { saltate.push({ v, perche: String(v.nuovo).trim() + ' e\' gia\' nella distinta' }); return; }
      const r = righe[i];
      righe[i] = Object.assign({}, r, { codice: String(v.nuovo).trim(), qta: v.qta_pz != null ? _r4(v.qta_pz) : r.qta,
        um: v.um || r.um || null, descrizione: v.descrizione || null });
      if (v.tipo_parte !== undefined) { if (v.tipo_parte === 'MAC') righe[i].tipo = 'MAC'; else delete righe[i].tipo; }
      if (righe[i].descrizione == null) delete righe[i].descrizione;
      applicate.push(v); return;
    }
    if (v.tipo === 'aggiunto') {
      if (!(Number(v.qta_pz) > 0)) { saltate.push({ v, perche: 'quantita\' mancante' }); return; }
      const i = unaSola(c);
      if (i >= 0) righe[i].qta = _r4(v.qta_pz);
      else {
        const n = { codice: c, qta: _r4(v.qta_pz), um: v.um || null };
        if (v.descrizione) n.descrizione = v.descrizione;
        if (v.tipo_parte === 'MAC') n.tipo = 'MAC';
        righe.push(n);
      }
      applicate.push(v);
    }
  });
  return { distinta: righe, applicate, saltate };
}

// OF RICREATI O CORRETTI QUI CONTRO ALNUS (2 dic, Nico: "voglio essere sempre allineato ad
// Alnus, ma ricreando i suoi ordini qui"; se diversi: "segnala le differenze"). `nostro` e
// `alnus` = { fornitore_id, righe:[{ codice, qta, consegna, prezzo }] }. Le righe si
// confrontano per codice (maiuscole, spazi in fondo; righe dello stesso codice sommate, la
// prima consegna e il primo prezzo). Ritorna l'elenco delle differenze in parole: [] = uguali.
function differenzeOfAlnus(nostro, alnus) {
  const out = [];
  if (!nostro || !alnus) return out;
  if ((nostro.fornitore_id || null) !== (alnus.fornitore_id || null)) out.push('fornitore diverso');
  const perCodice = (righe) => {
    const m = new Map();
    (righe || []).forEach(r => {
      const c = String(r.codice || '').trim().toUpperCase();
      if (!c) return;
      if (!m.has(c)) m.set(c, { codice: String(r.codice).trim(), qta: 0, consegna: null, prezzo: null });
      const x = m.get(c);
      x.qta = _r4(x.qta + (Number(r.qta) || 0));
      const d = r.consegna ? String(r.consegna).slice(0, 10) : null;
      if (d && (!x.consegna || d < x.consegna)) x.consegna = d;
      if (x.prezzo == null && r.prezzo != null && r.prezzo !== '') x.prezzo = Number(r.prezzo);
    });
    return m;
  };
  const a = perCodice(nostro.righe), b = perCodice(alnus.righe);
  const n = (v) => String(v).replace('.', ',');
  const g = (d) => d ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : 'nessuna';
  a.forEach((x, c) => {
    const y = b.get(c);
    if (!y) { out.push(x.codice + ': solo qui (' + n(x.qta) + ')'); return; }
    if (Math.abs(x.qta - y.qta) >= 0.0005) out.push(x.codice + ': q.tà ' + n(x.qta) + ' qui, ' + n(y.qta) + ' in Alnus');
    if (x.prezzo != null && y.prezzo != null && Math.abs(x.prezzo - y.prezzo) >= 0.000005)
      out.push(x.codice + ': prezzo ' + n(x.prezzo) + ' qui, ' + n(y.prezzo) + ' in Alnus');
    if (x.consegna && y.consegna && x.consegna !== y.consegna) out.push(x.codice + ': consegna ' + g(x.consegna) + ' qui, ' + g(y.consegna) + ' in Alnus');
  });
  b.forEach((y, c) => { if (!a.has(c)) out.push(y.codice + ': solo in Alnus (' + n(y.qta) + ')'); });
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { applicaVarianti, variantiDaConfronto, quotaInFase, modificaInFase, DISTINTA_PROFONDITA_MAX, MATERIALI_SEGNAPOSTO, eSegnaposto, carichiCodiceSconosciuto, chiaviCodiceFornitore, trovaCodiceNostro, voceCodiceFornitore, candidatiRicevimento,
    esplodiDistinta, fabbisognoPerCodice, ripartisciGiacenza, tipoMateriale, impostaTipiScheda,
    applicaDistinteProdotti, disponibilePerNoi, eLavorazione,
    fabbisognoDaListe, materialiCommessa, arriviDaDdt, righeGiacenzaGestionale, mancaSuDomanda,
    ripartisciOrdinato, pressoTerzisti, saldoInSede, inConto, quoteFasiEsterne, ripartoFasiEsterne, assegnaPerServizio, terzistiDellaCommessa,
    chiaveOfDaRif, chiaveOf, ordinatoApertoOf, puntoZeroMovimenti, chiaveOfDaNotaAlnus, indiceArriviOf, righeApertoOf, collaudoOf, codiciFuoriRepartoAlLotto, distintaConVarianti, differenzeOfAlnus };
}
