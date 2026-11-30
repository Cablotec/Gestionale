-- ── TESTATA DEI DDT NEL DATABASE (30 nov 2026) ─────────────────────────────
-- Nico: "sì, spostala nel database" (la testata: causale, aspetto, colli, pesi, resa,
-- trasporto a cura del, vettore, inizio trasporto, luogo di destinazione, annotazioni).
-- Prima stava nel localStorage del browser che stampava: da un altro PC la ristampa usciva
-- diversa. Un DDT emesso va ristampato uguale (la copia conservata = quella partita).
--
-- Una riga per DDT. `chiave` = la stessa che l'app usava nel browser:
--   ddt-cliente-<anno>-<numero>-<cliente_id>   DDT al cliente (spedizioni)
--   ddt-reso-<chiave del documento>            DDT in uscita / reso (movimenti)
--   ddt-testata-<invio_id>                     DDT al terzista (fac simile)
-- `testata` jsonb = quello che la finestra scrive ({ causale, aspetto, colli, pesoNetto,
-- peso, porto, cura, vettore, inizio, annotazioni, luogo }).

create table if not exists public.ddt_testate (
  chiave       text primary key,
  testata      jsonb not null default '{}'::jsonb,
  salvata_da   text default lower(coalesce(auth.jwt() ->> 'email', '')),
  salvata_il   timestamptz not null default now()
);

-- Le due serrature (vedi CLAUDE.md): GRANT e RLS. Niente `to anon`.
grant select, insert, update, delete on public.ddt_testate to authenticated;
grant select, insert, update, delete on public.ddt_testate to service_role;
revoke all on public.ddt_testate from anon;
alter table public.ddt_testate enable row level security;

-- Legge chiunque sia collegato (chi ristampa deve vedere la testata vera);
-- scrive solo un admin (i DDT li emettono gli admin).
drop policy if exists ddt_testate_leggi on public.ddt_testate;
create policy ddt_testate_leggi on public.ddt_testate
  for select to authenticated using (true);
drop policy if exists ddt_testate_admin on public.ddt_testate;
create policy ddt_testate_admin on public.ddt_testate
  for all to authenticated
  using (exists (select 1 from public.profili where id = auth.uid() and ruolo = 'admin'))
  with check (exists (select 1 from public.profili where id = auth.uid() and ruolo = 'admin'));

select 'TESTATE DDT PRONTE · righe: ' || count(*) as esito from public.ddt_testate;
