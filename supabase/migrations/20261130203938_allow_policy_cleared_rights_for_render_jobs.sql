alter table public.rights_reviews
  drop constraint if exists rights_reviews_status_check;

alter table public.rights_reviews
  add constraint rights_reviews_status_check
  check (status = any (array[
    'pending'::text,
    'not_verified'::text,
    'candidate'::text,
    'approved_by_owner'::text,
    'approved_by_policy'::text,
    'blocked'::text,
    'expired'::text,
    'revoked'::text
  ]));

do $policy_clearance$
declare
  v_definition text;
  v_updated text;
  v_status_old text := 'v_review.status is distinct from ' || quote_literal('approved_by_owner');
  v_status_new text := 'v_review.status not in (' || quote_literal('approved_by_owner') || ', ' || quote_literal('approved_by_policy') || ')';
  v_reviewer_old text := 'v_review.reviewed_by is distinct from v_owner';
  v_reviewer_new text :=
    '((v_review.status = ' || quote_literal('approved_by_owner') ||
    ' and v_review.reviewed_by is distinct from v_owner) or (v_review.status = ' ||
    quote_literal('approved_by_policy') || ' and v_review.reviewed_by is not null))';
begin
  v_definition := pg_get_functiondef(
    'public.gcf_create_render_job(uuid,text,text,text,jsonb)'::regprocedure
  );
  if position(v_status_old in v_definition) = 0 then
    raise exception 'Could not locate the existing rights-status check in gcf_create_render_job';
  end if;
  if position(v_reviewer_old in v_definition) = 0 then
    raise exception 'Could not locate the existing reviewer check in gcf_create_render_job';
  end if;
  v_updated := replace(v_definition, v_status_old, v_status_new);
  v_updated := replace(v_updated, v_reviewer_old, v_reviewer_new);
  if v_updated = v_definition then
    raise exception 'Policy clearance migration did not modify gcf_create_render_job';
  end if;
  execute v_updated;
end;
$policy_clearance$;
