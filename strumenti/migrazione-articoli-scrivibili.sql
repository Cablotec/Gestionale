-- ARTICOLI: L'ANAGRAFICA `materiali` SI SCRIVE DAL GESTIONALE (2 dic 2026)
-- Nico: "procedi col nuovo articolo e il tipo". Da qui un admin crea un articolo
-- (codice, descrizione, UM, tipo, fornitore abituale) e cambia il tipo di uno esistente.
--
-- Prima c'era UNA policy `materiali_all` (ALL, authenticated, true): qualunque
-- collegato, kiosk compreso, poteva scrivere e cancellare l'anagrafica; e anon aveva
-- tutti i GRANT (fermato solo dall'RLS). Ora:
--   lettura      tutti i collegati
--   inserimento  solo admin
--   modifica     solo admin
--   cancellazione nessuno (un articolo si disattiva)
-- Il fornitore abituale lo cambia ancora chiunque: passa da
-- `materiali_imposta_fornitore`, security definer, che l'RLS non ferma.

drop policy if exists materiali_all on public.materiali;
drop policy if exists materiali_lettura on public.materiali;
drop policy if exists materiali_scrive on public.materiali;
drop policy if exists materiali_modifica on public.materiali;

create policy materiali_lettura on public.materiali
  for select to authenticated using (true);
create policy materiali_scrive on public.materiali
  for insert to authenticated
  with check (exists (select 1 from public.profili where id = auth.uid() and ruolo = 'admin'));
create policy materiali_modifica on public.materiali
  for update to authenticated
  using (exists (select 1 from public.profili where id = auth.uid() and ruolo = 'admin'))
  with check (exists (select 1 from public.profili where id = auth.uid() and ruolo = 'admin'));

revoke all on public.materiali from anon;
revoke delete, truncate on public.materiali from authenticated;

-- Verifica: 3 policy, anon senza privilegi, authenticated senza DELETE.
select policyname, cmd from pg_policies where tablename = 'materiali' order by policyname;
select grantee, string_agg(privilege_type, ', ' order by privilege_type) as privilegi
  from information_schema.role_table_grants
 where table_name = 'materiali' and grantee in ('anon', 'authenticated')
 group by grantee;
