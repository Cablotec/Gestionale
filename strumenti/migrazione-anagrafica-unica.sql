-- ═══════════════════════════════════════════════════════════════════
-- ANAGRAFICA UNICA (tappa 4, ponte del 7-8 dic 2026)
-- `articoli` diventa l'unica anagrafica: materiali + prodotti.
-- `materiali` resta come VISTA sulla tabella unica (stesse colonne),
-- cosi' le funzioni SQL e le letture dell'app continuano a funzionare.
-- `scheda_prodotto` = il codice ha la scheda prodotto (i 498 di oggi):
-- l'app carica come prodotti solo quelli.
-- Descrizione: nei codici che stavano in tutte e due vince il PRODOTTO
-- (Nico, 7 dic); se il prodotto non l'ha, quella dell'anagrafica.
-- Tornare indietro: le copie *_pre_unica e la tabella materiali_vecchia
-- restano (vedi in fondo).
-- Tutto in una transazione: se un passo fallisce non cambia niente.
-- ═══════════════════════════════════════════════════════════════════
begin;

-- 0. niente realtime durante il travaso (9.000 righe ai PC accesi)
alter publication supabase_realtime drop table public.articoli;

-- 1. copie di sicurezza
create table public.articoli_pre_unica as select * from public.articoli;
create table public.materiali_pre_unica as select * from public.materiali;
revoke all on public.articoli_pre_unica, public.materiali_pre_unica from anon, authenticated;

-- 2. le colonne dell'anagrafica nella tabella unica
alter table public.articoli
  add column um text,
  add column tipo_parte text,
  add column fornitore_id uuid,
  add column fornitore text,
  add column lead_giorni integer,
  add column scorta_minima numeric,
  add column lotto_minimo numeric,
  add column visto_il date,
  add column scheda_prodotto boolean not null default false;

update public.articoli set scheda_prodotto = true;

-- 3. i codici in tutte e due: dati dell'anagrafica, descrizione del prodotto
update public.articoli a set
  um = m.um, tipo_parte = m.tipo_parte, fornitore_id = m.fornitore_id,
  fornitore = m.fornitore, lead_giorni = m.lead_giorni,
  scorta_minima = m.scorta_minima, lotto_minimo = m.lotto_minimo,
  visto_il = m.visto_il,
  descrizione = coalesce(nullif(trim(a.descrizione), ''), m.descrizione),
  note = coalesce(nullif(trim(a.note), ''), m.note)
from public.materiali m
where m.codice = a.codice;

-- 4. i codici solo in anagrafica entrano con il loro id
insert into public.articoli (id, codice, descrizione, note, attivo, created_at, updated_at,
  um, tipo_parte, fornitore_id, fornitore, lead_giorni, scorta_minima, lotto_minimo, visto_il, scheda_prodotto)
select m.id, m.codice, m.descrizione, m.note, m.attivo, m.created_at, m.updated_at,
  m.um, m.tipo_parte, m.fornitore_id, m.fornitore, m.lead_giorni, m.scorta_minima, m.lotto_minimo, m.visto_il, false
from public.materiali m
where not exists (select 1 from public.articoli a where a.codice = m.codice);

-- 5. la vecchia tabella esce di scena, al suo posto la vista
drop trigger materiali_tipo_fisso on public.materiali;
alter table public.materiali rename to materiali_vecchia;
revoke all on public.materiali_vecchia from anon, authenticated;

create view public.materiali with (security_invoker = true) as
  select id, codice, descrizione, um, tipo_parte, fornitore_id, lead_giorni,
         scorta_minima, lotto_minimo, note, attivo, visto_il, created_at, updated_at, fornitore
  from public.articoli;

revoke all on public.materiali from anon, authenticated;
grant select, insert, update on public.materiali to authenticated;

-- 6. il tipo resta fisso, ora sulla tabella unica
create trigger articoli_tipo_fisso before update of tipo_parte on public.articoli
  for each row execute function public.materiali_tipo_fisso();

-- 7. anon non vede ne' scrive l'anagrafica
revoke all on public.articoli from anon;

-- 8. controlli: se un numero non torna, tutto annullato
do $$
declare n_art int; n_prod int; n_vista int; n_mat int;
begin
  select count(*) into n_art from public.articoli;
  select count(*) into n_prod from public.articoli where scheda_prodotto;
  select count(*) into n_mat from public.materiali_vecchia;
  select count(*) into n_vista from public.materiali m
    where exists (select 1 from public.materiali_vecchia v where v.codice = m.codice);
  if n_prod <> (select count(*) from public.articoli_pre_unica) then
    raise exception 'prodotti: % invece di %', n_prod, (select count(*) from public.articoli_pre_unica);
  end if;
  if n_vista <> n_mat then
    raise exception 'anagrafica: % codici nella vista invece di %', n_vista, n_mat;
  end if;
  if exists (select 1 from public.materiali_vecchia v join public.materiali m on m.codice = v.codice
             where m.tipo_parte is distinct from v.tipo_parte or m.um is distinct from v.um
                or m.fornitore is distinct from v.fornitore) then
    raise exception 'tipo, UM o fornitore cambiati nel travaso';
  end if;
  raise notice 'ok: % codici nella tabella unica, % con scheda prodotto', n_art, n_prod;
end $$;

alter publication supabase_realtime add table public.articoli;

commit;

select count(*) as codici, count(*) filter (where scheda_prodotto) as prodotti,
       (select count(*) from public.materiali) as nella_vista
from public.articoli;

-- ── PER TORNARE INDIETRO (solo se serve) ───────────────────────────
-- begin;
-- drop view public.materiali;
-- drop trigger articoli_tipo_fisso on public.articoli;
-- alter table public.materiali_vecchia rename to materiali;
-- create trigger materiali_tipo_fisso before update of tipo_parte on public.materiali
--   for each row execute function public.materiali_tipo_fisso();
-- grant select, insert, update on public.materiali to authenticated;
-- delete from public.articoli where not scheda_prodotto;
-- alter table public.articoli drop column um, drop column tipo_parte, drop column fornitore_id,
--   drop column fornitore, drop column lead_giorni, drop column scorta_minima,
--   drop column lotto_minimo, drop column visto_il, drop column scheda_prodotto;
-- update public.articoli a set descrizione = p.descrizione, note = p.note
--   from public.articoli_pre_unica p where p.id = a.id;
-- commit;
