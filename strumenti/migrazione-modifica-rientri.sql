-- MODIFICA DI UN DDT DI RIENTRO DAL TERZISTA (1 dic 2026, Nico: "mi dai possibilita' di
-- sistemare/correggere i DDT in entrata anche dei terzisti").
--
-- Fino a oggi `rientri_terzista` si poteva solo creare ed eliminare (niente UPDATE: ne'
-- GRANT ne' policy). Ora un admin corregge data, numero del DDT del terzista, pezzi e
-- nota. La commessa e il terzista NON cambiano (sarebbe un altro rientro: si elimina e
-- si rifa'). Il rientro non muove la giacenza: correggerlo non tocca i movimenti.
-- Traccia: `modificato_il` / `modificato_da` (nome di chi corregge), scritti dall'app.
-- Rilanciabile.

alter table public.rientri_terzista
  add column if not exists modificato_il timestamptz,
  add column if not exists modificato_da text;

-- Solo le colonne correggibili (commessa e terzista restano fuori).
grant update (data, ddt_numero, pezzi, nota, modificato_il, modificato_da)
  on public.rientri_terzista to authenticated;

drop policy if exists rientri_terzista_modifica on public.rientri_terzista;
create policy rientri_terzista_modifica on public.rientri_terzista for update to authenticated
  using (exists (select 1 from profili where id = auth.uid() and ruolo = 'admin'))
  with check (exists (select 1 from profili where id = auth.uid() and ruolo = 'admin'));

select 'RIENTRI MODIFICABILI · colonne: '
  || (select count(*) from information_schema.columns
      where table_schema = 'public' and table_name = 'rientri_terzista' and column_name in ('modificato_il', 'modificato_da'))
  || ' · policy update: '
  || (select count(*) from pg_policies where tablename = 'rientri_terzista' and cmd = 'UPDATE') as esito;

-- ⚠ AGGIUNTA DEL 1 DIC (eseguita): la tabella aveva i privilegi predefiniti dello schema
-- (UPDATE su tutta la tabella ad authenticated, tutto ad anon fermato solo dall'RLS).
-- Il grant per colonne da solo non restringeva niente.
revoke update on public.rientri_terzista from anon, authenticated;
grant update (data, ddt_numero, pezzi, nota, modificato_il, modificato_da) on public.rientri_terzista to authenticated;
revoke all on public.rientri_terzista from anon;
