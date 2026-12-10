-- ═══════════════════════════════════════════════════════════════════
-- POSIZIONI DEI MEZZI (10 dic 2026) — tracker Teltonika FMC920
--
-- Nico: "abbiamo preso dei FMC920 da mettere sui mezzi. voglio integrarli
-- con anche una mappa". Giro dei dati:
--   FMC920 (SIM) → Traccar (container sul Proxmox in sede, porta 5027)
--   → Edge Function `posizioni-traccar` (strumenti/edge-posizioni-traccar.ts)
--   → tabella `posizioni_mezzi` → gestionale, area Mezzi → Mappa.
--
-- 1. `mezzi.imei`: il tracker montato su quel mezzo (unico).
-- 2. `posizioni_mezzi`: una riga per segnale. La scrive SOLO la Edge
--    Function (service_role); l'app legge e basta, e solo un admin.
-- 3. `posizioni_mezzi_ultime`: l'ultimo segnale di ogni tracker (anche
--    quelli non ancora assegnati a un mezzo: li mostra l'Anagrafica).
-- 4. Realtime sulla tabella: la mappa si muove da sola.
--
-- ⚠ Dal 30 ott le tabelle nuove nascono mute: i GRANT sono qui sotto.
--   Niente `anon`.
--
-- ⚠ 10 dic, dopo: la Mappa per ora la vede SOLO il super admin (Nico). La
--   policy di lettura qui sotto e' gia' quella; chi ha eseguito la prima
--   versione (con «ruolo = 'admin'») esegue il blocco in fondo.
-- ═══════════════════════════════════════════════════════════════════

-- 1. Il tracker del mezzo
alter table public.mezzi add column if not exists imei text;
create unique index if not exists mezzi_imei_uq on public.mezzi (imei) where imei is not null;

-- 2. Le posizioni (mezzo_id con lo stesso tipo di mezzi.id, qualunque sia)
do $$
declare t text;
begin
  select format_type(a.atttypid, a.atttypmod) into t
    from pg_attribute a
   where a.attrelid = 'public.mezzi'::regclass and a.attname = 'id';
  execute format($f$
    create table if not exists public.posizioni_mezzi (
      id           bigserial primary key,
      mezzo_id     %s references public.mezzi(id) on delete set null,
      imei         text not null,
      rilevata_il  timestamptz not null,           -- ora del GPS
      ricevuta_il  timestamptz not null default now(),
      lat          double precision not null,
      lon          double precision not null,
      velocita     real,                            -- km/h
      direzione    real,                            -- gradi, 0 = nord
      quota        real,                            -- m
      satelliti    smallint,
      accensione   boolean,                         -- quadro acceso
      movimento    boolean,
      km_totali    double precision,                -- contachilometri del tracker
      tensione     real,                            -- V della batteria del mezzo
      dati         jsonb,                           -- tutto il resto che manda Traccar
      unique (imei, rilevata_il)
    )$f$, t);
end $$;

create index if not exists posizioni_mezzi_mezzo_ora on public.posizioni_mezzi (mezzo_id, rilevata_il desc);
create index if not exists posizioni_mezzi_imei_ora  on public.posizioni_mezzi (imei, rilevata_il desc);

-- Permessi: l'app legge (e solo un admin, sotto), scrive solo la Edge Function.
revoke all on public.posizioni_mezzi from anon, authenticated;
grant select on public.posizioni_mezzi to authenticated;
grant select, insert, update, delete on public.posizioni_mezzi to service_role;
grant usage, select on sequence public.posizioni_mezzi_id_seq to service_role;

alter table public.posizioni_mezzi enable row level security;
drop policy if exists posizioni_mezzi_leggi on public.posizioni_mezzi;
create policy posizioni_mezzi_leggi on public.posizioni_mezzi
  for select to authenticated
  using (public.e_super_admin());

-- 3. L'ultimo segnale di ogni tracker (security_invoker: vale la RLS di sopra)
create or replace view public.posizioni_mezzi_ultime
with (security_invoker = true) as
select distinct on (imei) *
  from public.posizioni_mezzi
 order by imei, rilevata_il desc;
revoke all on public.posizioni_mezzi_ultime from anon, authenticated;
grant select on public.posizioni_mezzi_ultime to authenticated, service_role;

-- 4. Realtime
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'posizioni_mezzi') then
    alter publication supabase_realtime add table public.posizioni_mezzi;
  end if;
end $$;

-- ── VERIFICA (deve dare: colonna imei, tabella vuota, policy, realtime) ──
select
  (select count(*) from information_schema.columns where table_schema='public' and table_name='mezzi' and column_name='imei') as colonna_imei,
  (select count(*) from public.posizioni_mezzi) as posizioni,
  (select count(*) from pg_policies where tablename='posizioni_mezzi') as policy,
  (select count(*) from pg_publication_tables where pubname='supabase_realtime' and tablename='posizioni_mezzi') as realtime,
  has_table_privilege('anon', 'public.posizioni_mezzi', 'select') as anon_legge;

-- ── 10 dic, dopo: LETTURA SOLO AL SUPER ADMIN (per chi aveva la prima versione) ──
-- drop policy if exists posizioni_mezzi_leggi on public.posizioni_mezzi;
-- create policy posizioni_mezzi_leggi on public.posizioni_mezzi
--   for select to authenticated using (public.e_super_admin());

-- ── PER TORNARE INDIETRO ──
-- alter publication supabase_realtime drop table public.posizioni_mezzi;
-- drop view if exists public.posizioni_mezzi_ultime;
-- drop table if exists public.posizioni_mezzi;
-- drop index if exists public.mezzi_imei_uq;
-- alter table public.mezzi drop column if exists imei;
