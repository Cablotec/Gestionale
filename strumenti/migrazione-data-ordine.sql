-- DATA DELL'ORDINE DEL CLIENTE (2 dic 2026)
-- Nico, sulla testata dell'ordine intero: "sì, aggiungila". Prima c'era solo `created_at`,
-- cioe' quando la riga e' entrata nel gestionale. La data sta su ogni riga (una riga =
-- una commessa, non c'e' una tabella degli ordini): il gestionale la scrive uguale su
-- tutte le righe dello stesso cliente + numero. Le righe di prima restano senza data:
-- la testata mostra «—» con la data d'inserimento, e la si scrive dall'ordine intero.
-- Tabella esistente: i permessi restano quelli di `operazioni`.

alter table public.operazioni add column if not exists data_ordine date;

-- Verifica: la colonna c'e', vuota.
select count(*) as righe, count(data_ordine) as con_data from public.operazioni;
