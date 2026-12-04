-- IVA E PAGAMENTO DEL CLIENTE (4 dic 2026) — colonna aziende.fatturazione
-- { codice_destinatario, pec, iva: '22' | 'N3.5', intento: { protocollo, data },
--   pagamento: { modalita: 'MP05' | 'MP12' | 'MP01', giorni, fine_mese } }
-- La leggono le fatture fac simile (domain/fatturapa.js) e la scheda azienda.
-- Tabella esistente: GRANT e RLS (scrive solo admin) restano quelli di aziende.
-- ⚠ I VALORI dei clienti NON stanno qui: il repo e' pubblico. Si danno in chat.
alter table public.aziende add column if not exists fatturazione jsonb;

-- Verifica
select count(*) as aziende, count(fatturazione) as con_fatturazione from public.aziende;
