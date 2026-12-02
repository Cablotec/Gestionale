-- RIGHE DI RIVENDITA NEL DDT DAGLI ORDINI (2 dic 2026)
-- Nico: "inserisco l'articolo, metto il prezzo a cui lo rivendo e mi scala dalla
-- disponibilita' quando emetto il DDT". Una riga d'ordine il cui articolo in anagrafica e'
-- ACQ, C/L o MAC non si produce: niente controllo dei pronti, niente lotto; si spedisce al
-- massimo quello che c'e' a magazzino (in sede, in conto), e la spedizione lo scarica
-- (trigger `spedizioni_scarico_prodotto`, come sempre). Stessa regola dell'app
-- (`eRigaRivendita` in domain/scheduling.js) e di `mov_carica_prodotto`.
-- Cambiano: ddt_uscita_da_ordini, ddt_cliente_modifica (stessi controlli),
-- mov_scarica_spedizione (UM dall'anagrafica invece di 'PZ' fisso). Due funzioni nuove di
-- servizio, eseguibili solo da postgres e service_role.

-- Il codice dell'articolo se la commessa e' una rivendita, altrimenti null.
create or replace function public.codice_rivendita(p_operazione uuid)
returns text
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select trim(a.codice)
    from operazioni o join articoli a on a.id = o.articolo_id
   where o.id = p_operazione
     and exists (select 1 from materiali m where trim(m.codice) = trim(a.codice)
                  and upper(trim(m.tipo_parte)) in ('ACQ', 'C/L', 'MAC'))
$$;

-- Pezzi a magazzino di un codice: in sede, in conto (come la giacenza dell'app).
create or replace function public.giacenza_sede(p_codice text)
returns numeric
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select coalesce(sum(qta), 0) from movimenti_magazzino
   where trim(codice) = trim(p_codice) and presso_id is null and not coalesce(fuori_giacenza, false)
$$;

revoke all on function public.codice_rivendita(uuid) from public, anon, authenticated;
revoke all on function public.giacenza_sede(text) from public, anon, authenticated;

create or replace function public.ddt_uscita_da_ordini(p_azienda uuid, p_numero text, p_data date, p_righe jsonb, p_codici jsonb default null::jsonb, p_nota text default null::text, p_causale text default 'Vendita'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_num    text := trim(coalesce(p_numero, ''));
  v_nota   text := nullif(trim(coalesce(p_nota, '')), '');
  v_cau    text := coalesce(nullif(trim(coalesce(p_causale, '')), ''), 'Vendita');
  v_nome   text;
  v_uid    uuid := auth.uid();
  r        jsonb;
  i        int := 0;
  n_lotti  int := 0;
  n_cod    int := 0;
  v_opid   uuid;
  v_pezzi  numeric;
  o        record;
  v_prod   numeric;
  v_sped   numeric;
  v_pronti numeric;
  v_lotto  numeric;
  v_eti    text;
  v_gia    text;
  v_matr   text[];
  v_riv    text;
  v_disp   numeric;
begin
  if not exists (select 1 from profili where id = v_uid and ruolo = 'admin') then
    raise exception 'Solo un amministratore puo'' registrare un DDT in uscita';
  end if;
  select nome into v_nome from aziende where id = p_azienda;
  if v_nome is null then raise exception 'Cliente non trovato in Aziende'; end if;
  if v_num = '' then raise exception 'Manca il numero del DDT'; end if;
  if p_data is null then raise exception 'Manca la data del DDT'; end if;
  if (p_righe is null or jsonb_typeof(p_righe) <> 'array' or jsonb_array_length(p_righe) = 0)
     and (p_codici is null or jsonb_typeof(p_codici) <> 'array' or jsonb_array_length(p_codici) = 0) then
    raise exception 'Il DDT non ha righe';
  end if;

  select coalesce(o2.numero_ordine, '') || '/' || coalesce(o2.pos, '') into v_gia
    from spedizioni s join operazioni o2 on o2.id = s.operazione_id
   where trim(s.ddt) = v_num and extract(year from s.data) = extract(year from p_data) limit 1;
  if v_gia is not null then
    raise exception 'Il DDT % del % e'' gia'' registrato (spedizione di %)', v_num, extract(year from p_data), v_gia;
  end if;
  if exists (select 1 from movimenti_magazzino where documento_tipo in ('RESO', 'USCITA') and documento_numero = v_num
             and extract(year from documento_data) = extract(year from p_data)) then
    raise exception 'Il DDT % del % e'' gia'' registrato fra i DDT in uscita', v_num, extract(year from p_data);
  end if;

  for r in select * from jsonb_array_elements(coalesce(p_righe, '[]'::jsonb)) loop
    i := i + 1;
    v_opid  := nullif(r->>'operazione_id', '')::uuid;
    v_pezzi := nullif(r->>'pezzi', '')::numeric;
    select * into o from operazioni where id = v_opid for update;
    if not found then raise exception 'Riga %: commessa non trovata', i; end if;
    v_eti := coalesce(o.numero_ordine, '') || '/' || coalesce(o.pos, '');
    if o.cliente_id is distinct from p_azienda then
      raise exception '%: la commessa non e'' di %', v_eti, v_nome;
    end if;
    if v_pezzi is null or v_pezzi <= 0 or v_pezzi <> trunc(v_pezzi) then
      raise exception '%: i pezzi devono essere interi e maggiori di zero', v_eti;
    end if;
    select coalesce(sum(quantita), 0) into v_prod from consegne_commessa where operazione_id = o.id;
    select coalesce(sum(quantita), 0) into v_sped from spedizioni where operazione_id = o.id;
    if v_pezzi > coalesce(o.quantita, 0) - v_sped then
      raise exception '%: da spedire % pz, non %', v_eti, greatest(coalesce(o.quantita, 0) - v_sped, 0), v_pezzi;
    end if;
    v_riv := codice_rivendita(o.id);
    if v_riv is not null then
      -- RIVENDITA: niente produzione, si spedisce da magazzino.
      v_disp := giacenza_sede(v_riv);
      if v_pezzi > v_disp then
        raise exception '%: a magazzino % pz di %, non %', v_eti, greatest(v_disp, 0), v_riv, v_pezzi;
      end if;
    else
      v_pronti := greatest(v_prod - v_sped, 0);
      v_lotto  := greatest(v_pezzi - v_pronti, 0);
      if v_lotto > 0 then
        if coalesce(o.numero_ordine, '') !~* '/OD/' then
          raise exception '%: pronti % pz, non %. Prima registra la produzione', v_eti, v_pronti, v_pezzi;
        end if;
        if v_lotto > coalesce(o.quantita, 0) - v_prod then
          raise exception '%: da produrre % pz, non %', v_eti, greatest(coalesce(o.quantita, 0) - v_prod, 0), v_lotto;
        end if;
        insert into consegne_commessa (operazione_id, data, quantita, ddt, nota, creato_da)
        values (o.id, p_data, v_lotto, 'DDT ' || v_num, 'Prodotto alla spedizione (OD)', v_uid);
        n_lotti := n_lotti + 1;
        v_prod := v_prod + v_lotto;
      end if;
    end if;
    select array_agg(m order by n) into v_matr
      from jsonb_array_elements_text(case when jsonb_typeof(r->'matricole') = 'array' then r->'matricole' else '[]'::jsonb end)
           with ordinality as t(m, n)
     where trim(m) <> '';
    insert into spedizioni (operazione_id, data, quantita, ddt, destinatario, note, creato_da, causale, matricole)
    values (o.id, p_data, v_pezzi, v_num, null, v_nota, v_uid, v_cau, v_matr);
    v_sped := v_sped + v_pezzi;
    if v_sped >= coalesce(o.quantita, 0) and coalesce(o.quantita, 0) > 0 then
      update operazioni set stato = 'spedita', consegnato_il = coalesce(consegnato_il, p_data) where id = o.id;
    elsif v_riv is null and v_prod >= coalesce(o.quantita, 0) and coalesce(o.quantita, 0) > 0 and o.stato in ('aperta', 'sospesa') then
      update operazioni set stato = 'completata' where id = o.id;
    end if;
  end loop;

  if p_codici is not null and jsonb_typeof(p_codici) = 'array' and jsonb_array_length(p_codici) > 0 then
    n_cod := mov_ddt_uscita(p_azienda, v_num, p_data, v_cau, p_codici, v_nota);
  end if;

  return jsonb_build_object('righe', i, 'lotti', n_lotti, 'codici', n_cod);
end $function$;

create or replace function public.ddt_cliente_modifica(p_azienda uuid, p_numero text, p_data date, p_righe jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_num    text := trim(coalesce(p_numero, ''));
  v_uid    uuid := auth.uid();
  v_nome   text;
  v_s0     record;
  v_ops    uuid[];
  v_opid   uuid;
  r        jsonb;
  o        record;
  v_eti    text;
  v_target numeric;
  v_qui    numeric;
  v_prod   numeric;
  v_sped   numeric;
  v_pronti numeric;
  v_lotto  numeric;
  v_matr   text[];
  v_haM    boolean;
  v_primo  uuid;
  v_fase   int;
  v_riv    text;
  v_disp   numeric;
  n_mod    int := 0;
  n_nuove  int := 0;
  n_tolte  int := 0;
  n_lotti  int := 0;
begin
  if not exists (select 1 from profili where id = v_uid and ruolo = 'admin') then
    raise exception 'Solo un amministratore puo'' modificare un DDT';
  end if;
  select nome into v_nome from aziende where id = p_azienda;
  if v_nome is null then raise exception 'Cliente non trovato in Aziende'; end if;
  if v_num = '' or p_data is null then raise exception 'Manca il numero o la data del DDT'; end if;
  if p_righe is null or jsonb_typeof(p_righe) <> 'array' then raise exception 'Righe non valide'; end if;
  select s.* into v_s0 from spedizioni s join operazioni op on op.id = s.operazione_id
   where trim(s.ddt) = v_num and extract(year from s.data) = extract(year from p_data)
     and op.cliente_id = p_azienda and coalesce(s.quantita, 0) > 0
   order by s.creato_il limit 1;
  if not found then raise exception 'DDT % del % a % non trovato', v_num, extract(year from p_data), v_nome; end if;
  select array_agg(distinct s.operazione_id) into v_ops from spedizioni s join operazioni op on op.id = s.operazione_id
   where trim(s.ddt) = v_num and extract(year from s.data) = extract(year from p_data)
     and op.cliente_id = p_azienda and coalesce(s.quantita, 0) > 0;
  if not exists (select 1 from jsonb_array_elements(p_righe) x where coalesce(nullif(x->>'pezzi', '')::numeric, 0) > 0) then
    raise exception 'Il DDT resterebbe senza righe: non si svuota da qui';
  end if;
  if (select count(*) from jsonb_array_elements(p_righe)) <>
     (select count(distinct x->>'operazione_id') from jsonb_array_elements(p_righe) x) then
    raise exception 'Una commessa compare due volte';
  end if;
  for v_opid in select unnest(v_ops) loop
    if not exists (select 1 from jsonb_array_elements(p_righe) x where (x->>'operazione_id')::uuid = v_opid) then
      p_righe := p_righe || jsonb_build_array(jsonb_build_object('operazione_id', v_opid, 'pezzi', 0));
    end if;
  end loop;
  for v_fase in 1..2 loop
    for r in select * from jsonb_array_elements(p_righe) loop
      v_opid   := nullif(r->>'operazione_id', '')::uuid;
      v_target := coalesce(nullif(r->>'pezzi', '')::numeric, 0);
      select * into o from operazioni where id = v_opid for update;
      if not found then raise exception 'Commessa non trovata'; end if;
      v_eti := coalesce(o.numero_ordine, '') || '/' || coalesce(o.pos, '');
      if o.cliente_id is distinct from p_azienda then raise exception '%: la commessa non e'' di %', v_eti, v_nome; end if;
      if v_target < 0 or v_target <> trunc(v_target) then raise exception '%: i pezzi devono essere interi', v_eti; end if;
      select coalesce(sum(quantita), 0) into v_qui from spedizioni
       where operazione_id = o.id and trim(ddt) = v_num and extract(year from data) = extract(year from p_data);
      continue when v_target = v_qui and not (r ? 'matricole');
      continue when (v_fase = 1 and v_target >= v_qui) or (v_fase = 2 and v_target <= v_qui and not (v_target = v_qui and r ? 'matricole'));
      v_haM := r ? 'matricole';
      if v_haM then
        select array_agg(m order by n) into v_matr
          from jsonb_array_elements_text(case when jsonb_typeof(r->'matricole') = 'array' then r->'matricole' else '[]'::jsonb end)
               with ordinality as t(m, n) where trim(m) <> '';
      end if;
      v_riv := codice_rivendita(o.id);
      if v_target > v_qui then
        select coalesce(sum(quantita), 0) into v_prod from consegne_commessa where operazione_id = o.id;
        select coalesce(sum(quantita), 0) - v_qui into v_sped from spedizioni where operazione_id = o.id;
        if v_target > coalesce(o.quantita, 0) - v_sped then
          raise exception '%: da spedire % pz, non %', v_eti, greatest(coalesce(o.quantita, 0) - v_sped, 0), v_target;
        end if;
        if v_riv is not null then
          -- RIVENDITA: i pezzi in piu' devono esserci a magazzino.
          v_disp := giacenza_sede(v_riv);
          if v_target - v_qui > v_disp then
            raise exception '%: a magazzino % pz di %, ne servono % in piu''', v_eti, greatest(v_disp, 0), v_riv, v_target - v_qui;
          end if;
        else
          v_pronti := greatest(v_prod - v_sped, 0);
          v_lotto  := greatest(v_target - v_pronti, 0);
          if v_lotto > 0 then
            if coalesce(o.numero_ordine, '') !~* '/OD/' then
              raise exception '%: pronti % pz, non %. Prima registra la produzione', v_eti, v_pronti, v_target;
            end if;
            insert into consegne_commessa (operazione_id, data, quantita, ddt, nota, creato_da)
            values (o.id, v_s0.data, v_lotto, 'DDT ' || v_num, 'Prodotto alla spedizione (OD)', v_uid);
            n_lotti := n_lotti + 1;
          end if;
        end if;
      end if;
      select id into v_primo from spedizioni
       where operazione_id = o.id and trim(ddt) = v_num and extract(year from data) = extract(year from p_data)
       order by creato_il limit 1;
      if v_target = 0 then
        delete from spedizioni where operazione_id = o.id and trim(ddt) = v_num and extract(year from data) = extract(year from p_data);
        n_tolte := n_tolte + 1;
      elsif v_primo is null then
        insert into spedizioni (operazione_id, data, quantita, ddt, destinatario, note, creato_da, causale, matricole)
        values (o.id, v_s0.data, v_target, v_s0.ddt, v_s0.destinatario, v_s0.note, v_uid, v_s0.causale, case when v_haM then v_matr end);
        n_nuove := n_nuove + 1;
      else
        delete from spedizioni where operazione_id = o.id and trim(ddt) = v_num
          and extract(year from data) = extract(year from p_data) and id <> v_primo;
        update spedizioni set quantita = v_target, matricole = case when v_haM then v_matr else matricole end
         where id = v_primo;
        n_mod := n_mod + 1;
      end if;
      select coalesce(sum(quantita), 0) into v_prod from consegne_commessa where operazione_id = o.id;
      select coalesce(sum(quantita), 0) into v_sped from spedizioni where operazione_id = o.id;
      if coalesce(o.quantita, 0) > 0 and v_sped >= o.quantita then
        update operazioni set stato = 'spedita', consegnato_il = coalesce(consegnato_il, v_s0.data) where id = o.id;
      elsif o.stato = 'spedita' then
        update operazioni set stato = case when v_riv is null and coalesce(o.quantita, 0) > 0 and v_prod >= o.quantita then 'completata' else 'aperta' end,
               consegnato_il = null where id = o.id;
      elsif v_riv is null and coalesce(o.quantita, 0) > 0 and v_prod >= o.quantita and o.stato in ('aperta', 'sospesa') then
        update operazioni set stato = 'completata' where id = o.id;
      end if;
    end loop;
  end loop;
  return jsonb_build_object('modificate', n_mod, 'nuove', n_nuove, 'tolte', n_tolte, 'lotti', n_lotti);
end $function$;

create or replace function public.mov_scarica_spedizione(p_sped uuid, p_operazione uuid, p_data date, p_ddt text, p_pezzi numeric, p_nota text, p_quando timestamp with time zone default now(), p_chi text default null::text)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_op   record;
  v_gia  numeric;
  v_diff numeric;
  v_um   text;
begin
  select o.numero_ordine, o.pos, a.codice, a.descrizione into v_op
    from operazioni o join articoli a on a.id = o.articolo_id where o.id = p_operazione;
  if v_op.codice is null or trim(v_op.codice) = '' then return 0; end if;
  -- UM dall'anagrafica (un connettore rivenduto e' «NR», non «PZ»); senza anagrafica 'PZ'.
  select nullif(trim(m.um), '') into v_um from materiali m where trim(m.codice) = trim(v_op.codice) limit 1;
  select coalesce(sum(qta), 0) into v_gia from movimenti_magazzino where spedizione_id = p_sped;
  v_diff := -coalesce(p_pezzi, 0) - v_gia;
  if v_diff = 0 then return 0; end if;
  insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
    documento_tipo, documento_numero, documento_data, documento_pos,
    note, operazione_id, spedizione_id, creato_da, creato_il)
  values (coalesce(p_data, current_date), case when v_gia = 0 and v_diff < 0 then 'scarico' else 'rettifica' end,
    trim(v_op.codice), v_op.descrizione, v_diff, coalesce(v_um, 'PZ'),
    'SPEDIZIONE', coalesce(nullif(trim(p_ddt), ''), coalesce(v_op.numero_ordine, '') || '/' || coalesce(v_op.pos, '')),
    p_data, 'S-' || left(p_sped::text, 8),
    p_nota, p_operazione, p_sped,
    coalesce(p_chi, lower(coalesce(auth.jwt() ->> 'email', 'database'))), p_quando);
  return 1;
end $function$;

-- Le funzioni che scrivono: chi le chiama come prima (le due del DDT da admin via app,
-- quella dello scarico solo dal trigger).
revoke all on function public.mov_scarica_spedizione(uuid, uuid, date, text, numeric, text, timestamp with time zone, text)
  from public, anon, authenticated;

-- Verifica
select proname, pg_get_functiondef(oid) ~ 'codice_rivendita' as usa_rivendita
  from pg_proc where proname in ('ddt_uscita_da_ordini', 'ddt_cliente_modifica') order by proname;
select routine_name, string_agg(grantee, ', ' order by grantee) as chi_le_esegue
  from information_schema.routine_privileges
 where routine_name in ('codice_rivendita', 'giacenza_sede', 'mov_scarica_spedizione', 'ddt_uscita_da_ordini', 'ddt_cliente_modifica')
   and privilege_type = 'EXECUTE'
 group by routine_name order by routine_name;
