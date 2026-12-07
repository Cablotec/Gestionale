-- ═══════════════════════════════════════════════════════════════════
-- TS- DI TEMA: C/L IN ANAGRAFICA (8 dic 2026)
-- Nico: "alcuni articoli TS- sono passati in mac da C/L. non oggi ma da un po".
-- Non sono cambiati: in anagrafica sono MAC dall'import di Alnus del 2 set
-- (mai toccati dopo). Le liste delle commesse e la distinta li dicono C/L, e
-- i loro movimenti sono in giacenza: lotto e liste vanno gia' giusti. Il MAC
-- si vede da quando Articoli (2 dic) e la scheda del codice (4 dic) mostrano
-- il tipo dell'anagrafica, e vale per ogni codice aggiunto a mano a una lista.
-- Si correggono SOLO i 61 che liste e distinte dicono C/L. Fuori: i 13 TS-
-- MAC che nessuna lista usa.
-- ═══════════════════════════════════════════════════════════════════
begin;

update public.articoli a set tipo_parte = 'C/L'
where a.codice like 'TS-%' and a.tipo_parte = 'MAC'
  and exists (select 1 from public.operazioni o,
                jsonb_array_elements(case when jsonb_typeof(o.materiali) = 'array' then o.materiali else '[]' end) r
              where r->>'codice' = a.codice and r->>'tipo' = 'C/L');

do $$
begin
  if (select count(*) from public.articoli where codice like 'TS-%' and tipo_parte = 'MAC') <> 13 then
    raise exception 'TS- MAC rimasti: % invece di 13', (select count(*) from public.articoli where codice like 'TS-%' and tipo_parte = 'MAC');
  end if;
end $$;

commit;

select tipo_parte, count(*) from public.articoli where codice like 'TS-%' group by 1 order by 2 desc;
