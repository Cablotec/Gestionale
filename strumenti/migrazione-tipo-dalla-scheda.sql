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

-- Risultato del passo 1 (17 dic): 4 funzioni vive.
--   mov_scarica_lotto (2 volte) e od_porta_in_wip (1): riga -> mancanti -> materiali
--   mov_conferma_invio_terzista e mov_invia_terzista: solo la riga
--
-- PASSO 2: una funzione `tipo_scheda(codice)` (tipo di `articoli`, maiuscole/spazi ignorati come
-- nell'app; codice fuori scheda = '') e le 4 funzioni riscritte dal loro testo vivo
-- (pg_get_functiondef + sostituzione) con quella al posto del tipo della riga.
-- Tutto o niente: se una sostituzione non trova quello che si aspetta, non cambia niente.
-- `create or replace` tiene i permessi delle 4 funzioni.
create or replace function public.tipo_scheda(p_codice text) returns text
language sql stable set search_path = public as $f$
  select coalesce((select upper(trim(a.tipo_parte)) from articoli a
                   where upper(trim(a.codice)) = upper(trim(p_codice))
                     and nullif(trim(a.tipo_parte), '') is not null
                   limit 1), '')
$f$;
revoke all on function public.tipo_scheda(text) from public, anon, authenticated;

do $$
declare
  f record;
  def text;
  nuovo text;
  attesi int;
  trovati int;
begin
  for f in
    select p.oid, p.proname from pg_proc p
    join pg_namespace s on s.oid = p.pronamespace and s.nspname = 'public'
    where p.proname in ('mov_scarica_lotto', 'od_porta_in_wip', 'mov_conferma_invio_terzista', 'mov_invia_terzista')
  loop
    def := pg_get_functiondef(f.oid);
    attesi := case f.proname when 'mov_scarica_lotto' then 2 else 1 end;
    nuovo := regexp_replace(def,
      $re$upper\(trim\(coalesce\(nullif\(trim\(r->>'tipo'\), ''\),\s*\(select z\.tipo_parte from mancanti z [^\n]*limit 1\),\s*\(select m\.tipo_parte from materiali m [^\n]*limit 1\), ''\)\)\)$re$,
      $re$public.tipo_scheda(r->>'codice')$re$, 'g');
    nuovo := replace(nuovo, $t$upper(trim(coalesce(r->>'tipo', '')))$t$, $t$public.tipo_scheda(r->>'codice')$t$);
    trovati := (length(nuovo) - length(replace(nuovo, 'tipo_scheda(', ''))) / length('tipo_scheda(');
    if trovati <> attesi or position($t$->>'tipo'$t$ in nuovo) > 0 or position('from mancanti z' in nuovo) > 0 then
      raise exception '%: sostituiti % su %, o resta il tipo della riga. Non cambio niente.', f.proname, trovati, attesi;
    end if;
    execute nuovo;
    raise notice '% : % sostituzioni', f.proname, trovati;
  end loop;
end $$;

-- Controllo: deve dare 4 righe con sostituzioni 2/1/1/1 e il CEMBRE MAC.
select p.proname as funzione,
       (length(p.prosrc) - length(replace(p.prosrc, 'tipo_scheda(', ''))) / length('tipo_scheda(') as sostituzioni,
       position($t$->>'tipo'$t$ in p.prosrc) = 0 as niente_tipo_riga,
       public.tipo_scheda('84715CEMB00000034002') as cembre
from pg_proc p
join pg_namespace s on s.oid = p.pronamespace and s.nspname = 'public'
where p.proname in ('mov_scarica_lotto', 'od_porta_in_wip', 'mov_conferma_invio_terzista', 'mov_invia_terzista')
order by 1;
