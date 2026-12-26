-- 1. Watches: the system, not the caller, sets the start and creation dates.
CREATE OR REPLACE FUNCTION public.guard_company_watch_changes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE ent record; used int;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT id, watch_limit, expires_at INTO ent FROM public.monitoring_entitlements
      WHERE id = NEW.entitlement_id AND user_id = auth.uid() AND status = 'active' AND expires_at > now()
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'No active monitoring plan'; END IF;
    SELECT count(*) INTO used FROM public.company_watches WHERE entitlement_id = ent.id AND status = 'active';
    IF used >= ent.watch_limit THEN RAISE EXCEPTION 'All monitoring slots are in use'; END IF;
    NEW.status := 'active'; NEW.expires_at := ent.expires_at;
    NEW.order_id := NULL; NEW.order_item_id := NULL;
    NEW.last_checked_at := NULL; NEW.last_alert_at := NULL;
    NEW.started_at := now(); NEW.created_at := now(); NEW.updated_at := now();
    RETURN NEW;
  END IF;
  -- UPDATE: users may only cancel their watch
  IF NEW.status <> 'cancelled'
     OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.company_slug IS DISTINCT FROM OLD.company_slug OR NEW.entitlement_id IS DISTINCT FROM OLD.entitlement_id
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.started_at IS DISTINCT FROM OLD.started_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.order_item_id IS DISTINCT FROM OLD.order_item_id
     OR NEW.company_name IS DISTINCT FROM OLD.company_name OR NEW.company_number IS DISTINCT FROM OLD.company_number
     OR NEW.last_checked_at IS DISTINCT FROM OLD.last_checked_at OR NEW.last_alert_at IS DISTINCT FROM OLD.last_alert_at THEN
    RAISE EXCEPTION 'Only cancelling a watch is allowed';
  END IF;
  RETURN NEW;
END $function$;

-- 2. Order items: stored report content is released only through the app.
REVOKE SELECT ON public.order_items FROM anon, authenticated;
GRANT SELECT (
  id, order_id, product_slug, product_name, company_slug, company_name, company_number,
  quantity, document_price_cents, service_fee_cents, vat_cents, total_cents,
  a4a_kind, a4a_code, fulfilment_status, fulfilment_message, delivered_at, created_at,
  due_date, document_path, document_name, document_size, a4a_reference, a4a_attempts,
  a4a_next_attempt_at, screening_request_id, screening_outcome, apostille, apostille_fee_cents
) ON public.order_items TO authenticated;

-- 3. Screening records: administrators read; only the workflow writes.
DROP POLICY "Admins manage screening requests" ON public.screening_requests;
CREATE POLICY "Admins read screening requests" ON public.screening_requests
  FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

DROP POLICY "Admins manage screening decisions" ON public.screening_decisions;
CREATE POLICY "Admins read screening decisions" ON public.screening_decisions
  FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

DROP POLICY "Admins insert audit log" ON public.screening_audit_log;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.screening_requests, public.screening_decisions, public.screening_audit_log FROM anon, authenticated;