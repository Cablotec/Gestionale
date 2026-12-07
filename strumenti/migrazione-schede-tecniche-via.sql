-- ═══════════════════════════════════════════════════════════════════
-- VIA LE SCHEDE PRODOTTO TECNICHE (tappa 4, 8 dic 2026)
-- Un codice che non costruiamo (ACQ, C/L, MAC) venduto in un ordine aveva
-- una «scheda prodotto» solo per legare la riga d'ordine. Con l'anagrafica
-- unica la riga punta al codice dell'anagrafica e basta: la scheda si spegne.
-- Si spengono solo quelle VUOTE (niente distinta, lavorazioni, fasi, prezzi
-- fornitori). Al 7 dic: 05 095 0605 e 26013PHOE00003031306, una commessa
-- ciascuna. Le commesse NON cambiano (puntano alla stessa riga).
-- L'app 2026-12-07.02 deve essere gia' online: quella di prima le perderebbe.
-- Per tornare indietro: lo stesso update con true sugli stessi codici.
-- ═══════════════════════════════════════════════════════════════════
begin;

update public.articoli set scheda_prodotto = false
where scheda_prodotto
  and upper(trim(coalesce(tipo_parte, ''))) in ('ACQ', 'C/L', 'MAC')
  and coalesce(jsonb_array_length(case when jsonb_typeof(distinta) = 'array' then distinta end), 0) = 0
  and coalesce(jsonb_array_length(case when jsonb_typeof(fasi) = 'array' then fasi end), 0) = 0
  and coalesce(jsonb_array_length(case when jsonb_typeof(fasi_esterne) = 'array' then fasi_esterne end), 0) = 0
  and coalesce(jsonb_array_length(case when jsonb_typeof(prezzi_fornitori) = 'array' then prezzi_fornitori end), 0) = 0;

do $$
begin
  if (select count(*) from public.articoli where not scheda_prodotto
        and codice in ('05 095 0605', '26013PHOE00003031306')) <> 2 then
    raise exception 'le due schede tecniche non risultano spente';
  end if;
  if (select count(*) from public.articoli where scheda_prodotto) <> 496 then
    raise exception 'prodotti: % invece di 496', (select count(*) from public.articoli where scheda_prodotto);
  end if;
end $$;

commit;

select codice, tipo_parte, scheda_prodotto,
       (select count(*) from public.operazioni o where o.articolo_id = a.id) as commesse
from public.articoli a
where codice in ('05 095 0605', '26013PHOE00003031306');
