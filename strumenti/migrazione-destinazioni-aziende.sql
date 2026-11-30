-- LUOGHI DI DESTINAZIONE DELLE AZIENDE (30 nov 2026, Nico: "mi serve giusto poter
-- implementare i vari luoghi di destinazione all'interno delle anagrafiche cliente").
-- Nato dalla BO 906 a Sacmi: in Alnus il luogo di destinazione e' Cablotec via Fermi 15
-- (non la sede del cliente). Una lista per azienda, come `contatti`:
--   aziende.destinazioni jsonb [{ nome, via, cap, citta, provincia, predefinita }]
-- La scheda azienda la scrive; la testata dei DDT (cliente, reso/uscita, terzista) propone
-- i luoghi come «Luogo di destinazione» (di serie il ★, altrimenti la sede).
-- Tabella esistente: tiene i suoi GRANT e la sua RLS. Rilanciabile, nessun dato toccato.

alter table public.aziende add column if not exists destinazioni jsonb not null default '[]'::jsonb;

select count(*) as aziende, count(*) filter (where destinazioni = '[]'::jsonb) as senza_luoghi
from public.aziende;
