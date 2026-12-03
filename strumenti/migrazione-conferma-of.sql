-- ── CONFERMA D'ORDINE DEL FORNITORE (3 dic 2026) ─────────────────────────
-- Nico: "voglio trascinare pdf conferma d'ordine su OF, colonna dove viene
-- segnalato se l'OF e' stato confermato"; il PDF va nella cartella di rete del
-- fornitore (lo scrive il browser, NON passa da qui). Qui solo il segno:
-- quando, chi, e il nome del file salvato nella cartella.
-- Si scrive SOLO da questa funzione (admin), come crea/modifica/annulla.
-- Gli import da Alnus aggiornano solo le loro colonne: la conferma resta.

alter table ordini_fornitore add column if not exists confermato_il timestamptz;
alter table ordini_fornitore add column if not exists confermato_da text;
alter table ordini_fornitore add column if not exists conferma_file text;

create or replace function conferma_ordine_fornitore(p_id uuid, p_file text)
returns ordini_fornitore
language plpgsql security definer set search_path = public as $$
declare
  v_of ordini_fornitore;
  v_nome text;
begin
  if not exists (select 1 from profili where id = auth.uid() and ruolo = 'admin') then
    raise exception 'Solo un amministratore può segnare la conferma d''ordine';
  end if;
  select coalesce(nullif(trim(nome), ''), email) into v_nome from profili where id = auth.uid();
  update ordini_fornitore
     set confermato_il = now(), confermato_da = v_nome, conferma_file = nullif(trim(p_file), '')
   where id = p_id
  returning * into v_of;
  if v_of.id is null then raise exception 'Ordine non trovato'; end if;
  return v_of;
end $$;

revoke all on function conferma_ordine_fornitore(uuid, text) from public, anon;
grant execute on function conferma_ordine_fornitore(uuid, text) to authenticated;

select 'CONFERMA OF PRONTA · ordini: ' || count(*) || ' · colonne: '
  || (select count(*) from information_schema.columns where table_name = 'ordini_fornitore'
       and column_name in ('confermato_il', 'confermato_da', 'conferma_file')) as esito
  from ordini_fornitore;

-- ── TOGLI CONFERMA (3 dic 2026, Nico: "fai il togli conferma, ma dall'interno
-- dell'ordine quando lo apro"). Toglie solo il segno: il PDF resta nella cartella.
create or replace function togli_conferma_ordine_fornitore(p_id uuid)
returns ordini_fornitore
language plpgsql security definer set search_path = public as $$
declare
  v_of ordini_fornitore;
begin
  if not exists (select 1 from profili where id = auth.uid() and ruolo = 'admin') then
    raise exception 'Solo un amministratore può togliere la conferma d''ordine';
  end if;
  update ordini_fornitore
     set confermato_il = null, confermato_da = null, conferma_file = null
   where id = p_id
  returning * into v_of;
  if v_of.id is null then raise exception 'Ordine non trovato'; end if;
  return v_of;
end $$;

revoke all on function togli_conferma_ordine_fornitore(uuid) from public, anon;
grant execute on function togli_conferma_ordine_fornitore(uuid) to authenticated;
