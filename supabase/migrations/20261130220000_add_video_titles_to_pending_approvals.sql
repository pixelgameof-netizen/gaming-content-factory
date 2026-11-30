alter table public.video_outputs
  add column if not exists title text;

update public.video_outputs
set title = case id
  when '28e4bbfc-7252-4e3a-8c56-877e127e6397' then 'PUBG MOBILE — el modo Hogar (V1 sustituida)'
  when '86ecd4fe-c465-409a-8016-9f5b5feeb97f' then 'PUBG MOBILE — el modo Hogar (V2 sustituida)'
  when '4ab27647-ece2-448a-a50c-4809f86aba73' then 'PUBG MOBILE — el modo Hogar'
  when '4c206f76-3396-422f-9e17-a2c74270378d' then 'Minecraft — antes se llamaba Cave Game (V4 sustituida)'
  when '5436b4e9-863b-4bdc-a688-2d9184e447c6' then 'Minecraft — antes se llamaba Cave Game'
  when 'a6528e76-0dc8-42a5-ad37-0a63936f7827' then 'PMGC 2026 — ruta a la Gran Final'
  else title
end
where id in (
  '28e4bbfc-7252-4e3a-8c56-877e127e6397',
  '86ecd4fe-c465-409a-8016-9f5b5feeb97f',
  '4ab27647-ece2-448a-a50c-4809f86aba73',
  '4c206f76-3396-422f-9e17-a2c74270378d',
  '5436b4e9-863b-4bdc-a688-2d9184e447c6',
  'a6528e76-0dc8-42a5-ad37-0a63936f7827'
);

drop function if exists public.gcf_list_pending_approvals(uuid);

create function public.gcf_list_pending_approvals(p_package_id uuid default null)
returns table(
  approval_id uuid,
  video_output_id uuid,
  package_id uuid,
  title text,
  output_type text,
  platform text,
  aspect_ratio text,
  version_no integer,
  sha256 text,
  duration_seconds integer,
  quality_status text,
  storage_bucket text,
  storage_path text,
  status text,
  created_at timestamptz,
  decision_note text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select a.id, o.id, o.package_id, o.title, o.output_type, o.platform, o.aspect_ratio,
         o.version_no, o.sha256, o.duration_seconds, o.quality_status,
         o.storage_bucket, o.storage_path, a.status, a.created_at, a.decision_note
    from public.approvals as a
    join public.video_outputs as o
      on o.id = a.video_output_id and o.owner_id = a.owner_id
   where a.owner_id = auth.uid()
     and o.owner_id = auth.uid()
     and a.status = 'pending'
     and (p_package_id is null or o.package_id = p_package_id)
   order by a.created_at desc
   limit 50
$function$;

revoke all on function public.gcf_list_pending_approvals(uuid) from public;
grant execute on function public.gcf_list_pending_approvals(uuid) to authenticated;
