/* ═══════════════════════════════════════════════════════════════════
   CORE/DB.JS — Connessione Supabase condivisa (Cablotec Gestionale)

   Unico punto che crea e cura il client Supabase per TUTTI i frontend
   (index/kiosk, mobile, prelievo). Contiene:
     - config (URL + anon key)
     - creazione client con lock no-op (cura del bug freeze-tab di gotrue-js)
     - ricreaConnessione(): ricrea il client da zero preservando la sessione
     - eseguiConRetry(): scritture con timeout + retry su connessione fresca
     - assicuraSessioneValida(): refresh preventivo del token

   Script CLASSICO (niente ES module): va caricato PRIMA dello script
   della pagina, che poi usa direttamente le globali qui definite.

   Uso tipico nella pagina:
     <script src="core/db.js?v=..."></script>
     <script>
       creaClientSupabase('sb-cablotec-mobile');   // storage key della app
       onRiconnessione(() => { ...riavvia realtime della pagina... });
       ...
       const { data, error } = await eseguiConRetry(
         () => sb.from('sessioni').insert(riga), { label: 'timbro' });
     </script>
   ═══════════════════════════════════════════════════════════════════ */

// ─── Config backend (unica copia per tutto il gestionale) ───
const SUPABASE_URL      = "https://cuiakdyatsuhioyubpne.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImN1aWFrZHlhdHN1aGlveXVicG5lIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc0NjQ0NDYsImV4cCI6MjA5MzA0MDQ0Nn0.kaC1n1ABHxxcUAOIcxQlUxQva25KBKWOTJbPSo9C-l8";

// Account tecnico condiviso (kiosk / app di reparto).
// L'indirizzo serve alle pagine per ESCLUDERE questo account dagli elenchi
// operatori: e' un identificativo, non una credenziale, e puo' stare qui.
const APP_EMAIL    = 'kiosk@cablotec.local';

// ⚠⚠ LA PASSWORD NON STA PIU' QUI, e non deve tornarci (tolta il 22 set 2026).
// Questo file lo serve GitHub Pages: arriva al browser di chiunque apra il
// gestionale, e infatti era scaricabile da internet con una riga di curl.
// Chi la leggeva poteva entrare come account tecnico e vedere ordini,
// clienti, prezzi e timbrature di tutti.
// ⚠ Non rimetterla in nessuna forma — spezzata, in base64, ricomposta a
// pezzi: tutto cio' che il browser deve sapere, il browser lo puo' mostrare.
// Offuscarla la rende piu' lunga da leggere, non segreta.
// Kiosk e prelievo adesso chiedono l'accesso UNA VOLTA per postazione e
// tengono la sessione (si rinnova da sola finche' viene usata).
// ⚠ La chiave anon qui sopra invece e' PUBBLICA PER PROGETTO e va bene che
// ci sia: da sola non apre niente. Verificato il 22 set — senza sessione
// ogni tabella risponde `[]`, perche' le policy sono `TO authenticated`.
// Il giorno che si scrivesse una policy `TO anon`, questa riga diventa falsa.

// ─── Client globale ───
// Le pagine usano direttamente `sb`. Viene (ri)assegnato qui dentro.
let sb = null;

// Storage key della pagina corrente (impostata da creaClientSupabase).
let _sbStorageKey = 'sb-cablotec-auth';

// Lock no-op: il bug di supabase-js v2 nasce dal lock interno per il refresh
// del token che, dopo un freeze della tab, non viene mai rilasciato.
// Disattivandolo, eventuali refresh concorrenti sono comunque innocui
// (il refresh token è valido finché non viene consumato).
const SB_NOOP_LOCK = (_name, _acquireTimeout, fn) => fn();

// Esegue una promise di sb.auth.* con un timeout duro.
// Se scade, rifiuta con Error('auth timeout') invece di restare appesa.
function conTimeoutAuth(promise, ms = 5000) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, rej) => setTimeout(() => rej(new Error('auth timeout')), ms))
  ]);
}

// ─── Creazione client ───
// storageKey: chiave localStorage dedicata alla app (così app diverse sullo
// stesso dispositivo non si calpestano la sessione a vicenda).
function creaClientSupabase(storageKey) {
  if (storageKey) _sbStorageKey = storageKey;
  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: _sbStorageKey,
      lock: SB_NOOP_LOCK,
    },
  });
  return sb;
}

