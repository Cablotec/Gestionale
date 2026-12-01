-- DDT IN ENTRATA CON I RIENTRI DAL TERZISTA (1 dic 2026, Nico: "perche' invece di fare un
-- pulsante DDT di rientro, non l'hai integrato a DDT entrata, visto che di fatto sono entrate").
--
-- Un DDT del terzista porta due cose: le righe che entrano in giacenza (per gli OF di Alnus i
-- codici _K, come l'EA1) e i semilavorati rientrati sulle commesse (`rientri_terzista`, che la
-- giacenza non la muovono). Prima erano due finestre e due salvataggi; ora UNA chiamata:
--
-- `ddt_entrata_con_rientri(p_azienda, p_numero, p_data, p_righe, p_rientri)`:
--   * p_righe   = le righe di carico, come `conferma_ricevimento` (vuoto = nessun carico:
--                 con gli OF al terzista fatti nel gestionale non ci sono _K);
--   * p_rientri = [{ operazione_id, pezzi, nota? }]: un rientro per commessa, terzista =
--                 p_azienda, data e numero = quelli del DDT;
--   * controlli sui rientri: la commessa ha quel terzista (operazioni_fornitori), pezzi > 0,
--     non oltre ordinati − gia' rientrati, lo stesso DDT non gia' registrato su quella
--     commessa per quel terzista;
--   * TUTTO O NIENTE; solo admin. Restituisce { carichi, rientri }.
-- Rilanciabile. Nessun dato toccato.

create or replace function public.ddt_entrata_con_rientri(p_azienda uuid, p_numero text, p_data date,
  p_righe jsonb, p_rientri jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_car  int := 0;
  v_rie  int := 0;
  v_num  text := trim(coalesce(p_numero, ''));
  r      jsonb;
  o      record;
  v_pz   numeric;
  v_gia  numeric;
  v_eti  text;
begin
  if not exists (select 1 from profili where id = auth.uid() and ruolo = 'admin') then
    raise exception 'Solo un amministratore puo'' registrare un DDT';
  end if;
  if p_azienda is null or not exists (select 1 from aziende where id = p_azienda) then
    raise exception 'Mittente non trovato in Aziende';
  end if;
  if v_num = '' then raise exception 'Manca il numero del DDT'; end if;
  if p_data is null then raise exception 'Manca la data del DDT'; end if;
  if coalesce(jsonb_array_length(case when jsonb_typeof(p_righe) = 'array' then p_righe end), 0) = 0
     and coalesce(jsonb_array_length(case when jsonb_typeof(p_rientri) = 'array' then p_rientri end), 0) = 0 then
    raise exception 'Nessuna riga da caricare e nessun rientro';
  end if;

  if jsonb_typeof(p_righe) = 'array' and jsonb_array_length(p_righe) > 0 then
    v_car := conferma_ricevimento(null, p_azienda, v_num, p_data, p_righe, '[]'::jsonb);
  end if;

  if jsonb_typeof(p_rientri) = 'array' then
    for r in select * from jsonb_array_elements(p_rientri) loop
      select * into o from operazioni where id = nullif(r->>'operazione_id', '')::uuid for update;
      if not found then raise exception 'Commessa del rientro non trovata'; end if;
      v_eti := coalesce(o.numero_ordine, '') || '/' || coalesce(o.pos::text, '');
      if not exists (select 1 from operazioni_fornitori where operazione_id = o.id and azienda_id = p_azienda) then
        raise exception '%: questo terzista non e'' sulla commessa', v_eti;
      end if;
      v_pz := nullif(r->>'pezzi', '')::numeric;
      if v_pz is null or v_pz <= 0 then raise exception '%: pezzi rientrati non validi', v_eti; end if;
      if exists (select 1 from rientri_terzista where operazione_id = o.id and terzista_id = p_azienda
                   and upper(trim(coalesce(ddt_numero, ''))) = upper(v_num)) then
        raise exception '%: il DDT % e'' gia'' registrato come rientro', v_eti, v_num;
      end if;
      select coalesce(sum(pezzi), 0) into v_gia from rientri_terzista where operazione_id = o.id and terzista_id = p_azienda;
      if v_gia + v_pz > coalesce(o.quantita, 0) then
        raise exception '%: rientrati % + % pz, ma ne sono ordinati %', v_eti, v_gia, v_pz, coalesce(o.quantita, 0);
      end if;
      insert into rientri_terzista (operazione_id, terzista_id, data, ddt_numero, pezzi, nota)
      values (o.id, p_azienda, p_data, v_num, v_pz, nullif(trim(coalesce(r->>'nota', '')), ''));
      v_rie := v_rie + 1;
    end loop;
  end if;
  return jsonb_build_object('carichi', v_car, 'rientri', v_rie);
end $$;
revoke all on function public.ddt_entrata_con_rientri(uuid, text, date, jsonb, jsonb) from public, anon;
grant execute on function public.ddt_entrata_con_rientri(uuid, text, date, jsonb, jsonb) to authenticated;

select 'DDT IN ENTRATA CON RIENTRI PRONTO' as esito;
