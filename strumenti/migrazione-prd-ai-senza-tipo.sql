-- ═══════════════════════════════════════════════════════════════════
-- PRODOTTO = TIPO PRD (7 dic 2026, Nico: "una delle due!")
-- I prodotti nati dagli ordini col solo codice (192 al 7 dic: 86 EL, 45 SZ,
-- 15 BOX_EL, 9 TKX, 7 PJS, 4 TS-, altri) non hanno un tipo: prendono PRD.
-- PRIMA guarda l'elenco (la SELECT qui sotto, da sola) e togli dal WHERE
-- quelli che non costruiamo: il tipo poi si cambia solo con SQL.
-- Il trigger del tipo fisso non scatta (da vuoto a PRD e' permesso).
-- ═══════════════════════════════════════════════════════════════════

-- 1. ELENCO DA GUARDARE (eseguire da sola)
select codice, descrizione,
       (select count(*) from public.operazioni o where o.articolo_id = a.id) as commesse
from public.articoli a
where scheda_prodotto and coalesce(trim(tipo_parte), '') = ''
order by codice;

-- 2. IL TIPO (dopo aver guardato)
begin;
update public.articoli set tipo_parte = 'PRD'
where scheda_prodotto and coalesce(trim(tipo_parte), '') = '';
-- and codice not in ('...')   ← qui quelli da escludere

select count(*) filter (where upper(trim(tipo_parte)) = 'PRD') as prd,
       count(*) filter (where scheda_prodotto and coalesce(trim(tipo_parte), '') = '') as prodotti_senza_tipo
from public.articoli;
commit;
