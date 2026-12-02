-- RIVENDITA: IL LOTTO NON CARICA UN PRODOTTO CHE NON COSTRUIAMO (2 dic 2026)
-- Nico, su 05 095 0605 (ACQ rivenduto una volta sulla 2026/OC/00494/0010): "rimane un
-- articolo ACQ che compriamo [...] dovra' essere scalato dalla giacenza perche' venduto
-- tramite un DDT".
-- Prima: il lotto caricava SEMPRE il prodotto della commessa (+5) e la spedizione lo
-- scaricava (-5): su un codice comprato e rivenduto la giacenza non scendeva mai.
-- Ora: se il codice del prodotto in anagrafica e' ACQ, C/L o MAC il lotto non carica
-- niente, e la spedizione scala i pezzi veri dallo scaffale. PRD o senza tipo: come prima.
-- Coerente anche su annullo e modifica del lotto: il tipo non cambia dal gestionale
-- (trigger materiali_tipo_fisso), quindi carico e storno vedono lo stesso tipo.
-- Stessa firma e stessi permessi (create or replace li tiene); il revoke in fondo e' una cintura.

create or replace function public.mov_carica_prodotto(p_lotto uuid, p_operazione uuid, p_data date, p_pezzi numeric,
  p_tipo text, p_nota text, p_quando timestamp with time zone default now(), p_chi text default null::text)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_op record;
  v_tp text;
begin
  if coalesce(p_pezzi, 0) = 0 then return 0; end if;
  select o.numero_ordine, o.pos, a.codice, a.descrizione into v_op
    from operazioni o join articoli a on a.id = o.articolo_id where o.id = p_operazione;
  if v_op.codice is null or trim(v_op.codice) = '' then return 0; end if;
  -- Un codice che compriamo (o del cliente, o di consumo) non si produce: niente carico.
  select upper(trim(m.tipo_parte)) into v_tp from materiali m where trim(m.codice) = trim(v_op.codice) limit 1;
  if v_tp in ('ACQ', 'C/L', 'MAC') then return 0; end if;
  insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
    documento_tipo, documento_numero, documento_data, documento_pos,
    note, lotto_id, operazione_id, creato_da, creato_il)
  values (p_data, p_tipo, trim(v_op.codice), v_op.descrizione, p_pezzi, 'PZ',
    'PRODUZIONE', coalesce(v_op.numero_ordine, '') || '/' || coalesce(v_op.pos, ''), p_data, trim(v_op.codice),
    p_nota, p_lotto, p_operazione,
    coalesce(p_chi, lower(coalesce(auth.jwt() ->> 'email', 'database'))), p_quando);
  return 1;
end $function$;

revoke all on function public.mov_carica_prodotto(uuid, uuid, date, numeric, text, text, timestamp with time zone, text)
  from public, anon, authenticated;

-- Verifica: la funzione salta i tipi comprati; permessi solo postgres e service_role.
select pg_get_functiondef('public.mov_carica_prodotto'::regproc) ~ 'ACQ' as salta_acq,
  (select string_agg(grantee, ', ') from information_schema.routine_privileges
    where routine_name = 'mov_carica_prodotto' and privilege_type = 'EXECUTE') as chi_la_esegue;
