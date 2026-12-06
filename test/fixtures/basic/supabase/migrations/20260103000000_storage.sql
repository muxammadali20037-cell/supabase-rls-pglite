insert into storage.buckets (id, name, public) values ('avatars', 'avatars', false);

create policy "upload into own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
