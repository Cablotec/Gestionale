-- IL LOTTO SCARICA SOLO DAL WIP DELLA COMMESSA (30 nov 2026, Nico: "deve prendere
-- solo dai materiali preparati e allocati per quell'ordine in WIP"; se manca: "Blocca il lotto").
--
-- Prima (24 nov) `mov_scarica_lotto` prendeva dai posti della commessa, poi dalla SEDE,
-- anche sotto zero. Ora solo dai posti della commessa (reparto e terzisti, prima fino
-- alla quota di ciascuno, poi il resto): se per un codice non basta, il lotto NON si
-- registra (eccezione: il trigger annulla l'inserimento, la DDT dagli ordini tutto o niente)
-- e il messaggio dice codice, quanto serve e quanto c'e' in WIP.
-- Stessi codici di prima: C/L che Alnus non conosce + codici di Alnus tranne MAC e _K.
-- Nessun dato toccato: cambia solo la funzione.
--
-- 30 nov sera (Nico su 00497/0110: "mi blocca, perche' ci sono due liste?"): il TIPO
-- di una riga e' quello della lista e, se manca (liste vecchie), quello del Fabbisogno
-- (`mancanti.tipo_parte`) o dell'anagrafica (`materiali.tipo_parte`): la stessa regola
-- della lista reparto (`tipoMaterialeTerzista` in app.js). Prima il lotto guardava solo la
-- riga: due CEMBRE MAC in anagrafica, portati in reparto fuori giacenza come MAC, il lotto
-- li voleva in WIP e bloccava. Al 30 nov: 38 righe senza tipo ma MAC, in 13 commesse aperte.

create or replace function public.mov_scarica_lotto(p_lotto uuid, p_operazione uuid,
  p_data date, p_pezzi numeric, p_tipo text, p_nota text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_op    record;
  v_r     record;
  v_t     record;
  v_rep   uuid;
  v_resto numeric;
  v_q     numeric;
  v_quota numeric;
  v_sede  numeric;
  v_doc   text;
  v_chi   text := lower(coalesce(auth.jwt() ->> 'email', 'database'));
  v_n     integer := 0;
  v_manca text := '';  -- cosa manca nei posti della commessa (blocca il lotto)
  v_disp  numeric;
  v_cn    numeric;   -- consumo gia' registrato dai nostri lotti (commessa, codice)
  v_ca    numeric;   -- consumo gia' registrato dagli UP1 di Alnus
  v_c     numeric;   -- parte che CONTA (sposta la giacenza)
  v_f     numeric;   -- parte di solo registro (l'ha gia' consumata Alnus)
begin
  if p_pezzi is null or p_pezzi <= 0 then return 0; end if;
  select id, numero_ordine, pos, quantita, riferimento_cliente, materiali
    into v_op from operazioni where id = p_operazione;
  if not found or jsonb_typeof(v_op.materiali) <> 'array' then
    return 0;
  end if;
  select id into v_rep from aziende where is_reparto limit 1;
  v_doc := coalesce(v_op.numero_ordine, '') || '/' || coalesce(v_op.pos::text, '');

  -- A) C/L che Alnus non conosce (come prima)
  for v_r in
    select trim(r->>'codice') as cod, r->>'descrizione' as descr, r->>'um' as um,
           coalesce(nullif(r->>'qta_pz', '')::numeric,
                    (r->>'qta')::numeric / nullif(v_op.quantita, 0)) as qpz,
           case when jsonb_typeof(r->'fasi_esterne') = 'object' then r->'fasi_esterne' else '{}'::jsonb end as fe
    from jsonb_array_elements(v_op.materiali) r
    cross join lateral (select upper(trim(coalesce(nullif(trim(r->>'tipo'), ''),
        (select z.tipo_parte from mancanti z where upper(trim(z.codice)) = upper(trim(r->>'codice')) and z.tipo_parte is not null limit 1),
        (select m.tipo_parte from materiali m where trim(m.codice) = trim(r->>'codice') limit 1), ''))) as tp) x
    where x.tp = 'C/L'
      and coalesce(trim(r->>'codice'), '') <> ''
      and not codice_di_alnus(r->>'codice')
      and coalesce(nullif(r->>'qta_pz', '')::numeric, (r->>'qta')::numeric) > 0
  loop
    v_resto := round((v_r.qpz * p_pezzi)::numeric, 4);
    continue when v_resto is null or v_resto <= 0;

    -- 1) Ogni posto di QUESTA commessa, fino alla sua quota.
    for v_t in
      select presso_id, sum(qta) as s from movimenti_magazzino
      where operazione_id = p_operazione and codice = v_r.cod and presso_id is not null
        and not fuori_giacenza
      group by presso_id having sum(qta) > 0 order by presso_id
    loop
      exit when v_resto <= 0;
      if v_t.presso_id = v_rep then
        select greatest(0, v_r.qpz - coalesce(sum(nullif(value, '')::numeric), 0)) into v_quota
          from jsonb_each_text(v_r.fe);
      else
        v_quota := coalesce(nullif(v_r.fe->>(v_t.presso_id::text), '')::numeric, 0);
      end if;
      v_q := least(v_resto, v_t.s, round((v_quota * p_pezzi)::numeric, 4));
      continue when v_q is null or v_q <= 0;
      insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
        documento_tipo, documento_numero, documento_data, documento_pos,
        ordine_rif, note, lotto_id, presso_id, operazione_id, creato_da)
      values (p_data, p_tipo, v_r.cod, v_r.descr, -v_q, v_r.um, 'PRODUZIONE', v_doc,
        p_data, v_r.cod, v_op.riferimento_cliente, p_nota, p_lotto, v_t.presso_id, p_operazione, v_chi);
      v_n := v_n + 1;
      v_resto := v_resto - v_q;
    end loop;

    -- 3) Ultima risorsa: quello che resta negli altri posti della commessa.
    if v_resto > 0 then
      for v_t in
        select presso_id, sum(qta) as s from movimenti_magazzino
        where operazione_id = p_operazione and codice = v_r.cod and presso_id is not null
          and not fuori_giacenza
        group by presso_id having sum(qta) > 0 order by presso_id
      loop
        exit when v_resto <= 0;
        v_q := least(v_resto, v_t.s);
        continue when v_q <= 0;
        insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
          documento_tipo, documento_numero, documento_data, documento_pos,
          ordine_rif, note, lotto_id, presso_id, operazione_id, creato_da)
        values (p_data, p_tipo, v_r.cod, v_r.descr, -v_q, v_r.um, 'PRODUZIONE', v_doc,
          p_data, v_r.cod, v_op.riferimento_cliente, p_nota, p_lotto, v_t.presso_id, p_operazione, v_chi);
        v_n := v_n + 1;
        v_resto := v_resto - v_q;
      end loop;
    end if;

    -- 4) Non basta: si annota, il lotto si blocca alla fine (niente sede).
    if v_resto > 0.0005 then
      select coalesce(sum(qta), 0) into v_disp from movimenti_magazzino
        where operazione_id = p_operazione and codice = v_r.cod and presso_id is not null and not fuori_giacenza;
      v_manca := v_manca || case when v_manca = '' then '' else '; ' end
        || v_r.cod || ' serve ' || round((v_r.qpz * p_pezzi)::numeric, 3) || ', in WIP ' || round(greatest(v_disp, 0), 3);
    end if;
  end loop;

  -- B) codici di Alnus (tranne MAC e _K): il nostro lotto e' il nostro UP1.
  --    Dal 30 nov come il ramo A: ogni posto della commessa fino alla SUA quota,
  --    poi gli altri posti della commessa. Mai la sede: se manca, blocca.
  for v_r in
    select trim(r->>'codice') as cod, r->>'descrizione' as descr, r->>'um' as um,
           coalesce(nullif(r->>'qta_pz', '')::numeric,
                    (r->>'qta')::numeric / nullif(v_op.quantita, 0)) as qpz,
           case when jsonb_typeof(r->'fasi_esterne') = 'object' then r->'fasi_esterne' else '{}'::jsonb end as fe
    from jsonb_array_elements(v_op.materiali) r
    cross join lateral (select upper(trim(coalesce(nullif(trim(r->>'tipo'), ''),
        (select z.tipo_parte from mancanti z where upper(trim(z.codice)) = upper(trim(r->>'codice')) and z.tipo_parte is not null limit 1),
        (select m.tipo_parte from materiali m where trim(m.codice) = trim(r->>'codice') limit 1), ''))) as tp) x
    where x.tp <> 'MAC'
      and coalesce(trim(r->>'codice'), '') <> ''
      and trim(r->>'codice') !~* '_K[A-Z]?$'
      and codice_di_alnus(r->>'codice')
      and coalesce(nullif(r->>'qta_pz', '')::numeric, (r->>'qta')::numeric) > 0
  loop
    v_q := round((v_r.qpz * p_pezzi)::numeric, 4);
    continue when v_q is null or v_q <= 0;
    select n, a into v_cn, v_ca from consumo_commessa(p_operazione, v_r.cod);
    v_c := greatest(v_cn + v_q, v_ca) - greatest(v_cn, v_ca);
    v_f := v_q - v_c;
    v_resto := v_c;
    -- 1) ogni posto della commessa, fino alla sua quota
    for v_t in
      select presso_id, sum(qta) as s from movimenti_magazzino
      where operazione_id = p_operazione and upper(trim(codice)) = upper(v_r.cod) and presso_id is not null
        and not fuori_giacenza
      group by presso_id having sum(qta) > 0 order by presso_id
    loop
      exit when v_resto <= 0;
      if v_t.presso_id = v_rep then
        select greatest(0, v_r.qpz - coalesce(sum(nullif(value, '')::numeric), 0)) into v_quota
          from jsonb_each_text(v_r.fe);
      else
        v_quota := coalesce(nullif(v_r.fe->>(v_t.presso_id::text), '')::numeric, 0);
      end if;
      v_q := least(v_resto, v_t.s, round((v_quota * p_pezzi)::numeric, 4));
      continue when v_q is null or v_q <= 0;
      insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
        documento_tipo, documento_numero, documento_data, documento_pos,
        ordine_rif, note, lotto_id, presso_id, operazione_id, creato_da)
      values (p_data, p_tipo, v_r.cod, v_r.descr, -v_q, v_r.um, 'PRODUZIONE', v_doc,
        p_data, v_r.cod, v_op.riferimento_cliente, p_nota, p_lotto, v_t.presso_id, p_operazione, v_chi);
      v_n := v_n + 1;
      v_resto := v_resto - v_q;
    end loop;
    -- 3) gli altri posti della commessa (oltre la quota)
    if v_resto > 0 then
      for v_t in
        select presso_id, sum(qta) as s from movimenti_magazzino
        where operazione_id = p_operazione and upper(trim(codice)) = upper(v_r.cod) and presso_id is not null
          and not fuori_giacenza
        group by presso_id having sum(qta) > 0 order by presso_id
      loop
        exit when v_resto <= 0;
        v_q := least(v_resto, v_t.s);
        continue when v_q <= 0;
      insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
        documento_tipo, documento_numero, documento_data, documento_pos,
        ordine_rif, note, lotto_id, presso_id, operazione_id, creato_da)
      values (p_data, p_tipo, v_r.cod, v_r.descr, -v_q, v_r.um, 'PRODUZIONE', v_doc,
        p_data, v_r.cod, v_op.riferimento_cliente, p_nota, p_lotto, v_t.presso_id, p_operazione, v_chi);
        v_n := v_n + 1;
        v_resto := v_resto - v_q;
      end loop;
    end if;
    -- 4) Non basta: si annota, il lotto si blocca alla fine (niente sede).
    if v_resto > 0.0005 then
      select coalesce(sum(qta), 0) into v_disp from movimenti_magazzino
        where operazione_id = p_operazione and upper(trim(codice)) = upper(v_r.cod) and presso_id is not null and not fuori_giacenza;
      v_manca := v_manca || case when v_manca = '' then '' else '; ' end
        || v_r.cod || ' serve ' || round(v_c, 3) || ', in WIP ' || round(greatest(v_disp, 0), 3);
    end if;
    -- 5) la parte gia' consumata da Alnus: solo registro
    if v_f > 0 then
      insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
        documento_tipo, documento_numero, documento_data, documento_pos,
        ordine_rif, note, lotto_id, presso_id, operazione_id, fuori_giacenza, creato_da)
      values (p_data, p_tipo, v_r.cod, v_r.descr, -v_f, v_r.um, 'PRODUZIONE', v_doc,
        p_data, v_r.cod, v_op.riferimento_cliente, coalesce(p_nota || ' · ', '') || 'gia'' consumato da Alnus (UP1)', p_lotto, null, p_operazione, true, v_chi);
      v_n := v_n + 1;
    end if;
  end loop;
  if v_manca <> '' then
    raise exception 'MANCA IN WIP per %: %. Prepara prima la lista reparto.', v_doc, v_manca
      using errcode = 'P0001';
  end if;
  return v_n;
end $$;
revoke all on function public.mov_scarica_lotto(uuid, uuid, date, numeric, text, text) from public;

-- Verifica (sola lettura): la funzione nuova non nomina piu' la sede.
select position('MANCA IN WIP' in prosrc) > 0 as blocca_se_manca
from pg_proc where proname = 'mov_scarica_lotto';
