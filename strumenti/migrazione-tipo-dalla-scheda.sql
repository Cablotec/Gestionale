-- IL TIPO DEI MATERIALI SOLO DALLA SCHEDA DEL CODICE (16 dic, Nico: "devono puntare tutti li'").
-- L'app (2026-12-16.07) legge ACQ / C/L / MAC solo da `articoli.tipo_parte` (`tipoMateriale`
-- in domain/materiali.js). Le funzioni del database che leggono le liste delle righe d'ordine
-- (`operazioni.materiali`) guardano ancora il tipo scritto sulla riga (`r->>'tipo'`), a volte
-- col ripiego su `mancanti` e `materiali`.
--
-- PASSO 1 (solo lettura, non cambia niente): quali funzioni leggono ancora il tipo della riga.
-- Il risultato si incolla in chat: il passo 2 si scrive su queste funzioni, una per una.
select p.proname as funzione, l.n as riga, trim(l.testo) as testo
from pg_proc p
join pg_namespace s on s.oid = p.pronamespace and s.nspname = 'public'
cross join lateral regexp_split_to_table(p.prosrc, E'\n') with ordinality as l(testo, n)
where l.testo ~ '->>''tipo''' or l.testo ~ 'from mancanti z'
order by 1, 2;
