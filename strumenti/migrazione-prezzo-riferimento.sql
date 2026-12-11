-- PREZZO D'ACQUISTO DI RIFERIMENTO (11 dic 2026, Nico: "se non vedi da OF un materiale
-- che magari non compriamo da qualche anno, come lo inserisco? esempio 05 205 0016").
-- Un prezzo scritto a mano nella scheda articolo (admin, da «Sblocca»), usato SOLO quando
-- nessun OF d'acquisto ha un prezzo per quel codice. Lo usano «Ultimi prezzi»,
-- «Andamento» e il costo materiali del Consuntivo.
-- Solo colonne nuove sulla tabella unica: la vista `materiali` (colonne elencate) non
-- cambia, i permessi della tabella valgono anche per loro (legge ogni collegato, scrive
-- solo admin; anon niente).

alter table public.articoli
  add column if not exists prezzo_rif numeric,
  add column if not exists prezzo_rif_data date,
  add column if not exists prezzo_rif_nota text,
  add column if not exists prezzo_rif_da text;

alter table public.articoli drop constraint if exists articoli_prezzo_rif_positivo;
alter table public.articoli add constraint articoli_prezzo_rif_positivo
  check (prezzo_rif is null or prezzo_rif > 0);

-- Verifica: 4 colonne, nessun prezzo ancora scritto.
select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'articoli' and column_name like 'prezzo_rif%'
 order by column_name;
select count(*) as con_prezzo_rif from public.articoli where prezzo_rif is not null;
