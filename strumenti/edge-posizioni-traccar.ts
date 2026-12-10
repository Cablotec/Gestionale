// ═══════════════════════════════════════════════════════════
// EDGE FUNCTION: posizioni-traccar
// Riceve le posizioni dei tracker FMC920 da Traccar e le scrive in
// `posizioni_mezzi` (10 dic 2026, strumenti/migrazione-posizioni-mezzi.sql).
//
// COPIA DI RIFERIMENTO: la funzione vera vive su Supabase (Edge Functions →
// posizioni-traccar) e si aggiorna da li' (incolla + Deploy).
//
// ⚠ Da impostare su Supabase:
//   - "Verify JWT" SPENTO per questa funzione: Traccar non ha una sessione
//     del gestionale. La porta la chiude la chiave qui sotto.
//   - Secret TRACCAR_CHIAVE (Edge Functions → Secrets): una stringa lunga a
//     caso, la stessa scritta in traccar.xml. Mai nel repo (pubblico).
//
// traccar.xml (sul container Traccar):
//   <entry key='forward.enable'>true</entry>
//   <entry key='forward.json'>true</entry>
//   <entry key='forward.url'>https://cuiakdyatsuhioyubpne.supabase.co/functions/v1/posizioni-traccar</entry>
//   <entry key='forward.header'>x-chiave: LA_CHIAVE</entry>
//   <entry key='forward.retry.enable'>true</entry>
//
// Traccar manda { position: {...}, device: {...} }; la velocita' e' in NODI.
// Un IMEI non assegnato a nessun mezzo si scrive lo stesso (mezzo_id null):
// l'Anagrafica dei mezzi lo mostra fra i «tracker non assegnati».
// ═══════════════════════════════════════════════════════════

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const NODI_IN_KMH = 1.852;

Deno.serve(async (req) => {
  if (req.method !== 'POST') return risposta({ errore: 'Solo POST' }, 405);

  // ── 1. La chiave ──
  const CHIAVE = Deno.env.get('TRACCAR_CHIAVE') || '';
  const data = req.headers.get('x-chiave') || new URL(req.url).searchParams.get('chiave') || '';
  if (!CHIAVE || data !== CHIAVE) return risposta({ errore: 'Chiave non valida' }, 401);

  // ── 2. Il messaggio di Traccar ──
  let corpo: any;
  try { corpo = await req.json(); } catch { return risposta({ errore: 'JSON non valido' }, 400); }
  const p = corpo?.position, d = corpo?.device;
  const imei = String(d?.uniqueId || '').trim();
  if (!p || !imei) return risposta({ errore: 'Manca position o device.uniqueId' }, 400);

  const lat = Number(p.latitude), lon = Number(p.longitude);
  // Punti senza fix (0,0) o dichiarati non validi: inutili sulla mappa.
  // Rispondo 200, altrimenti Traccar li riprova per sempre.
  if (!isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0) || p.valid === false) {
    return risposta({ ok: true, scartata: 'senza fix' });
  }

  const a = p.attributes || {};
  const num = (v: unknown) => (v == null || v === '' || !isFinite(Number(v)) ? null : Number(v));
  const bool = (v: unknown) => (v == null ? null : v === true || v === 1 || v === '1' || v === 'true');
  const metri = num(a.odometer) ?? num(a.totalDistance);

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const db = createClient(SUPABASE_URL, SERVICE_KEY);

  // ── 3. Di quale mezzo e' ──
  const { data: mezzo } = await db.from('mezzi').select('id').eq('imei', imei).maybeSingle();

  // ── 4. Scrittura (lo stesso punto rimandato due volte non raddoppia) ──
  const riga = {
    mezzo_id: mezzo?.id ?? null,
    imei,
    rilevata_il: p.fixTime || p.deviceTime || p.serverTime || new Date().toISOString(),
    lat, lon,
    velocita: num(p.speed) == null ? null : Math.round(Number(p.speed) * NODI_IN_KMH * 10) / 10,
    direzione: num(p.course),
    quota: num(p.altitude),
    satelliti: num(a.sat),
    accensione: bool(a.ignition),
    movimento: bool(a.motion),
    km_totali: metri == null ? null : Math.round(metri) / 1000,
    tensione: num(a.power),
    dati: { ...a, protocollo: p.protocol, evento: a.event ?? null, dispositivo: d?.name ?? null },
  };
  const { error } = await db.from('posizioni_mezzi')
    .upsert(riga, { onConflict: 'imei,rilevata_il', ignoreDuplicates: true });
  if (error) return risposta({ errore: error.message }, 500);   // 500 = Traccar riprova
  return risposta({ ok: true, mezzo: mezzo?.id ?? null });
});

function risposta(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
