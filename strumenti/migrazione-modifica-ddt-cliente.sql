-- MODIFICA DI UN DDT AL CLIENTE (30 nov 2026, Nico: dopo aver tolto la spedizione dalla
-- commessa, le correzioni di una bolla si fanno dalla bolla, in Documenti).
--
-- Nato sulla BO 906 a Sacmi: la 0080 registrata 2 pz (in Alnus 1) e la 0120 da aggiungere.
-- `ddt_cliente_modifica(p_azienda, p_numero, p_data, p_righe)`:
--   * la bolla = le spedizioni con quel numero, nell'anno di `p_data`, delle commesse di
--     quel cliente (stessa chiave del registro Documenti); deve esistere;
--   * `p_righe` = il contenuto FINALE, una voce per commessa: [{ operazione_id, pezzi,
--     matricole? }]. Commessa della bolla con pezzi 0 o assente = riga tolta (spedizione
--     cancellata: il trigger rimette il prodotto in giacenza). Pezzi diversi = la prima
--     spedizione della commessa prende i pezzi nuovi (il trigger scrive la differenza),
--     le altre della stessa commessa sulla bolla si tolgono. Commessa nuova = spedizione
--     nuova con data e causale della bolla;
--   * gli stessi controlli di `ddt_uscita_da_ordini`, contando i pezzi di QUESTA bolla come
--     non ancora spediti: cliente, pezzi interi, residuo, su una OC solo i pronti, su un OD
--     il lotto della differenza («Prodotto alla spedizione (OD)»);
--   * prima le righe che calano o spariscono, poi quelle che crescono o nascono;
--   * stato delle commesse toccate: «spedita» se tutto spedito, altrimenti una «spedita»
--     torna «completata» (tutto prodotto) o «aperta» (consegnato_il svuotato);
--   * matricole/note: se la voce le porta si scrivono, altrimenti restano quelle che c'erano;
--   * TUTTO O NIENTE; solo admin. Una bolla non si svuota del tutto da qui.
-- Rilanciabile. Nessun dato toccato.

create or replace function public.ddt_cliente_modifica(p_azienda uuid, p_numero text, p_data date, p_righe jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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

  -- La bolla: una spedizione qualunque per data e causale, e le commesse che ci sono.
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
  -- Una commessa una volta sola.
  if (select count(*) from jsonb_array_elements(p_righe)) <>
     (select count(distinct x->>'operazione_id') from jsonb_array_elements(p_righe) x) then
    raise exception 'Una commessa compare due volte';
  end if;
  -- Commesse della bolla che non sono fra le righe = tolte.
  for v_opid in select unnest(v_ops) loop
    if not exists (select 1 from jsonb_array_elements(p_righe) x where (x->>'operazione_id')::uuid = v_opid) then
      p_righe := p_righe || jsonb_build_array(jsonb_build_object('operazione_id', v_opid, 'pezzi', 0));
    end if;
  end loop;

  -- Fase 1: righe che calano o spariscono. Fase 2: righe che crescono o nascono.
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

      if v_target > v_qui then
        -- Cresce o nasce: i controlli della creazione, con i pezzi di questa bolla fuori.
        select coalesce(sum(quantita), 0) into v_prod from consegne_commessa where operazione_id = o.id;
        select coalesce(sum(quantita), 0) - v_qui into v_sped from spedizioni where operazione_id = o.id;
        if v_target > coalesce(o.quantita, 0) - v_sped then
          raise exception '%: da spedire % pz, non %', v_eti, greatest(coalesce(o.quantita, 0) - v_sped, 0), v_target;
        end if;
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

      -- Stato della commessa dopo la modifica.
      select coalesce(sum(quantita), 0) into v_prod from consegne_commessa where operazione_id = o.id;
      select coalesce(sum(quantita), 0) into v_sped from spedizioni where operazione_id = o.id;
      if coalesce(o.quantita, 0) > 0 and v_sped >= o.quantita then
        update operazioni set stato = 'spedita', consegnato_il = coalesce(consegnato_il, v_s0.data) where id = o.id;
      elsif o.stato = 'spedita' then
        update operazioni set stato = case when coalesce(o.quantita, 0) > 0 and v_prod >= o.quantita then 'completata' else 'aperta' end,
               consegnato_il = null where id = o.id;
      elsif coalesce(o.quantita, 0) > 0 and v_prod >= o.quantita and o.stato in ('aperta', 'sospesa') then
        update operazioni set stato = 'completata' where id = o.id;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('modificate', n_mod, 'nuove', n_nuove, 'tolte', n_tolte, 'lotti', n_lotti);
end $$;
revoke all on function public.ddt_cliente_modifica(uuid, text, date, jsonb) from public, anon;
grant execute on function public.ddt_cliente_modifica(uuid, text, date, jsonb) to authenticated;

select 'MODIFICA DDT AL CLIENTE PRONTA' as esito;
