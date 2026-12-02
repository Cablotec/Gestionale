-- ── GLI OF DI ALNUS RICREATI NEL GESTIONALE (2 dic 2026) ─────────────────
-- Nico: "io voglio essere sempre allineato ad Alnus, ma ricreando i suoi ordini
-- qui. il nuovo OF può essere sbloccato. Il genera OF sul fabbisogno non ancora."
-- Scelte di Nico: (1) un OF fatto qui prende LO STESSO NUMERO di Alnus (serie OF
-- o OL + numero scritti a mano), non una numerazione propria; (2) se un ordine
-- fatto o corretto qui e' diverso da Alnus al prossimo import, l'import NON lo
-- riscrive: lo segnala e si decide ordine per ordine; (3) anche al terzista.
-- 1. `ricrea_ordine_fornitore`: crea un ordine col numero di Alnus (origine
--    'gestionale'); rifiuta un numero che c'e' gia' (importato o fatto qui).
-- 2. `modifica_ordine_fornitore`: ora anche sugli ordini importati da Alnus
--    (revisione + 1, `modificato_il`): da quel momento sono «corretti qui».
-- 3. `sincronizza_of_alnus`: non tocca gli ordini fatti qui (origine
--    'gestionale') ne' quelli importati e poi corretti qui (`modificato_il`);
--    li restituisce in `protetti` (e in `conflitti`, per l'app di prima).
-- `crea_ordine_fornitore` (numerazione propria) resta, l'app non la chiama piu'.

create or replace function ricrea_ordine_fornitore(
  p_tipo text, p_serie text, p_anno int, p_numero int, p_fornitore uuid,
  p_data date, p_consegna date, p_note text, p_righe jsonb)
returns ordini_fornitore
language plpgsql security definer set search_path = public as $$
declare
  v_serie text := upper(trim(coalesce(p_serie, '')));
  v_doppia text;
  v_riga ordini_fornitore;
begin
  if not exists (select 1 from profili where id = auth.uid() and ruolo = 'admin') then
    raise exception 'Solo un amministratore può creare un ordine fornitore';
  end if;
  if p_tipo not in ('acquisto', 'terzista') then raise exception 'Tipo d''ordine sconosciuto: %', p_tipo; end if;
  if v_serie not in ('OF', 'OL') then raise exception 'La serie è OF o OL, come in Alnus'; end if;
  if p_anno is null or p_numero is null or p_numero <= 0 then
    raise exception 'Scrivi il numero dell''ordine di Alnus';
  end if;
  if p_fornitore is null then raise exception 'Manca il fornitore'; end if;
  if p_righe is null or jsonb_typeof(p_righe) <> 'array' or jsonb_array_length(p_righe) = 0 then
    raise exception 'Un ordine senza righe non si crea';
  end if;
  perform pg_advisory_xact_lock(hashtext('ordini_fornitore'), p_anno);
  if exists (select 1 from ordini_fornitore where serie = v_serie and anno = p_anno and numero = p_numero) then
    raise exception 'L''ordine % %/% c''è già nel gestionale: aprilo dalla lista e correggilo lì', v_serie, p_numero, p_anno;
  end if;
  if p_tipo = 'terzista' then
    select r->>'etichetta' into v_doppia
      from ordini_fornitore o, jsonb_array_elements(o.righe) r
     where o.stato = 'emesso' and o.tipo = 'terzista' and o.fornitore_id = p_fornitore
       and (r->>'operazione_id') in (select x->>'operazione_id' from jsonb_array_elements(p_righe) x)
     limit 1;
    if v_doppia is not null then
      raise exception 'La commessa % e'' gia'' in un ordine a questo terzista', v_doppia;
    end if;
  end if;
  insert into ordini_fornitore (tipo, serie, origine, anno, numero, fornitore_id, data, consegna, note, righe, stato)
  values (p_tipo, v_serie, 'gestionale', p_anno, p_numero, p_fornitore, coalesce(p_data, current_date), p_consegna,
          nullif(trim(p_note), ''), p_righe, 'emesso')
  returning * into v_riga;
  return v_riga;
end $$;

-- La modifica vale anche per gli ordini importati da Alnus.
create or replace function modifica_ordine_fornitore(
  p_id uuid, p_consegna date, p_note text, p_righe jsonb)
returns ordini_fornitore
language plpgsql security definer set search_path = public as $$
declare
  v_of ordini_fornitore;
  v_doppia text;
begin
  if not exists (select 1 from profili where id = auth.uid() and ruolo = 'admin') then
    raise exception 'Solo un amministratore può modificare un ordine fornitore';
  end if;
  select * into v_of from ordini_fornitore where id = p_id for update;
  if v_of.id is null then raise exception 'Ordine non trovato'; end if;
  if v_of.stato <> 'emesso' then raise exception 'Si modifica solo un ordine aperto'; end if;
  if p_righe is null or jsonb_typeof(p_righe) <> 'array' or jsonb_array_length(p_righe) = 0 then
    raise exception 'Un ordine senza righe non resta: annullalo';
  end if;
  if v_of.tipo = 'terzista' then
    select r->>'etichetta' into v_doppia
      from ordini_fornitore o, jsonb_array_elements(o.righe) r
     where o.id <> p_id and o.stato = 'emesso' and o.tipo = 'terzista' and o.fornitore_id = v_of.fornitore_id
       and (r->>'operazione_id') in (select x->>'operazione_id' from jsonb_array_elements(p_righe) x)
     limit 1;
    if v_doppia is not null then
      raise exception 'La commessa % e'' gia'' in un altro ordine a questo terzista', v_doppia;
    end if;
  end if;
  update ordini_fornitore
     set righe = p_righe, consegna = p_consegna, note = nullif(trim(p_note), ''),
         revisione = revisione + 1, modificato_il = now(), modificato_da = auth.uid()
   where id = p_id
  returning * into v_of;
  return v_of;
end $$;

create or replace function sincronizza_of_alnus(p_ordini jsonb, p_preso_il timestamptz)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o jsonb;
  v_id uuid;
  v_chiavi text[] := '{}';
  v_anni int[] := '{}';
  v_protetti text[] := '{}';
  n_nuovi int := 0; n_agg int := 0; n_assenti int := 0;
begin
  if not exists (select 1 from profili where id = auth.uid() and ruolo = 'admin') then
    raise exception 'Solo un amministratore può caricare gli ordini di Alnus';
  end if;
  if p_ordini is null or jsonb_typeof(p_ordini) <> 'array' or jsonb_array_length(p_ordini) = 0 then
    raise exception 'Nessun ordine da caricare';
  end if;
  for o in select * from jsonb_array_elements(p_ordini) loop
    v_chiavi := v_chiavi || ((o->>'serie') || ' ' || (o->>'anno') || '/' || (o->>'numero'));
    if not ((o->>'anno')::int = any (v_anni)) then v_anni := v_anni || (o->>'anno')::int; end if;
    v_id := null;
    select id into v_id from ordini_fornitore
     where serie = o->>'serie' and anno = (o->>'anno')::int and numero = (o->>'numero')::int;
    if v_id is null then
      insert into ordini_fornitore (tipo, serie, origine, anno, numero, fornitore_id, data, consegna, righe, stato, sincronizzato_il)
      values ('acquisto', o->>'serie', 'alnus', (o->>'anno')::int, (o->>'numero')::int, (o->>'fornitore_id')::uuid,
              coalesce((o->>'data')::date, current_date), (o->>'consegna')::date, o->'righe', 'emesso', p_preso_il);
      n_nuovi := n_nuovi + 1;
    else
      -- Lo stato NON si tocca (lo decidono i nostri DDT e il saldo a mano). Gli ordini
      -- fatti o corretti qui non si riscrivono: si segnalano.
      update ordini_fornitore
         set fornitore_id = (o->>'fornitore_id')::uuid, consegna = (o->>'consegna')::date, righe = o->'righe',
             data = coalesce((o->>'data')::date, data), sincronizzato_il = p_preso_il
       where id = v_id and origine = 'alnus' and modificato_il is null;
      if not found then
        v_protetti := v_protetti || ((o->>'serie') || ' ' || (o->>'anno') || '/' || (o->>'numero'));
      else
        n_agg := n_agg + 1;
      end if;
    end if;
  end loop;
  -- Spariti dall'estrazione: solo contati, restano come sono.
  select count(*) into n_assenti from ordini_fornitore
   where origine = 'alnus' and stato = 'emesso' and anno = any (v_anni)
     and (serie || ' ' || anno || '/' || numero) <> all (v_chiavi);
  return jsonb_build_object('nuovi', n_nuovi, 'aggiornati', n_agg, 'chiusi', 0, 'assenti', n_assenti,
    'protetti', to_jsonb(v_protetti), 'conflitti', to_jsonb(v_protetti));
end $$;

revoke all on function ricrea_ordine_fornitore(text, text, int, int, uuid, date, date, text, jsonb) from public, anon;
grant execute on function ricrea_ordine_fornitore(text, text, int, int, uuid, date, date, text, jsonb) to authenticated;
revoke all on function modifica_ordine_fornitore(uuid, date, text, jsonb) from public, anon;
grant execute on function modifica_ordine_fornitore(uuid, date, text, jsonb) to authenticated;
revoke all on function sincronizza_of_alnus(jsonb, timestamptz) from public, anon;
grant execute on function sincronizza_of_alnus(jsonb, timestamptz) to authenticated;

select 'OF RICREATI PRONTI · funzioni: '
  || (select count(*) from pg_proc where proname in ('ricrea_ordine_fornitore', 'modifica_ordine_fornitore', 'sincronizza_of_alnus'))
  || ' (attese 3) · OF di Alnus: ' || (select count(*) from ordini_fornitore where origine = 'alnus')
  || ' · fatti qui: ' || (select count(*) from ordini_fornitore where origine = 'gestionale') as esito;
