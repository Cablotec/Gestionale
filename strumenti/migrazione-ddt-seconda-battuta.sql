-- DDT IN ENTRATA IN PIU' BATTUTE (16 dic 2026)
-- Nico: "mi dice Claudio che capita spesso caricare lo stesso DDT in piu' battute".
-- In Alnus una bolla si registra a riprese (Tecnos 40674-162463: OF 747/751/752 la mattina,
-- OF 744 nel pomeriggio). `mov_carica_ddt` rifiuta un numero gia' caricato, e deve
-- continuare a farlo: l'automazione dei DDT conta su quel rifiuto per non caricare due
-- volte la stessa scansione. Qui una funzione A PARTE che AGGIUNGE righe a un DDT che c'e':
--   - solo admin, solo se il DDT di quel mittente esiste gia';
--   - data, mittente e azienda presi dal DDT esistente (una bolla ha una data sola);
--   - posizioni dopo la piu' alta gia' usata (l'indice unico documento+posizione regge);
--   - stesse colonne di `mov_carica_ddt` (ordine_rif, fuori_giacenza dei MAC, note...).
-- Tutto o niente: un errore su una riga non scrive nessuna riga.

create or replace function public.mov_aggiungi_righe_ddt(p_azienda uuid, p_numero text, p_righe jsonb)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_num   text := trim(coalesce(p_numero, ''));
  v_mitt  text;
  v_chi   text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_doc   text;
  v_data  date;
  v_ddata date;
  v_pos   int;
  r       jsonb;
  i       int := 0;
  v_cod   text;
  v_qta   numeric;
begin
  if not exists (select 1 from profili where id = auth.uid() and ruolo = 'admin') then
    raise exception 'Solo un amministratore puo'' aggiungere righe a un DDT';
  end if;
  select nome into v_mitt from aziende where id = p_azienda;
  if v_mitt is null then raise exception 'Mittente non trovato in Aziende'; end if;
  if v_num = '' then raise exception 'Manca il numero del DDT'; end if;
  if p_righe is null or jsonb_typeof(p_righe) <> 'array' or jsonb_array_length(p_righe) = 0 then
    raise exception 'Nessuna riga da aggiungere';
  end if;
  -- Il DDT esistente: numero come e' scritto, data della bolla, posizione piu' alta.
  select m.documento_numero, m.data, m.documento_data into v_doc, v_data, v_ddata
    from movimenti_magazzino m
   where m.documento_tipo = 'DDT' and upper(trim(m.documento_numero)) = upper(v_num)
     and (m.azienda_id = p_azienda or upper(m.mittente) = upper(v_mitt))
   order by m.creato_il limit 1;
  if v_doc is null then
    raise exception 'Il DDT % di % non e'' ancora caricato: usa il carico normale', v_num, v_mitt;
  end if;
  select coalesce(max(case when m.documento_pos ~ '^[0-9]+$' then m.documento_pos::int end), 0) into v_pos
    from movimenti_magazzino m
   where m.documento_tipo = 'DDT' and m.documento_numero = v_doc
     and (m.azienda_id = p_azienda or upper(m.mittente) = upper(v_mitt));

  for r in select * from jsonb_array_elements(p_righe) loop
    i := i + 1;
    v_cod := upper(trim(coalesce(r->>'codice', '')));
    v_qta := nullif(r->>'qta', '')::numeric;
    if v_cod = '' then raise exception 'Riga %: manca il codice', i; end if;
    if v_qta is null or v_qta <= 0 then raise exception 'Riga % (%): la quantita'' deve essere maggiore di zero', i, v_cod; end if;
    insert into movimenti_magazzino (data, tipo, codice, codice_mittente, descrizione, qta, um, mittente, azienda_id,
      documento_tipo, documento_numero, documento_data, documento_pos, ordine_rif, note, file, fuori_giacenza, creato_da)
    values (v_data, 'carico', v_cod, nullif(trim(coalesce(r->>'codice_mittente', '')), ''),
      nullif(trim(coalesce(r->>'descrizione', '')), ''), v_qta,
      nullif(trim(coalesce(r->>'um', '')), ''), v_mitt, p_azienda,
      'DDT', v_doc, coalesce(v_ddata, v_data), lpad((v_pos + i)::text, 4, '0'),
      nullif(trim(coalesce(r->>'ordine_rif', '')), ''),
      nullif(trim(coalesce(r->>'note', '')), ''), nullif(trim(coalesce(r->>'file', '')), ''),
      coalesce((r->>'fuori_giacenza')::boolean, false), v_chi);
  end loop;
  return i;
end $$;
revoke all on function public.mov_aggiungi_righe_ddt(uuid, text, jsonb) from public, anon;
grant execute on function public.mov_aggiungi_righe_ddt(uuid, text, jsonb) to authenticated;

-- Controllo: la funzione c'e' e la puo' chiamare solo chi e' collegato (poi decide l'admin).
select 'SECONDA BATTUTA PRONTA · anon: ' || has_function_privilege('anon', 'public.mov_aggiungi_righe_ddt(uuid, text, jsonb)', 'execute')
  || ' · authenticated: ' || has_function_privilege('authenticated', 'public.mov_aggiungi_righe_ddt(uuid, text, jsonb)', 'execute') as esito;
