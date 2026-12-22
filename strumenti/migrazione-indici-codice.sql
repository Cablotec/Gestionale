-- INDICI SUL CODICE (22 dic 2026)
-- `codice_di_alnus` gira per OGNI materiale del lotto e cerca con upper(trim(codice)):
-- senza indice legge le tabelle intere (circa 1 secondo a codice C/L). Con le distinte
-- lunghe il lotto scadeva: "canceling statement due to statement timeout".
-- Solo indici: nessun dato e nessuna funzione cambia. Si puo' rilanciare.
create index if not exists movimenti_magazzino_codice_norm_idx on public.movimenti_magazzino (upper(trim(codice)));
create index if not exists alnus_movimenti_codice_norm_idx on public.alnus_movimenti (upper(trim(codice)));
create index if not exists alnus_giacenze_codice_norm_idx on public.alnus_giacenze (upper(trim(codice)));
analyze public.movimenti_magazzino;
analyze public.alnus_movimenti;
analyze public.alnus_giacenze;
select 'INDICI SUL CODICE PRONTI' as esito;