// ─── Hook di riconnessione ───
// La pagina registra qui cosa va riavviato dopo una ricreazione del client
// (tipicamente le sottoscrizioni realtime). Più hook ammessi.
const _hookRiconnessione = [];
function onRiconnessione(fn) { if (typeof fn === 'function') _hookRiconnessione.push(fn); }

// ─── PEZZO A: ricrea il client Supabase da zero ───
// Conserva la sessione di login (token) e la reinstalla nel nuovo client.
let _ricreazioneInCorso = null; // promise condivisa per evitare ricreazioni doppie

async function ricreaConnessione() {
  if (_ricreazioneInCorso) return _ricreazioneInCorso;

  _ricreazioneInCorso = (async () => {
    try {
      // 1. Recupera la sessione corrente dal client vecchio (prima che muoia).
      //    Timeout duro: se il client vecchio è già bloccato, NON aspettare per sempre.
      let sessioneSalvata = null;
      try {
        const { data } = await conTimeoutAuth(sb.auth.getSession(), 3000);
        sessioneSalvata = data?.session || null;
      } catch (e) { /* il client vecchio è già morto o appeso: pazienza */ }

      // Fallback: recupera la sessione dal localStorage (persistSession la salva lì).
      if (!sessioneSalvata) {
        try {
          const raw = localStorage.getItem(_sbStorageKey);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed?.access_token && parsed?.refresh_token) {
              sessioneSalvata = parsed;
            } else if (parsed?.currentSession?.access_token) {
              sessioneSalvata = parsed.currentSession;
            }
          }
        } catch (e) {}
      }

      // 2. Chiudi il realtime del client vecchio (niente connessioni zombie).
      try { await sb.removeAllChannels(); } catch (e) {}

      // 2b. Ferma i timer di auto-refresh interni del client vecchio
      //     (evita il warning "Multiple GoTrueClient instances detected").
      try {
        if (typeof sb?.auth?.stopAutoRefresh === 'function') {
          await sb.auth.stopAutoRefresh();
        }
      } catch (e) {}
      sb = null;

      // 3. Crea un client NUOVO con lock no-op (cura del bug).
      creaClientSupabase();

      // 4. Reinstalla la sessione di login sul nuovo client (con timeout).
      if (sessioneSalvata) {
        try {
          await conTimeoutAuth(sb.auth.setSession({
            access_token: sessioneSalvata.access_token,
            refresh_token: sessioneSalvata.refresh_token,
          }), 5000);
        } catch (e) {
          console.warn('[recovery] impossibile ripristinare sessione:', e?.message || e);
        }
      }

      // 5. Avvisa la pagina: riavvii ciò che le serve (realtime ecc.).
      for (const fn of _hookRiconnessione) {
        try { fn(); } catch (e) {}
      }

      console.log('[recovery] connessione ricreata');
    } finally {
      _ricreazioneInCorso = null;
    }
  })();

  return _ricreazioneInCorso;
}

// ─── PEZZO B: esegue un'operazione con timeout + retry automatico ───
// fn: funzione che RITORNA la promise/query (es. () => sb.from(...).insert(...)).
//     Deve essere una funzione, non la query già avviata: al retry va rifatta.
// Ritorna { data, error }. error._timeout=true se ha fallito anche dopo il retry.
async function eseguiConRetry(fn, opts) {
  const TIMEOUT = (opts && opts.timeout) || 10000;
  const etichetta = (opts && opts.label) || 'operazione';

  function conTimeout(promise) {
    return new Promise((resolve) => {
      let fatto = false;
      const t = setTimeout(() => {
        if (!fatto) { fatto = true; resolve({ __timeout: true }); }
      }, TIMEOUT);
      Promise.resolve(promise).then(
        (res) => { if (!fatto) { fatto = true; clearTimeout(t); resolve(res); } },
        (err) => { if (!fatto) { fatto = true; clearTimeout(t); resolve({ error: { message: err?.message || String(err) } }); } }
      );
    });
  }

  // Tentativo 1
  let res = await conTimeout(fn());
  if (!res || !res.__timeout) return res;

  // Timeout → la connessione è probabilmente morta. Ricreala e riprova.
  console.warn('[recovery] timeout su', etichetta, '— ricreo la connessione e riprovo');
  await ricreaConnessione();

  // Tentativo 2 (sulla connessione fresca)
  res = await conTimeout(fn());
  if (!res || !res.__timeout) return res;

  return { data: null, error: {
    message: 'Connessione non disponibile. Controlla la rete e riprova.',
    _timeout: true,
  }};
}

