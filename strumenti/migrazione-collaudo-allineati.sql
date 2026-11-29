-- ── COLLAUDO: «✓ ALLINEATO» NEL DATABASE (29 nov 2026) ─────────────────
-- Nico: "possiamo trovare un sistema migliore di quelle X che vedo solo io?
-- una cosa definitiva che dice ok, siamo allineati".
-- Prima la ✕ del riquadro Collaudo (Specchio Alnus) salvava { codice: differenza }
-- nel localStorage del browser: un altro PC non la vedeva, e non diceva perche'.
--
-- Una riga = un codice la cui differenza fra gestionale e Alnus e' stata
-- controllata e accettata, CON IL MOTIVO. Vale finche' la differenza resta
-- quella segnata: se cambia, l'app rimette la riga fra quelle che non tornano
-- (mostrando "era allineato a …"). Una riga per codice: risegnarlo la sostituisce.

create table if not exists public.collaudo_allineati (
  codice       text primary key,                  -- maiuscolo, senza spazi ai lati
  differenza   numeric not null,                  -- gestionale − Alnus quando e' stato segnato
  motivo       text not null check (length(trim(motivo)) > 0),
  segnato_da   text default lower(coalesce(auth.jwt() ->> 'email', '')),
  segnato_nome text,
  segnato_il   timestamptz not null default now()
);

-- Le due serrature (vedi CLAUDE.md): GRANT e RLS. Niente `to anon`.
grant select, insert, update, delete on public.collaudo_allineati to authenticated;
grant select, insert, update, delete on public.collaudo_allineati to service_role;
revoke all on public.collaudo_allineati from anon;
alter table public.collaudo_allineati enable row level security;

-- Solo admin, per tutto: il collaudo sta nello Specchio, che e' degli admin.
drop policy if exists collaudo_allineati_admin on public.collaudo_allineati;
create policy collaudo_allineati_admin on public.collaudo_allineati
  for all to authenticated
  using (exists (select 1 from public.profili where id = auth.uid() and ruolo = 'admin'))
  with check (exists (select 1 from public.profili where id = auth.uid() and ruolo = 'admin'));

select 'COLLAUDO ALLINEATI PRONTO · righe: ' || count(*) as esito from public.collaudo_allineati;
