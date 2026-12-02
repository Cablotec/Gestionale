-- ── IL MATERIALE NEL SEMILAVORATO RIENTRA COL SEMILAVORATO (2 dic 2026) ──
-- Nico, 00492/0020: rientrati 15 pz di 30 010 0615 da Botturi, ma i 15 pz di
-- 20 080 2455 risultavano ancora presso di lui: "fisicamente Simone non ce l'ha,
-- e' stato usato nel semilavorato che mi ha rientrato".
-- Ora un rientro sposta in REPARTO - WIP (stessa commessa) il materiale che il
-- terzista ha usato: quota di quel terzista per pezzo × pezzi rientrati, meno
-- quanto il lotto ha gia' scaricato dal terzista, al massimo quanto c'e' presso
-- di lui. Poi il lotto lo scarica dal WIP (prende dagli altri posti della commessa).
-- NON si blocca mai: se presso il terzista non basta, passa quello che c'e'
-- (l'app avvisa prima di registrare). Solo movimenti in giacenza.
--
-- Una funzione sola che ALLINEA (non somma): si richiama dopo ogni rientro
-- (nuovo, pezzi corretti, eliminato) e dopo ogni lotto della commessa, e scrive
-- solo la differenza fra quanto e' gia' passato e quanto dovrebbe. Movimenti
-- `trasferimento`, documento_tipo 'SEMILAVORATO' (non 'RIENTRO': quello e' un
-- avanzo tornato in sede e la prossima lista lo riproporrebbe).

create or replace function public.allinea_semilavorato(p_op uuid, p_ter uuid, p_data date, p_nota text)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_rep  uuid;
  v_op   record;
  v_rie  numeric;
  v_r    record;
  v_cons numeric;
  v_t    numeric;
  v_sal  numeric;
  v_srep numeric;
  v_des  numeric;
  v_tar  numeric;
  v_d    numeric;
  v_n    integer := 0;
  v_doc  text;
  v_nome text;
  v_nota text;
  v_chi  text := lower(coalesce(auth.jwt() ->> 'email', 'database'));
begin
  if p_op is null or p_ter is null then return 0; end if;
  select id into v_rep from aziende where is_reparto limit 1;
  if v_rep is null or p_ter = v_rep then return 0; end if;
  select id, numero_ordine, pos, riferimento_cliente, materiali into v_op from operazioni where id = p_op;
  if not found or jsonb_typeof(v_op.materiali) <> 'array' then return 0; end if;
  select coalesce(sum(pezzi), 0) into v_rie from rientri_terzista where operazione_id = p_op and terzista_id = p_ter;
  select nome into v_nome from aziende where id = p_ter;
  v_doc := coalesce(v_op.numero_ordine, '') || '/' || coalesce(v_op.pos::text, '');

  for v_r in
    select upper(trim(r->>'codice')) as k, min(trim(r->>'codice')) as cod,
           max(r->>'descrizione') as descr, max(r->>'um') as um,
           sum(nullif(r->'fasi_esterne'->>(p_ter::text), '')::numeric) as quota
    from jsonb_array_elements(v_op.materiali) r
    where jsonb_typeof(r->'fasi_esterne') = 'object'
      and coalesce(trim(r->>'codice'), '') <> ''
      and trim(r->>'codice') !~* '_K[A-Z]?$'
    group by upper(trim(r->>'codice'))
  loop
    continue when v_r.quota is null or v_r.quota <= 0;
    select coalesce(-sum(qta) filter (where documento_tipo = 'PRODUZIONE'), 0),
           coalesce(-sum(qta) filter (where documento_tipo = 'SEMILAVORATO'), 0),
           coalesce(sum(qta), 0)
      into v_cons, v_t, v_sal
      from movimenti_magazzino
      where operazione_id = p_op and presso_id = p_ter and not fuori_giacenza
        and upper(trim(codice)) = v_r.k;
    -- Quanto dovrebbe essere passato: usato nei rientrati, meno quanto il lotto ha
    -- gia' preso dal terzista; mai piu' di quanto c'e' (gia' passato + saldo).
    v_des := greatest(0, round(v_r.quota * v_rie, 4) - v_cons);
    v_tar := greatest(0, least(v_des, v_t + greatest(v_sal, 0)));
    v_d := round(v_tar - v_t, 4);
    if v_d < 0 then
      -- Torna presso il terzista solo quello che c'e' ancora in WIP (mai sotto zero).
      select coalesce(sum(qta), 0) into v_srep from movimenti_magazzino
        where operazione_id = p_op and presso_id = v_rep and not fuori_giacenza
          and upper(trim(codice)) = v_r.k;
      v_d := -least(-v_d, greatest(v_srep, 0));
    end if;
    continue when abs(v_d) < 0.00005;
    v_nota := coalesce(p_nota || ': ', '') || case when v_d > 0
      then 'usato nel semilavorato rientrato da ' || coalesce(v_nome, 'terzista') || ', passa in reparto'
      else 'torna presso ' || coalesce(v_nome, 'il terzista') end;
    insert into movimenti_magazzino (data, tipo, codice, descrizione, qta, um,
      documento_tipo, documento_numero, documento_data, documento_pos,
      ordine_rif, note, presso_id, operazione_id, fuori_giacenza, creato_da)
    values
      (coalesce(p_data, current_date), 'trasferimento', v_r.cod, v_r.descr, -v_d, v_r.um,
       'SEMILAVORATO', v_doc, coalesce(p_data, current_date), v_r.cod,
       v_op.riferimento_cliente, v_nota, p_ter, p_op, false, v_chi),
      (coalesce(p_data, current_date), 'trasferimento', v_r.cod, v_r.descr, v_d, v_r.um,
       'SEMILAVORATO', v_doc, coalesce(p_data, current_date), v_r.cod,
       v_op.riferimento_cliente, v_nota, v_rep, p_op, false, v_chi);
    v_n := v_n + 2;
  end loop;
  return v_n;
end $$;

-- Dopo ogni rientro: nuovo, pezzi corretti, eliminato.
create or replace function public.trg_rientro_semilavorato()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if tg_op = 'DELETE' then
    perform allinea_semilavorato(old.operazione_id, old.terzista_id, current_date,
      'Rientro eliminato (DDT ' || coalesce(old.ddt_numero, '—') || ')');
    return old;
  end if;
  perform allinea_semilavorato(new.operazione_id, new.terzista_id, new.data,
    case when tg_op = 'INSERT' then 'Rientro' else 'Rientro corretto' end
    || ' DDT ' || coalesce(new.ddt_numero, '—'));
  return new;
end $$;

drop trigger if exists rientri_terzista_semilavorato on public.rientri_terzista;
create trigger rientri_terzista_semilavorato
  after insert or delete or update of pezzi on public.rientri_terzista
  for each row execute function trg_rientro_semilavorato();

-- Dopo ogni lotto (gira DOPO `consegne_commessa_scarico`: i trigger vanno in
-- ordine di nome). Se il lotto ha preso dal terzista materiale gia' passato in
-- WIP, la differenza torna presso il terzista: i conti restano veri.
create or replace function public.trg_lotto_semilavorato()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_op uuid;
  t    record;
begin
  if tg_op = 'DELETE' then v_op := old.operazione_id; else v_op := new.operazione_id; end if;
  for t in select distinct terzista_id from rientri_terzista where operazione_id = v_op loop
    perform allinea_semilavorato(v_op, t.terzista_id, current_date, 'Allineato dopo il lotto');
  end loop;
  return null;
end $$;

drop trigger if exists consegne_commessa_semilavorato on public.consegne_commessa;
create trigger consegne_commessa_semilavorato
  after insert or delete or update of quantita on public.consegne_commessa
  for each row execute function trg_lotto_semilavorato();

-- Le chiamano solo i trigger.
revoke all on function public.allinea_semilavorato(uuid, uuid, date, text) from public, anon, authenticated;
revoke all on function public.trg_rientro_semilavorato() from public, anon, authenticated;
revoke all on function public.trg_lotto_semilavorato() from public, anon, authenticated;

-- I rientri gia' registrati (con la data dell'ultimo rientro di ogni commessa/terzista).
select allinea_semilavorato(operazione_id, terzista_id, max(data), 'Rientri già registrati')
  from rientri_terzista group by operazione_id, terzista_id;

select 'SEMILAVORATO PRONTO · movimenti: ' || count(*) || ' · in reparto: ' || coalesce(sum(qta) filter (where qta > 0), 0) as esito
  from movimenti_magazzino where documento_tipo = 'SEMILAVORATO';
