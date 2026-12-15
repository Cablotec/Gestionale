-- VIA IL FORNITORE ABITUALE DAL DATABASE (15 dic 2026, Nico: "puoi eliminare la colonna
-- se nessuno la usa piu'"). Dal `2026-12-15.02` il gestionale usa l'ULTIMO fornitore
-- (dall'ultimo OF d'acquisto) e non legge ne' scrive piu' `articoli.fornitore`.
-- Toglie: la colonna dalla vista `materiali`, la funzione `materiali_imposta_fornitore`,
-- la colonna `articoli.fornitore`. Resta `fornitore_id` (non e' il fornitore abituale).
-- Copia dei valori in `articoli_fornitore_abituale_archivio` (senza accesso da app).
-- Tutto in un blocco: se qualcosa si ferma, niente cambia.

-- PASSO 1 (solo lettura): le funzioni del database che nominano ancora il fornitore
-- dei materiali. Atteso: solo materiali_imposta_fornitore.
select p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.prosrc ~* 'materiali|articoli'
  and p.prosrc ~* '[^_a-z]fornitore[^_a-z]'
  and p.proname not like '%ordine%fornitore%';

-- PASSO 2: la modifica.
begin;

create table public.articoli_fornitore_abituale_archivio as
  select codice, fornitore from public.articoli where fornitore is not null;
revoke all on public.articoli_fornitore_abituale_archivio from anon, authenticated;

drop function if exists public.materiali_imposta_fornitore(text[], text, boolean);

-- La vista si rifa' senza la colonna (stessa definizione, stessi permessi).
drop view public.materiali;
create view public.materiali with (security_invoker = true) as
  select id, codice, descrizione, um, tipo_parte, fornitore_id, lead_giorni,
         scorta_minima, lotto_minimo, note, attivo, visto_il, created_at, updated_at
  from public.articoli;
revoke all on public.materiali from anon, authenticated;
grant select, insert, update on public.materiali to authenticated;
grant all on public.materiali to service_role;

alter table public.articoli drop column fornitore;

-- Controlli
do $$
declare n_art int; n_vista int; n_arch int;
begin
  select count(*) into n_art from public.articoli;
  select count(*) into n_vista from public.materiali;
  select count(*) into n_arch from public.articoli_fornitore_abituale_archivio;
  if n_art <> n_vista then raise exception 'vista % righe, articoli %', n_vista, n_art; end if;
  raise notice 'OK: % codici nella vista, % fornitori abituali archiviati', n_vista, n_arch;
end $$;

commit;

-- Per tornare indietro: add column fornitore text su articoli, update dall'archivio,
-- vista rifatta con ", fornitore" in fondo, funzione da migrazione-fornitore-abituale.sql.
