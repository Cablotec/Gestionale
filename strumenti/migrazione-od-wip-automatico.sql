-- OD: ALLA SPEDIZIONE IL MATERIALE PASSA IN WIP DA SOLO (3 dic 2026, Nico:
-- "gli OD al momento della spedizione facciano tutto in automatico"; sede corta: "va sotto zero").
--
-- Il DDT dagli ordini produce i pezzi OD non ancora prodotti (lotto "Prodotto alla spedizione (OD)").
-- Dal 30 nov il lotto scarica SOLO dal WIP della commessa (`mov_scarica_lotto`, "MANCA IN WIP").
-- Qui, per gli OD, subito prima del lotto: quello che manca nei posti della commessa passa
-- sede -> Reparto - WIP (trasferimento, documento REPARTO), anche se la sede va sotto zero.
-- Stessi codici e stesse quantita' di `mov_scarica_lotto` (C/L che Alnus non conosce + codici
-- di Alnus tranne MAC e _K, al netto di quanto Alnus ha gia' consumato: `consumo_commessa`).
-- Le commesse OC e il «+ Registra produzione» restano col blocco.

create or replace function public.od_porta_in_wip(p_op uuid, p_pezzi numeric, p_data date, p_ddt text)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_op    record;
  v_r     record;
  v_rep   uuid;
  v_doc   text;
  v_nota  text;
  v_chi   text := lower(coalesce(auth.jwt() ->> 'email', 'database'));
  v_serve numeric;
  v_nei   numeric;
  v_m     numeric;
  v_cn    numeric;
  v_ca    numeric;
  v_n     integer := 0;
begin
  if p_pezzi is null or p_pezzi <= 0 then return 0; end if;
  select id, numero_ordine, pos, quantita, riferimento_cliente, materiali
    into v_op from operazioni where id = p_op;
  if not found or jsonb_typeof(v_op.materiali) <> 'array' then return 0; end if;
  select id into v_rep from aziende where is_reparto limit 1;
  if v_rep is null then return 0; end if;
  v_doc  := coalesce(v_op.numero_ordine, '') || '/' || coalesce(v_op.pos::text, '');
  v_nota := 'In reparto · alla spedizione OD (DDT ' || coalesce(nullif(trim(p_ddt), ''), '?') || ')';
  for v_r in
    select trim(r->>'codice') as cod, r->>'descrizione' as descr, r->>'um' as um,
           coalesce(nullif(r->>'qta_pz', '')::numeric,
                    (r->>'qta')::numeric / nullif(v_op.quantita, 0)) as qpz,
           codice_di_alnus(r->>'codice') as alnus, x.tp
    from jsonb_array_elements(v_op.materiali) r
    cross join lateral (select upper(trim(coalesce(nullif(trim(r->>'tipo'), ''),
        (select z.tipo_parte from mancanti z where upper(trim(z.codice)) = upper(trim(r->>'codice')) and z.tipo_parte is not null limit 1),
        (select m.tipo_parte from materiali m where trim(m.codice) = trim(r->>'codice') limit 1), ''))) as tp) x
    where coalesce(trim(r->>'codice'), '') <> ''
      and coalesce(nullif(r->>'qta_pz', '')::numeric, (r->>'qta')::numeric) > 0
  loop
    -- Come `mov_scarica_lotto`: C/L nostri, oppure codici di Alnus non MAC e non _K.
    if v_r.alnus then
      continue when v_r.tp = 'MAC' or v_r.cod ~* '_K[A-Z]?$';
      v_m := round((v_r.qpz * p_pezzi)::numeric, 4);
      continue when v_m is null or v_m <= 0;
      select n, a into v_cn, v_ca from consumo_commessa(p_op, v_r.cod);
      v_serve := greatest(v_cn + v_m, v_ca) - greatest(v_cn, v_ca);
    else
      continue when v_r.tp <> 'C/L';
      v_serve := round((v_r.qpz * p_pezzi)::numeric, 4);
    end if;
    continue when v_serve is null or v_serve <= 0;
    select coalesce(sum(s), 0) into v_nei from (
      select sum(qta) as s from movimenti_magazzino
       where operazione_id = p_op and upper(trim(codice)) = upper(v_r.cod)
         and presso_id is not null and not fuori_giacenza
       group by presso_id having sum(qta) > 0) t;
    v_m := round(v_serve - v_nei, 4);
    continue when v_m <= 0.0005;
    insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
      documento_tipo, documento_numero, documento_data, documento_pos,
      ordine_rif, note, presso_id, operazione_id, creato_da)
    values
      (p_data, 'trasferimento', v_r.cod, v_r.descr, -v_m, v_r.um, 'REPARTO', v_doc,
       p_data, v_r.cod, v_op.riferimento_cliente, v_nota, null, p_op, v_chi),
      (p_data, 'trasferimento', v_r.cod, v_r.descr, v_m, v_r.um, 'REPARTO', v_doc,
       p_data, v_r.cod, v_op.riferimento_cliente, v_nota, v_rep, p_op, v_chi);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $function$;

revoke all on function public.od_porta_in_wip(uuid, numeric, date, text) from public, anon, authenticated;

-- Le due funzioni del DDT al cliente la chiamano subito prima del lotto OD.
-- Si inserisce una riga davanti a `insert into consegne_commessa` (una sola volta in ciascuna);
-- `create or replace` tiene i permessi.
do $$
declare
  d text;
  n int;
begin
  d := pg_get_functiondef('public.ddt_uscita_da_ordini'::regproc);
  if position('od_porta_in_wip' in d) = 0 then
    n := (length(d) - length(replace(d, 'insert into consegne_commessa', ''))) / length('insert into consegne_commessa');
    if n <> 1 then raise exception 'ddt_uscita_da_ordini: attese 1 insert del lotto, trovate %', n; end if;
    d := replace(d, 'insert into consegne_commessa',
      'perform od_porta_in_wip(o.id, v_lotto, p_data, v_num);' || chr(10) || '        insert into consegne_commessa');
    execute d;
  end if;
  d := pg_get_functiondef('public.ddt_cliente_modifica'::regproc);
  if position('od_porta_in_wip' in d) = 0 then
    n := (length(d) - length(replace(d, 'insert into consegne_commessa', ''))) / length('insert into consegne_commessa');
    if n <> 1 then raise exception 'ddt_cliente_modifica: attese 1 insert del lotto, trovate %', n; end if;
    d := replace(d, 'insert into consegne_commessa',
      'perform od_porta_in_wip(o.id, v_lotto, v_s0.data, v_num);' || chr(10) || '            insert into consegne_commessa');
    execute d;
  end if;
end $$;

-- Verifica: le due funzioni chiamano od_porta_in_wip, permessi della nuova solo postgres/service_role.
select p.proname, position('od_porta_in_wip' in pg_get_functiondef(p.oid)) > 0 as chiama
  from pg_proc p where p.proname in ('ddt_uscita_da_ordini', 'ddt_cliente_modifica');