// ─── Caricamento COMPLETO oltre il tetto di 1000 righe ───
// PostgREST restituisce max 1000 righe per richiesta: una select su una
// tabella cresciuta oltre PERDE SILENZIOSAMENTE le righe più vecchie.
// Questa helper pagina finché le pagine arrivano piene.
// costruisciQuery: funzione che RITORNA la query base (from/select/order/filtri),
// rifatta a ogni pagina. Ritorna { data, error } come una query normale.
// VELOCITA' (8 dic): la prima pagina da sola; se e' piena, le successive a gruppi
// di 5 IN PARALLELO (movimenti: 17 pagine = 5 attese invece di 17). Stesso
// risultato di prima: le pagine si accodano in ordine e ci si ferma alla prima
// non piena; quelle chieste oltre la fine tornano vuote (PostgREST: 200 e []).
async function fetchTutte(costruisciQuery) {
  const PAGINA = 1000, INSIEME = 5;
  const pagina = (n) => costruisciQuery().range(n * PAGINA, (n + 1) * PAGINA - 1);
  const out = [];
  const prima = await pagina(0);
  if (prima.error) return { data: null, error: prima.error };
  out.push(...(prima.data || []));
  if (!prima.data || prima.data.length < PAGINA) return { data: out, error: null };
  for (let n = 1; ; n += INSIEME) {
    const giro = await Promise.all(Array.from({ length: INSIEME }, (_, i) => pagina(n + i)));
    for (const { data, error } of giro) {
      if (error) return { data: null, error };
      out.push(...(data || []));
      if (!data || data.length < PAGINA) return { data: out, error: null };
    }
  }
}

// ─── Refresh preventivo: rinnova la sessione se scade entro 5 minuti ───
async function assicuraSessioneValida() {
  try {
    const { data } = await conTimeoutAuth(sb.auth.getSession(), 4000);
    const sess = data?.session;
    if (!sess) return;
    const expiresAt = (sess.expires_at || 0) * 1000;
    if (Date.now() > expiresAt - 5 * 60 * 1000) {
      await conTimeoutAuth(sb.auth.refreshSession(), 6000);
    }
  } catch (e) {
    console.warn('[sessione] refresh preventivo fallito:', e?.message || e);
    // Client probabilmente "morto": ricreazione preventiva così le
    // scritture successive non restano appese.
    if (e?.message === 'auth timeout') {
      ricreaConnessione().catch(() => {});
    }
  }
}

// Gli errori di accesso di Supabase arrivano in INGLESE: si traducono i
// quattro casi veri (credenziali, rete, troppi tentativi, account non
// confermato) e si lascia passare testuale quello che non si conosce —
// nasconderlo lascerebbe senza appiglio chi deve chiamare e descrivere.
// UNA per tutte le pagine (30 set): gestionale e prelievo ne avevano una
// copia a testa, il telefono una terza versione che conosceva solo la
// password sbagliata.
// ASSISTENTE AI (20 nov, Nico: "crea un tipo apposta, da aggiungere a interno
// ed esterno"). `utenti.assistente` = una scheda che NON e' una persona:
// l'account ai@ di Claude e dell'automazione DDT. Non e' un operatore: fuori
// da kiosk, telefono, prelievo, Gantt, assegnazioni, ferie. Regola UNA, qui,
// per tutte le pagine. Senza la colonna (migrazione) e' sempre falso.
function eAssistente(u) { return !!(u && u.assistente === true); }

function erroreAccessoInItaliano(err) {
  const t = String((err && err.message) || err || '').toLowerCase();
  if (t.includes('invalid login credentials')) return 'Indirizzo o password non corretti.';
  if (t.includes('email not confirmed')) return 'Account non ancora confermato.';
  if (t.includes('too many requests') || t.includes('rate limit')) {
    return 'Troppi tentativi. Aspetta un minuto e riprova.';
  }
  if (t.includes('failed to fetch') || t.includes('networkerror') || t.includes('load failed')) {
    return 'Nessuna connessione: controlla la rete e riprova.';
  }
  return (err && err.message) || 'Accesso non riuscito';
}

