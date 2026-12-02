-- IL TIPO DI UN ARTICOLO SI DA' UNA VOLTA (2 dic 2026)
-- Nico: "eviterei di poterlo cambiare cosi' in liberta' una volta creato. Per evitare
-- disguidi, si battezza all'inizio, poi eventualmente interveniamo con SQL".
-- Seconda serratura, oltre all'app: dall'app (utente collegato) `tipo_parte` si scrive
-- solo se e' vuoto. Dall'editor SQL di Supabase (nessun utente collegato, auth.uid() null)
-- si cambia ancora: e' la strada per correggere.

create or replace function public.materiali_tipo_fisso()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if auth.uid() is not null
     and old.tipo_parte is not null and trim(old.tipo_parte) <> ''
     and new.tipo_parte is distinct from old.tipo_parte then
    raise exception 'Il tipo di % non si cambia dal gestionale (era %): serve SQL', old.codice, old.tipo_parte;
  end if;
  return new;
end $$;

drop trigger if exists materiali_tipo_fisso on public.materiali;
create trigger materiali_tipo_fisso
  before update of tipo_parte on public.materiali
  for each row execute function public.materiali_tipo_fisso();

-- Verifica: il trigger c'e'.
select tgname from pg_trigger where tgrelid = 'public.materiali'::regclass and not tgisinternal;
