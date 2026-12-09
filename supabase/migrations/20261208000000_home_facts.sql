-- Home facts: first-class home-scoped ledger items (paint color, floor finish date, …).
-- Not assets — no recalls / installer / warranty machinery.
-- Approve-before-official stays client-side (AI draft → homeowner confirm → RLS write).
-- Run in Supabase SQL Editor after prior migrations. Redeploy ai-assist after merge for Ask + fact-intake.

-- ---------------------------------------------------------------------------
-- home_facts
-- ---------------------------------------------------------------------------
create table if not exists public.home_facts (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id) on delete cascade,
  topic text not null
    check (char_length(trim(topic)) > 0 and char_length(topic) <= 80),
  value text not null
    check (char_length(trim(value)) > 0 and char_length(value) <= 500),
  location text
    check (location is null or char_length(location) <= 200),
  notes text
    check (notes is null or char_length(notes) <= 2000),
  provenance text not null default 'homeowner'
    check (provenance in ('homeowner', 'contractor')),
  source_document_id uuid references public.documents (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_home_facts_property
  on public.home_facts (property_id);

create index if not exists idx_home_facts_property_topic
  on public.home_facts (property_id, lower(trim(topic)));

alter table public.home_facts enable row level security;

drop policy if exists home_facts_all_own on public.home_facts;
create policy home_facts_all_own on public.home_facts
  for all using (public.owns_property(property_id))
  with check (public.owns_property(property_id));

grant select, insert, update, delete on table public.home_facts
  to authenticated;

-- ---------------------------------------------------------------------------
-- Open topic labels (reuse property_labels with new kind)
-- ---------------------------------------------------------------------------
alter table public.property_labels
  drop constraint if exists property_labels_kind_check;

alter table public.property_labels
  add constraint property_labels_kind_check
  check (kind in ('asset_category', 'document_type', 'home_fact_topic'));

-- ---------------------------------------------------------------------------
-- rename_property_label: cascade home_fact_topic → home_facts.topic
-- ---------------------------------------------------------------------------
create or replace function public.rename_property_label(
  p_property_id uuid,
  p_kind text,
  p_old_value text,
  p_new_value text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_kind text := trim(p_kind);
  v_old text := trim(regexp_replace(coalesce(p_old_value, ''), '\s+', ' ', 'g'));
  v_new text := trim(regexp_replace(coalesce(p_new_value, ''), '\s+', ' ', 'g'));
  v_old_key text;
  v_new_key text;
  v_now timestamptz := now();
  v_old_id uuid;
  v_new_id uuid;
  v_assets int := 0;
  v_docs int := 0;
  v_facts int := 0;
  v_label public.property_labels%rowtype;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.owns_property(p_property_id) then
    raise exception 'property_not_found' using errcode = 'P0002';
  end if;
  if v_kind not in ('asset_category', 'document_type', 'home_fact_topic') then
    raise exception 'invalid_label_kind' using errcode = '22023';
  end if;
  if v_old = '' or v_new = '' then
    raise exception 'empty_label' using errcode = '22023';
  end if;
  if char_length(v_new) > 80 then
    raise exception 'label_too_long' using errcode = '22023';
  end if;

  v_old_key := lower(v_old);
  v_new_key := lower(v_new);

  select id into v_old_id
  from public.property_labels
  where property_id = p_property_id
    and kind = v_kind
    and value_key = v_old_key;

  if v_old_id is null then
    insert into public.property_labels (property_id, kind, value, created_at, updated_at)
    values (p_property_id, v_kind, v_old, v_now, v_now)
    on conflict (property_id, kind, value_key) do update
      set updated_at = excluded.updated_at
    returning id into v_old_id;
  end if;

  if v_kind = 'asset_category' then
    update public.assets
    set category = v_new,
        updated_at = v_now
    where property_id = p_property_id
      and lower(trim(category)) = v_old_key;
    get diagnostics v_assets = row_count;
  elsif v_kind = 'document_type' then
    update public.documents
    set doc_type = v_new,
        updated_at = v_now
    where property_id = p_property_id
      and lower(trim(doc_type)) = v_old_key;
    get diagnostics v_docs = row_count;
  else
    update public.home_facts
    set topic = v_new,
        updated_at = v_now
    where property_id = p_property_id
      and lower(trim(topic)) = v_old_key;
    get diagnostics v_facts = row_count;
  end if;

  if v_old_key = v_new_key then
    update public.property_labels
    set value = v_new,
        updated_at = v_now
    where id = v_old_id
    returning * into v_label;
  else
    select id into v_new_id
    from public.property_labels
    where property_id = p_property_id
      and kind = v_kind
      and value_key = v_new_key;

    if v_new_id is not null then
      update public.property_labels
      set value = v_new,
          updated_at = v_now
      where id = v_new_id
      returning * into v_label;
      delete from public.property_labels where id = v_old_id;
    else
      update public.property_labels
      set value = v_new,
          updated_at = v_now
      where id = v_old_id
      returning * into v_label;
    end if;
  end if;

  return jsonb_build_object(
    'label', jsonb_build_object(
      'id', v_label.id,
      'value', v_label.value,
      'kind', v_label.kind,
      'createdAt', v_label.created_at,
      'updatedAt', v_label.updated_at
    ),
    'updatedAssets', v_assets,
    'updatedDocuments', v_docs,
    'updatedHomeFacts', v_facts
  );
end;
$$;

revoke all on function public.rename_property_label(uuid, text, text, text) from public;
grant execute on function public.rename_property_label(uuid, text, text, text)
  to authenticated;
