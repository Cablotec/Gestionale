/* ═══════════════════════════════════════════════════════════════════
   STRUMENTI/BACKUP.JS — Copia locale di tutti i dati (Cablotec Gestionale)

   Perché esiste: il 7 ago 2026 una cancellazione per sbaglio in anagrafica
   ha scollegato 144 timbrature (238 h). Si è potuto rimettere a posto solo
   perché il giorno prima quei dati erano stati letti per un'altra ragione.
   È stata fortuna. Questo script la sostituisce con una copia fatta apposta.

   Cosa fa: legge OGNI tabella via REST (paginando oltre il tetto di 1000
   righe di PostgREST, come fetchTutte) e scrive un file JSON compresso
   (.json.gz, dal 7 dic 2026) per tabella dentro una cartella datata. Sola lettura: non scrive niente sul database.

   Uso:
     node strumenti/backup.js
     node strumenti/backup.js "D:/altro/percorso"

   Girato ogni notte da un'operazione pianificata (vedi in fondo a questo file
   il comando che l'ha creata). Tiene un log e ruota le cartelle vecchie.

   DOVE FINISCONO: fuori dal repo, in ..\backup-gestionale\AAAA-MM-GG_HHMM\
   Il repo è PUBBLICO: un backup dentro il repo pubblicherebbe i dati di
   tutta l'azienda. Il percorso predefinito sta fuori apposta, e c'è anche
   un .gitignore come seconda rete.

   Credenziali: account ai@ (admin) da PW.txt, fuori dal repo (vedi EMAIL_BACKUP).
   ═══════════════════════════════════════════════════════════════════ */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// TUTTE le tabelle di `public` (elenco del 7 dic 2026). Se ne aggiungi una al
// gestionale, aggiungila anche qui: la scoperta automatica non c'e' (l'elenco
// delle tabelle di PostgREST lo da' solo la chiave service_role).
// ⚠ Dal 13 ott al 7 dic 2026 qui c'erano solo le 24 tabelle di agosto: magazzino,
// ordini fornitore, DDT, specchio di Alnus NON finivano nel backup.
// Fuori di proposito: `materiali` (dal 7 dic e' una VISTA su `articoli`, sarebbe
// la stessa cosa due volte) e le copie ferme dentro il database (`_backup_*`,
// `*_pre_unica`, `materiali_vecchia`), che l'app non puo' leggere.
const TABELLE = [
  // persone e calendario
  'profili', 'utenti', 'assenze', 'tipi_assenza', 'chiusure_aziendali', 'eventi',
  'mezzi', 'prenotazioni', 'prenotazioni_utenti', 'consegne', 'attivita_extra',
  'impostazioni',
  // anagrafiche
  'aziende', 'articoli', 'codici_fornitore', 'produttori', 'tipi_lavorazione',
  // commesse e produzione
  'operazioni', 'operazioni_fasi', 'operazioni_addetti', 'operazioni_fornitori',
  'sessioni_lavoro', 'spedizioni', 'consegne_commessa', 'ore_esterne', 'mancanti',
  // magazzino, terzisti, documenti
  'movimenti_magazzino', 'invii_terzista', 'rientri_terzista', 'prelievi_magazzino',
  'ordini_fornitore', 'ddt_testate', 'ddt_ricevimenti', 'ddt_carrello',
  // specchio di Alnus e collaudo (leggibili solo da admin)
  'alnus_fotografie', 'alnus_giacenze', 'alnus_movimenti', 'alnus_of_righe',
  'collaudo_allineati',
  // riunioni (leggibili solo dai membri: con un account che non lo e' danno 0 righe)
  'riunioni', 'riunioni_azioni', 'riunioni_membri',
];

// ⚠⚠ L'ACCOUNT: ai@ (admin), NON quello del kiosk di core/db.js. Il kiosk e'
// un utente semplice e le tabelle riservate agli admin gli rispondono HTTP 200
// con ZERO righe, senza errore: un backup che sembra buono e non lo e'.
const EMAIL_BACKUP = 'ai@cablotec.local';

// ── Configurazione: indirizzo e chiave dal codice, PASSWORD da fuori ──
// ⚠ Dal 22 set 2026 la password NON sta piu' in `core/db.js`: quel file lo
// serve GitHub Pages a chiunque, quindi era pubblica. Indirizzo, chiave anon
// ed email restano li' (non sono credenziali), la password arriva da `PW.txt`
// accanto alla cartella del gestionale, fuori dal repo.
// ⚠ Se il backup smette di partire con "credenziali non leggibili", il file
// e' quello: non rimettere la password nel codice per farlo ripartire.
const { leggiCredenziali } = require('./credenziali');

