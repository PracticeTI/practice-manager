-- Drop the legacy content relationship junction table.
--
-- It belonged to the retired production/actor/company content model. The admin
-- relationship editor is gone (`allowRelationships={false}`, relationships are
-- never loaded) and the remaining reads are inert: nothing in the app consumes
-- the rows. RLS is enabled on the table with no policy, so the audit reports it
-- as an RLS-enabled table without policies. Dropping it removes the dead data
-- and the warning together.

drop table if exists public.content_relationships;
