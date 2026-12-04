-- ── CARRELLO DEL DDT (4 dic 2026) ──────────────────────────────────────────
-- Nico: "la produzione una volta prodotto vorrebbe andare a riempire questo carrello,
-- quando è a posto si parla con chi emette il DDT per spedirlo con quello caricato".
-- Dal gestionale (non dal kiosk).
--
-- Una riga per commessa: i pezzi che la produzione mette sulla prossima bolla del
-- cliente (il cliente e' quello della commessa: niente carrello da creare a mano).
-- Finche' sta qui non muove niente: ne' spedizioni, ne' lotti, ne' giacenza. Il
-- «＋ DDT in uscita» parte con queste righe spuntate; dopo l'emissione l'app toglie
-- dal carrello i pezzi spediti.

create table if not exists public.ddt_carrello (
  operazione_id uuid primary key references public.operazioni(id) on delete cascade,
  pezzi         integer not null check (pezzi > 0),
  note          text,
  aggiunto_da   text,
  aggiunto_il   timestamptz not null default now()
);

-- Le due serrature (vedi CLAUDE.md): GRANT e RLS. Niente `to anon`.
grant select, insert, update, delete on public.ddt_carrello to authenticated;
grant select, insert, update, delete on public.ddt_carrello to service_role;
revoke all on public.ddt_carrello from anon;
alter table public.ddt_carrello enable row level security;

-- Lo riempie la produzione (anche chi non e' admin) e lo svuota chi emette:
-- legge e scrive ogni collegato. Non muove niente: il controllo vero resta al DDT.
drop policy if exists ddt_carrello_tutti on public.ddt_carrello;
create policy ddt_carrello_tutti on public.ddt_carrello
  for all to authenticated using (true) with check (true);

select 'CARRELLO DDT PRONTO · righe: ' || count(*) as esito from public.ddt_carrello;