function leggiConfig() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'core', 'db.js'), 'utf8');
  const prendi = (nome) => {
    const m = src.match(new RegExp(nome + '\\s*=\\s*["\']([^"\']+)["\']'));
    if (!m) throw new Error('non trovo ' + nome + ' in core/db.js');
    return m[1];
  };
  const email = EMAIL_BACKUP;
  const cred = leggiCredenziali(email, { radice: path.join(__dirname, '..') });
  return {
    url: prendi('SUPABASE_URL'),
    key: prendi('SUPABASE_ANON_KEY'),
    email,
    password: cred.password,
  };
}

async function login(cfg) {
  const r = await fetch(cfg.url + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: cfg.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cfg.email, password: cfg.password }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('login fallito: ' + JSON.stringify(j).slice(0, 200));
  return j.access_token;
}

// Paginata: PostgREST ne dà al massimo 1000 per volta e una select nuda su una
// tabella cresciuta oltre PERDE le righe in eccesso, in silenzio.
async function scaricaTabella(cfg, token, tabella) {
  const PAGINA = 1000;
  const righe = [];
  for (let da = 0; ; da += PAGINA) {
    const r = await fetch(cfg.url + '/rest/v1/' + tabella + '?select=*', {
      headers: {
        apikey: cfg.key,
        Authorization: 'Bearer ' + token,
        Range: da + '-' + (da + PAGINA - 1),
        'Range-Unit': 'items',
      },
    });
    if (!r.ok) {
      const t = await r.text();
      throw new Error('HTTP ' + r.status + ' ' + t.slice(0, 160));
    }
    const blocco = await r.json();
    righe.push(...blocco);
    if (blocco.length < PAGINA) break;
  }
  return righe;
}

const z = (n) => String(n).padStart(2, '0');

// ── Rotazione ──────────────────────────────────────────────────────────
// 2,4 MB a botta: una notte all'anno fa 875 MB e nessuno se ne accorge finché
// il disco è pieno. Si tengono TUTTI gli ultimi GIORNI_INTERI giorni, e delle
// cartelle più vecchie solo la PRIMA DI OGNI MESE. Così un errore scoperto
// dopo mesi ha comunque una fotografia da cui ripartire.
const GIORNI_INTERI = 45;
function ruota(radice) {
  const dirs = fs.readdirSync(radice, { withFileTypes: true })
    .filter(d => d.isDirectory() && /^\d{4}-\d{2}-\d{2}_\d{4}$/.test(d.name))
    .map(d => d.name).sort();
  const limite = new Date(Date.now() - GIORNI_INTERI * 86400000);
  const primaDelMese = new Set();
  dirs.forEach(n => { const m = n.slice(0, 7); if (!primaDelMese.has(m)) primaDelMese.add(m); });
  const tieniMese = new Map();
  dirs.forEach(n => { const m = n.slice(0, 7); if (!tieniMese.has(m)) tieniMese.set(m, n); });
  const tolte = [];
  dirs.forEach(n => {
    const giorno = new Date(n.slice(0, 4), Number(n.slice(5, 7)) - 1, Number(n.slice(8, 10)));
    if (giorno >= limite) return;                    // recente: si tiene
    if (tieniMese.get(n.slice(0, 7)) === n) return;  // prima del mese: si tiene
    fs.rmSync(path.join(radice, n), { recursive: true, force: true });
    tolte.push(n);
  });
  return tolte;
}

// Log unico, in coda: se una notte salta, lo si vede da qui invece di
// scoprirlo il giorno in cui il backup serviva.
function scriviLog(radice, riga) {
  try {
    fs.appendFileSync(path.join(radice, 'backup.log'),
      new Date().toISOString() + '  ' + riga + '\n');
  } catch (_) { /* il log non deve mai far fallire il backup */ }
}