// IL TIPO DEI PRODOTTI (2 dic, righe di rivendita): Map CODICE MAIUSCOLO -> tipo_parte
// dell'anagrafica `materiali`, solo per i codici degli `articoli` passati. Blocchi da 80
// con `.in()` (codici con la virgola: niente filtro scritto a mano), in parallelo.
// Un blocco che fallisce lascia fuori i suoi codici: per loro nessuna rivendita (si
// comportano come prima). La regola che lo usa e' `eRigaRivendita` (domain/scheduling.js).
// ⚠⚠ ANAGRAFICA UNICA (7-8 dic 2026): in `articoli` ci sono TUTTI i codici, i prodotti
// sono quelli con `scheda_prodotto`. Una riga d'ordine di RIVENDITA (ACQ, C/L, MAC)
// punta al codice dell'anagrafica SENZA che diventi un prodotto: ogni pagina carica i
// prodotti e poi, con questa, i codici delle righe d'ordine che non lo sono.
// Restituisce l'elenco completo (prodotti + codici delle righe). `colonne` = la stessa
// select dei prodotti di quella pagina. Un blocco che fallisce lascia fuori i suoi codici.
async function conArticoliDelleRighe(articoli, operazioni, colonne) {
  const out = (articoli || []).slice();
  const noti = new Set(out.map(a => a && a.id));
  const ids = [...new Set((operazioni || []).map(o => o && o.articolo_id).filter(id => id && !noti.has(id)))];
  const blocchi = [];
  for (let i = 0; i < ids.length; i += 80)
    blocchi.push(sb.from('articoli').select(colonne || '*').in('id', ids.slice(i, i + 80)));
  (await Promise.all(blocchi.map(b => Promise.resolve(b).catch(() => ({ data: null })))))
    .forEach(r => (r && r.data || []).forEach(a => { if (!noti.has(a.id)) { noti.add(a.id); out.push(a); } }));
  return out;
}
// ⚠⚠ PRODOTTO = TIPO PRD (7 dic 2026, Nico: "una delle due!"). Un'etichetta sola: e' un
// nostro prodotto il codice col tipo PRD, da qualunque parte arrivi; la scheda prodotto
// (distinta, lavorazioni, fasi, prezzi) e' la parte che si compila quando serve.
// `scheda_prodotto` non decide piu' niente: vale solo per un codice ancora SENZA tipo
// (nato dagli ordini prima della regola), che conta come PRD finche' non lo si battezza.
function eProdottoPRD(a) {
  if (!a) return false;
  const t = String(a.tipo_parte || '').trim().toUpperCase();
  return t ? t === 'PRD' : a.scheda_prodotto !== false;
}
// Il filtro dei prodotti per le letture di `articoli` (PostgREST).
const FILTRO_PRODOTTI = 'tipo_parte.eq.PRD,scheda_prodotto.eq.true';

async function caricaTipiArticoli(articoli) {
  // Anagrafica unica (7 dic): il tipo e' sulla riga di `articoli`. Si chiede al database
  // solo per le righe lette senza la colonna `tipo_parte`.
  const out = new Map();
  const daChiedere = [];
  (articoli || []).forEach(a => {
    const c = String((a && a.codice) || '').trim(); if (!c) return;
    if ('tipo_parte' in a) { if (a.tipo_parte) out.set(c.toUpperCase(), a.tipo_parte); }
    else daChiedere.push(c);
  });
  const codici = [...new Set(daChiedere)];
  const blocchi = [];
  for (let i = 0; i < codici.length; i += 80)
    blocchi.push(sb.from('materiali').select('codice,tipo_parte').in('codice', codici.slice(i, i + 80)));
  (await Promise.all(blocchi.map(b => Promise.resolve(b).catch(() => ({ data: null })))))
    .forEach(r => (r && r.data || []).forEach(x => { if (x.tipo_parte) out.set(String(x.codice).trim().toUpperCase(), x.tipo_parte); }));
  return out;
}
