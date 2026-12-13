ALTER TABLE public.companies ADD COLUMN address_display_override text;
COMMENT ON COLUMN public.companies.address_display_override IS 'Approved public address for a privacy suppression. NULL preserves an existing override on update/import; an explicit empty string lifts it. Street/building are not retained while active.';
CREATE OR REPLACE FUNCTION public.protect_company_address_suppression() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE existing_override text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    existing_override := OLD.address_display_override;
  ELSE
    SELECT c.address_display_override INTO existing_override FROM public.companies c WHERE c.slug = NEW.slug;
  END IF;
  NEW.address_display_override := COALESCE(NEW.address_display_override, existing_override);
  IF NULLIF(btrim(NEW.address_display_override), '') IS NOT NULL THEN
    NEW.street := NULL;
    NEW.building := NULL;
    NEW.address_full := NEW.address_display_override;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.protect_company_address_suppression() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER companies_address_suppression BEFORE INSERT OR UPDATE ON public.companies FOR EACH ROW EXECUTE FUNCTION public.protect_company_address_suppression();