async function main() {
  const cfg = leggiConfig();
  const d = new Date();
  const stampo = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}`;
  const radice = process.argv[2] || path.join(__dirname, '..', '..', 'backup-gestionale');
  const cartella = path.join(radice, stampo);
  fs.mkdirSync(cartella, { recursive: true });
  // Seconda rete: se un domani qualcuno sposta i backup dentro il repo, il
  // .gitignore evita che finiscano su GitHub. Il repo è pubblico.
  fs.writeFileSync(path.join(radice, '.gitignore'), '*\n');

  const token = await login(cfg);
  console.log('backup in ' + cartella + '\n');

  const riepilogo = { quando: d.toISOString(), tabelle: {}, errori: {} };
  let totRighe = 0;
  for (const t of TABELLE) {
    try {
      const righe = await scaricaTabella(cfg, token, t);
      // Compresso (7 dic): con magazzino e specchio di Alnus il backup e' passato da
      // ~7 a ~29 MB a notte. Si apre con 7-Zip, o in Node con zlib.gunzipSync.
      fs.writeFileSync(path.join(cartella, t + '.json.gz'), zlib.gzipSync(JSON.stringify(righe)));
      riepilogo.tabelle[t] = righe.length;
      totRighe += righe.length;
      console.log('  ' + String(righe.length).padStart(6) + '  ' + t);
    } catch (e) {
      // Una tabella che non esiste ancora (migrazione non fatta) non deve far
      // fallire tutto il backup: si annota e si va avanti.
      riepilogo.errori[t] = e.message;
      console.log('  ' + '   —'.padStart(6) + '  ' + t + '   (' + e.message.slice(0, 60) + ')');
    }
  }
  fs.writeFileSync(path.join(cartella, '_riepilogo.json'), JSON.stringify(riepilogo, null, 1));

  const nErr = Object.keys(riepilogo.errori).length;
  const nTab = Object.keys(riepilogo.tabelle).length;
  console.log('\n' + totRighe + ' righe in ' + nTab + ' tabelle'
    + (nErr ? '  ·  ' + nErr + ' tabelle non lette' : ''));

  // Guardia: un backup che scarica zero righe è un backup che non c'è. Meglio
  // accorgersene subito che il giorno in cui serve.
  if (totRighe === 0) {
    scriviLog(radice, 'FALLITO — zero righe scaricate');
    console.error('\n⚠ ZERO righe scaricate: il backup NON è valido.');
    process.exit(1);
  }

  const tolte = ruota(radice);
  if (tolte.length) console.log('rotazione: tolte ' + tolte.length + ' cartelle vecchie');
  scriviLog(radice, 'ok  ' + stampo + '  ' + totRighe + ' righe, ' + nTab + ' tabelle'
    + (nErr ? '  (' + nErr + ' non lette: ' + Object.keys(riepilogo.errori).join(', ') + ')' : '')
    + (tolte.length ? '  · ruotate ' + tolte.length : ''));
}

/* ── L'OPERAZIONE PIANIFICATA (creata il 7 ago 2026) ────────────────────
   Nome: "Backup Gestionale Cablotec" — ogni giorno alle 22:00.

   PERCORSI UNC, NON Z:  ← la cosa da non dimenticare.
   Z: è un drive MAPPATO su \\srv02\dati, e le lettere di unità sono legate
   alla sessione interattiva: un'operazione pianificata non le vede. Con "Z:"
   il backup notturno fallirebbe in silenzio, che è il modo peggiore.

   ⚠ IL PREZZO DEI PERCORSI UNC: `strumenti/package.json`. Prima di eseguire
   uno script Node risale le cartelle in cerca del package.json più vicino;
   partendo da UNC arriva fino a \\srv02\, cioè il server senza
   la condivisione: non è una cartella valida, e da Node 24.21 quell'errore
   non è più silenzioso — lo script non parte affatto (ERR_INVALID_PACKAGE_CONFIG).
   Quel file non serve a npm — npm qui non c'è — serve a fermare la risalita.
   Preso il 18 set passando a un PC con Node 24.21; col 24.14 non si vedeva.

   Gira come utente interattivo (LogonType Interactive): senza credenziali
   salvate è l'unico modo di raggiungere la condivisione di rete — un task
   "anche se l'utente non ha eseguito l'accesso" senza password (S4U) non ha
   accesso alla rete. Conseguenza accettata: se alle 22:00 il PC è spento o
   scollegato, il backup NON salta, parte alla prima occasione utile
   (-StartWhenAvailable).

   Ricrearla:
     $script = "\\srv02\dati\SOFTWARE\MegaAPP\Gestionale\strumenti\backup.js"
     $dest   = "\\srv02\dati\SOFTWARE\MegaAPP\backup-gestionale"
     $azione = New-ScheduledTaskAction -Execute "C:\Program Files\nodejs\node.exe" `
                 -Argument "`"$script`" `"$dest`"" `
                 -WorkingDirectory "\\srv02\dati\SOFTWARE\MegaAPP\Gestionale"
     $trigger = New-ScheduledTaskTrigger -Daily -At 22:00
     $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" `
                 -LogonType Interactive -RunLevel Limited
     $set = New-ScheduledTaskSettingsSet -StartWhenAvailable `
                 -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew
     Register-ScheduledTask -TaskName "Backup Gestionale Cablotec" `
                 -Action $azione -Trigger $trigger -Principal $principal -Settings $set

   Controllare che stia girando:
     Get-ScheduledTaskInfo -TaskName "Backup Gestionale Cablotec"   → LastTaskResult 0
     Get-Content "\\srv02\dati\SOFTWARE\MegaAPP\backup-gestionale\backup.log" -Tail 5
   ────────────────────────────────────────────────────────────────────── */

main().catch(e => {
  const radice = process.argv[2] || path.join(__dirname, '..', '..', 'backup-gestionale');
  try { scriviLog(radice, 'FALLITO — ' + (e.message || e)); } catch (_) {}
  console.error('\n⚠ backup fallito: ' + (e.message || e));
  process.exit(1);
});
