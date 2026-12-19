CREATE OR REPLACE FUNCTION public.official_linked_slugs_public(p_names text[], p_exclude_slug text, p_limit integer DEFAULT 60)
RETURNS TABLE(slug text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT DISTINCT o.slug
  FROM public.officials o
  WHERE o.person_name = ANY(p_names)
    AND o.slug <> p_exclude_slug
    AND NOT EXISTS (
      SELECT 1 FROM public.officials_suppressions s
      WHERE s.status = 'active'
        AND s.person_name_normalized = public.normalize_person_name(o.person_name)
        AND (s.company_slug IS NULL OR s.company_slug = o.slug)
    )
  LIMIT greatest(1, least(coalesce(p_limit, 60), 100));
$function$;

REVOKE ALL ON FUNCTION public.official_linked_slugs_public(text[], text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.official_linked_slugs_public(text[], text, integer) TO service_role;