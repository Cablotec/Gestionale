// CARTELLE DI RETE: SCRIVERE UN FILE NELLA CARTELLA DELL'AZIENDA (3 dic 2026)
// Nico: la conferma d'ordine del fornitore, trascinata sull'OF, va "nella
// cartella di rete collegata" (quella che si chiama come la P.IVA, dentro la
// principale \\SRV02\Dati\GESTIONALE = Z:\GESTIONALE).
//
// Il browser non puo' scrivere su un percorso: serve la File System Access API
// (Chrome / Edge / Brave su PC). La CARTELLA PRINCIPALE si sceglie UNA volta
// per PC/browser dalla ⚙ accanto al nome; il browser da' una "maniglia" che si
// conserva in IndexedDB (stesso database della modalita' integrata tolta il
// 27 nov: chi l'aveva scelta allora la ritrova).
// Niente DOM e niente Supabase qui: solo l'accesso alle cartelle. I file NON
// passano da Supabase.

const CARTELLE_DB = 'cablotec-cartelle';
const CARTELLE_STORE = 'maniglie';
const CARTELLE_CHIAVE_RADICE = 'radice';

function cartelleSupportate() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

function _cartelleIdb(modo, fn) {
  return new Promise((ok, ko) => {
    const req = indexedDB.open(CARTELLE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(CARTELLE_STORE);
    req.onerror = () => ko(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(CARTELLE_STORE, modo);
      const r = fn(tx.objectStore(CARTELLE_STORE));
      tx.oncomplete = () => { db.close(); ok(r && 'result' in r ? r.result : undefined); };
      tx.onerror = () => { db.close(); ko(tx.error); };
    };
  });
}

// La cartella principale salvata su questo PC, o null.
async function cartellaRadice() {
  try { return (await _cartelleIdb('readonly', s => s.get(CARTELLE_CHIAVE_RADICE))) || null; }
  catch (_) { return null; }
}

// Fa scegliere la principale (serve un clic dell'utente) e la ricorda.
async function cartellaRadiceScegli() {
  const h = await window.showDirectoryPicker({ id: 'cablotec-radice', mode: 'readwrite' });
  await _cartelleIdb('readwrite', s => s.put(h, CARTELLE_CHIAVE_RADICE));
  return h;
}

// 'granted' | 'prompt' | 'denied'. Con `chiedi` mostra la richiesta del
// browser: funziona SOLO subito dopo un clic.
async function cartellaPermesso(h, chiedi) {
  if (!h || typeof h.queryPermission !== 'function') return 'granted';
  const o = { mode: 'readwrite' };
  let p = await h.queryPermission(o);
  if (p !== 'granted' && chiedi) p = await h.requestPermission(o);
  return p;
}

// Un nome valido per Windows (niente < > : " / \ | ? *, niente punti o spazi in fondo).
function cartellaNomeValido(nome) {
  return String(nome || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
}

// La sottocartella `nome` della principale (creata se manca e `crea`).
async function cartellaSotto(radice, nome, crea) {
  return radice.getDirectoryHandle(cartellaNomeValido(nome), { create: !!crea });
}

// Scrive `file` in `dir` col nome `nome` SENZA sovrascrivere: se c'e' gia'
// diventa "nome (2).ext", "nome (3).ext"... Restituisce il nome usato.
async function cartellaSalvaFile(dir, file, nome) {
  const esiste = async (n) => { try { await dir.getFileHandle(n); return true; } catch (_) { return false; } };
  const nome0 = cartellaNomeValido(nome || file.name) || 'file';
  const p = nome0.lastIndexOf('.');
  const base = p > 0 ? nome0.slice(0, p) : nome0, ext = p > 0 ? nome0.slice(p) : '';
  let n = nome0;
  for (let i = 2; await esiste(n); i++) n = base + ' (' + i + ')' + ext;
  const fh = await dir.getFileHandle(n, { create: true });
  const w = await fh.createWritable();
  try { await w.write(file); await w.close(); }
  catch (e) { try { await w.abort(); } catch (_) {} throw e; }
  return n;
}
