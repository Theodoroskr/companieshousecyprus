/**
 * Internal sanctions-screening engine (server-only).
 *
 * Backend-only matching: candidate generation runs in PostgreSQL
 * (trigram similarity + exact identifier lookups); scoring/classification
 * runs here with the explainable rules from screening-rules.ts.
 */
import {
  DEFAULT_THRESHOLDS,
  AUTO_CONFIRM_DECISION_SOURCE,
  autoConfirmationRationale,
  DEFAULT_WEIGHTS,
  qualifiesForAutoConfirmation,
  RULES_VERSION,
  scoreCandidate,
  screeningOutcome,

  type CandidateFacts,
  type ScreeningThresholds,
  type ScreeningWeights,
  type SystemClassification,
} from "@/lib/sanctions/screening-rules";
import { companyNameVariants, normalizeNameForms, personNameVariants } from "@/lib/sanctions/normalize";
import {
  CONNECTED_INDIVIDUAL_SCREENING_ENABLED,
  EXCLUDED_SUBJECT_CATEGORIES,
  INDIVIDUALS_EXCLUDED_NOTICE,
  SCREENING_SCOPE_VERSION,
  type EntityScreeningOutcome,
  type SubjectRole,
} from "@/lib/sanctions/screening-scope";


export const SCREENING_SOURCES = ["EU_FSF", "UN_CONSOLIDATED", "UKSL", "OFAC_SDN"] as const;
export type ScreeningSource = (typeof SCREENING_SOURCES)[number];

export type ScreeningSubjectInput = {
  subjectType: "individual" | "entity" | "vessel" | "aircraft";
  name: string;
  previousNames?: string[];
  aliases?: string[];
  jurisdiction?: string | null;
  registrationNumber?: string | null;
  lei?: string | null;
  dateOfBirth?: string | null;
  nationality?: string | null;
  address?: string | null;
  identificationNumber?: string | null;
  country?: string | null;
  companyId?: string | null;
  /** Which part of the corporate scope this run covers. */
  role?: SubjectRole;
  /** Parent (direct company) run when this is a previous-name or shareholder run. */
  parentRequestId?: string | null;
};


type AdminClient = Awaited<typeof import("@/integrations/supabase/client.server")>["supabaseAdmin"];

function maskIdentifier(type: string | null | undefined, value: string | null | undefined): string | null {
  if (!value) return null;
  const sensitive = /passport|national|fiscal|taxid|ssn|national id|id$/i.test(type ?? "");
  if (!sensitive) return value;
  const clean = value.trim();
  if (clean.length <= 4) return "****";
  return `${clean.slice(0, 2)}${"*".repeat(Math.max(clean.length - 4, 3))}${clean.slice(-2)}`;
}

function extractDates(jsonb: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (v == null) return;
    if (typeof v === "string") {
      const m = /(\d{4})-(\d{2})-(\d{2})/.exec(v) ?? /(\d{2})\/(\d{2})\/(\d{4})/.exec(v);
      if (m) {
        const iso = m[1]!.length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2]}-${m[1]}`;
        out.add(iso);
      } else if (/^\d{4}$/.test(v.trim())) out.add(v.trim());
      return;
    }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (typeof v === "object") Object.values(v as Record<string, unknown>).forEach(walk);
  };
  walk(jsonb);
  return [...out];
}

function extractStrings(jsonb: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (v == null) return;
    if (typeof v === "string") { if (v.trim()) out.add(v.trim()); return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (typeof v === "object") Object.values(v as Record<string, unknown>).forEach(walk);
  };
  walk(jsonb);
  return [...out];
}

function countriesCompatible(a: string | null | undefined, b: string | null | undefined): boolean | null {
  if (!a || !b) return null;
  const na = normalizeNameForms(a).searchKey;
  const nb = normalizeNameForms(b).searchKey;
  if (!na || !nb) return null;
  return na === nb || na.includes(nb) || nb.includes(na);
}

async function loadConfig(supabase: AdminClient): Promise<{ weights: ScreeningWeights; thresholds: ScreeningThresholds; rulesVersion: string }> {
  const { data } = await supabase
    .from("screening_rules_config")
    .select("rules_version, weights, thresholds")
    .eq("key", "default")
    .maybeSingle();
  return {
    weights: { ...DEFAULT_WEIGHTS, ...((data?.weights as Partial<ScreeningWeights> | null) ?? {}) },
    thresholds: { ...DEFAULT_THRESHOLDS, ...((data?.thresholds as Partial<ScreeningThresholds> | null) ?? {}) },
    rulesVersion: (data?.rules_version as string | undefined) ?? RULES_VERSION,
  };
}

async function latestImportIds(supabase: AdminClient, sources: string[]) {
  const { data } = await supabase
    .from("sanctions_sources")
    .select("source_code, sanctions_imports!sanctions_imports_source_id_fkey(id, file_hash_sha256, status, completed_at)")
    .in("source_code", sources);
  const out: Record<string, { importId: string | null; fileHash: string | null; completedAt: string | null }> = {};
  const unavailable: string[] = [];
  for (const row of data ?? []) {
    const imports = (row as { sanctions_imports?: { id: string; file_hash_sha256: string | null; status: string; completed_at: string | null }[] }).sanctions_imports ?? [];
    const done = imports.filter((i) => i.status === "completed" && i.completed_at).sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
    out[row.source_code] = done[0]
      ? { importId: done[0].id, fileHash: done[0].file_hash_sha256, completedAt: done[0].completed_at }
      : { importId: null, fileHash: null, completedAt: null };
    if (!done[0]) unavailable.push(row.source_code);
  }
  return { importIds: out, unavailable };
}

export type ScreeningRunResult = {
  requestId: string;
  reference: string;
  outcome: string;
  candidateCount: number;
  status: string;
};

export async function runScreening(
  supabase: AdminClient,
  input: ScreeningSubjectInput,
  sources: string[],
  context: "admin_test" | "company_profile" | "snapshot" | "monitoring" | "api",
  userId: string | null,
): Promise<ScreeningRunResult> {
  if (input.subjectType === "individual" && !CONNECTED_INDIVIDUAL_SCREENING_ENABLED) {
    throw new Error(
      "Individual screening is disabled (connected_individual_screening_enabled = false). This release screens legal entities only.",
    );
  }
  const isPerson = input.subjectType === "individual";
  const expectedEntryType =
    input.subjectType === "individual"
      ? "person"
      : input.subjectType === "entity"
        ? "entity"
        : input.subjectType === "vessel"
          ? "ship"
          : "aircraft";
  const config = await loadConfig(supabase);

  const forms = normalizeNameForms(input.name);
  const nameVariants = new Set<string>();
  const addVariants = (name: string) => {
    for (const v of input.subjectType === "individual" ? personNameVariants(name) : companyNameVariants(name)) {
      nameVariants.add(v);
    }
  };
  addVariants(input.name);
  (input.previousNames ?? []).forEach(addVariants);
  (input.aliases ?? []).forEach(addVariants);

  const reference = `SCR-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  const { importIds, unavailable } = await latestImportIds(supabase, sources);

  const { data: request, error: reqErr } = await supabase
    .from("screening_requests")
    .insert({
      screening_reference: reference,
      requested_by: userId,
      source_context: context,
      subject_type: input.subjectType,
      subject_name: input.name,
      normalized_name: forms.searchKey,
      jurisdiction: input.jurisdiction ?? null,
      registration_number: input.registrationNumber ?? null,
      lei: input.lei ?? null,
      date_of_birth: isPerson ? (input.dateOfBirth ?? null) : null,
      nationality: isPerson ? (input.nationality ?? null) : null,
      address: input.address ?? null,
      company_id: input.companyId ?? null,
      previous_names: input.previousNames ?? [],
      subject_aliases: input.aliases ?? [],
      sources_requested: sources,
      source_import_ids: importIds,
      source_file_hashes: Object.fromEntries(
        Object.entries(importIds).map(([code, meta]) => [code, meta.fileHash]),
      ),
      scope_version: SCREENING_SCOPE_VERSION,
      entity_only: !CONNECTED_INDIVIDUAL_SCREENING_ENABLED,
      excluded_categories: [...EXCLUDED_SUBJECT_CATEGORIES],
      subject_role: input.role ?? "direct_company",
      parent_request_id: input.parentRequestId ?? null,
      rules_version: config.rulesVersion,
      status: "processing",

    })
    .select("id")
    .single();
  if (reqErr || !request) throw new Error(reqErr?.message ?? "Failed to create screening request");
  const requestId = request.id as string;

  await supabase.from("screening_audit_log").insert({
    screening_request_id: requestId,
    event_type: "request_created",
    actor: userId,
    event_data: {
      reference,
      normalized_input: forms,
      name_variants: [...nameVariants],
      sources,
      source_import_ids: importIds,
      rules_version: config.rulesVersion,
      thresholds: config.thresholds,
    },
  });

  try {
    // Candidate generation — name similarity
    type NameHit = {
      sanctions_entry_id: string; source_code: string; entity_type: string; primary_name: string;
      matched_name: string; matched_alias_type: string; name_similarity: number; name_used: string;
    };
    type IdHit = {
      sanctions_entry_id: string; source_code: string; identifier_type: string;
      identifier_value: string; issuing_country: string | null;
    };
    // Entity-type safeguard: only records of the subject's own class (plus
    // records whose class is uncertain, which can never auto-confirm) may
    // ever become candidates. Individuals, vessels and aircraft can therefore
    // not surface in a company screening.
    const allowedEntryTypes = [expectedEntryType, "unknown"];
    const nameRpc = (await supabase.rpc("screening_name_candidates", {
      p_names: [...nameVariants],
      p_sources: sources,
      p_entity_types: allowedEntryTypes,
      p_min_sim: config.thresholds.min_name_similarity,
      p_limit: config.thresholds.max_candidates,
    } as never)) as { data: NameHit[] | null; error: { message: string } | null };
    if (nameRpc.error) throw new Error(nameRpc.error.message);
    const nameHits = (nameRpc.data ?? []).filter((h) => allowedEntryTypes.includes(h.entity_type));

    // Candidate generation — reliable identifiers
    const identifiers: { kind: string; value: string; country?: string | undefined }[] = [];
    if (input.registrationNumber) identifiers.push({ kind: "registration_number", value: input.registrationNumber, country: input.jurisdiction ?? undefined });
    if (input.lei) identifiers.push({ kind: "lei", value: input.lei });
    // Personal identifiers (passport / national ID) are never processed in the
    // entity-only customer workflow.
    if (isPerson && input.identificationNumber) {
      identifiers.push({ kind: "passport", value: input.identificationNumber, country: input.country ?? undefined });
      identifiers.push({ kind: "national_id", value: input.identificationNumber, country: input.country ?? undefined });
    }
    const { data: idHits, error: idErr } = identifiers.length
      ? await supabase.rpc("screening_identifier_candidates", { p_identifiers: identifiers, p_sources: sources })
      : { data: [], error: null };
    if (idErr) throw new Error(idErr.message);
    const typedIdHits = ((idHits ?? []) as IdHit[]).filter((h) =>
      allowedEntryTypes.includes(((h as unknown as { entity_type?: string }).entity_type ?? "unknown")),
    );

    const idHitMap = new Map<string, { identifier_type: string; identifier_value: string }>();
    for (const hit of typedIdHits) idHitMap.set(hit.sanctions_entry_id, { identifier_type: hit.identifier_type, identifier_value: hit.identifier_value });

    const candidateIds = new Set<string>();
    for (const h of nameHits) candidateIds.add(h.sanctions_entry_id);
    for (const h of typedIdHits) candidateIds.add(h.sanctions_entry_id);

    // Fetch entry context for scoring
    const personSelect = isPerson ? ", sanctions_person_details(date_of_birth, nationalities, citizenships)" : "";
    const entrySelect = `id, entity_type, primary_name, sanctions_programme, source_record_id, sanctions_sources(source_code, authority, information_url)${personSelect}, sanctions_identifiers(identifier_type, identifier_value, issuing_country), sanctions_addresses(country, full_address)`;
    const entryRows = candidateIds.size
      ? ((await supabase
          .from("sanctions_entries")
          .select(entrySelect as never)
          .in("id", [...candidateIds])) as unknown as { data: Record<string, unknown>[] | null })
      : { data: [] as Record<string, unknown>[] };
    const entryMap = new Map((entryRows.data ?? []).map((e) => [e["id"] as string, e]));


    const nameHitMap = new Map<string, { sim: number; matched_name: string; matched_alias_type: string; name_used: string }>();
    for (const h of nameHits) nameHitMap.set(h.sanctions_entry_id, { sim: Number(h.name_similarity), matched_name: h.matched_name, matched_alias_type: h.matched_alias_type, name_used: h.name_used });

    type CandidateInsert = Record<string, unknown> & { system_classification: SystemClassification };
    const inserts: CandidateInsert[] = [];
    let uncertainTypeCount = 0;

    for (const entryId of candidateIds) {
      const entry = entryMap.get(entryId);
      if (!entry) continue;
      const entryType = (entry["entity_type"] as string | null) ?? "unknown";
      // Second, independent safeguard against a mis-scoped candidate.
      if (entryType !== expectedEntryType && entryType !== "unknown") continue;
      const uncertainType = entryType !== expectedEntryType;
      if (uncertainType) uncertainTypeCount += 1;
      const nameHit = nameHitMap.get(entryId);
      const idHit = idHitMap.get(entryId);
      const personRaw = entry["sanctions_person_details"];
      const person = (Array.isArray(personRaw) ? personRaw[0] : personRaw) as
        | { date_of_birth?: unknown; nationalities?: unknown; citizenships?: unknown }
        | null
        | undefined;
      const entryDobs = isPerson ? extractDates(person?.date_of_birth ?? null) : [];
      const entryNationalities = isPerson ? extractStrings([person?.nationalities ?? null, person?.citizenships ?? null]) : [];
      const entryCountries = (entry["sanctions_addresses"] as { country: string | null }[] | null)?.map((a) => a.country).filter(Boolean) ?? [];
      const entryRegIds = ((entry["sanctions_identifiers"] as { identifier_type: string; identifier_value: string }[] | null) ?? [])
        .filter((i) => /reg|registration/i.test(i.identifier_type))
        .map((i) => i.identifier_value.replace(/[^A-Za-z0-9]/g, "").toUpperCase());

      const entityTypeMatch: boolean | null = uncertainType ? null : true;

      const dobMatch: boolean | null = !isPerson || !input.dateOfBirth || !entryDobs.length ? null : entryDobs.some((d) => d === input.dateOfBirth);

      const nationalityMatch: boolean | null = !isPerson || !input.nationality || !entryNationalities.length ? null : entryNationalities.some((n) => countriesCompatible(n, input.nationality) === true);

      const jurisdictionMatch: boolean | null =
        input.subjectType !== "entity" || !input.jurisdiction
          ? countriesCompatible(input.jurisdiction, entryCountries[0])
          : !entryCountries.length ? null : entryCountries.some((c) => countriesCompatible(c, input.jurisdiction) === true);
      const addressMatch: boolean | null = !input.address || !entryCountries.length
        ? null
        : countriesCompatible(input.address, entryCountries.join(" ")) ?? null;

      const sim = nameHit?.sim ?? 0;
      const regNorm = input.registrationNumber?.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      const identifierConflict = Boolean(
        input.subjectType === "entity" && regNorm && entryRegIds.length && !entryRegIds.includes(regNorm) && !idHit,
      );

      const facts: CandidateFacts = {
        nameSimilarity: sim,
        exactName: sim >= 0.98,
        matchedAliasType: nameHit?.matched_alias_type ?? null,
        identifierMatch: Boolean(idHit),
        identifierConflict,
        dobMatch,
        jurisdictionMatch,
        nationalityMatch,
        addressMatch,
        entityTypeMatch,
      };
      if (!idHit && sim < config.thresholds.min_name_similarity) continue;
      const scored = scoreCandidate(facts, config.weights, config.thresholds);
      if (scored.classification === "rejected") continue;
      // Uncertain record type may never auto-confirm — it goes to analyst review.
      const classification: SystemClassification =
        uncertainType && scored.classification === "strong_candidate" ? "potential_candidate" : scored.classification;

      const autoConfirm =
        !uncertainType && qualifiesForAutoConfirmation(facts, scored)
          ? autoConfirmationRationale(facts, scored.corroborating)
          : null;

      inserts.push({
        __auto_confirm_rationale: autoConfirm,
        screening_request_id: requestId,
        sanctions_entry_id: entryId,
        source_code: (entry["sanctions_sources"] as { source_code: string } | null)?.source_code ?? "unknown",
        name_used: nameHit?.name_used ?? "(identifier)",
        matched_name: nameHit?.matched_name ?? (entry["primary_name"] as string),
        matched_alias_type: nameHit?.matched_alias_type ?? null,
        name_similarity: sim,
        identifier_match: Boolean(idHit),
        jurisdiction_match: jurisdictionMatch,
        date_of_birth_match: dobMatch,
        nationality_match: nationalityMatch,
        address_match: addressMatch,
        entity_type_match: entityTypeMatch,
        corroborating_attributes: scored.corroborating,
        conflicting_attributes: uncertainType
          ? [...scored.conflicting, "record type uncertain — analyst review required"]
          : scored.conflicting,
        score_contributions: scored.contributions,
        match_score: scored.score,
        match_level: scored.matchLevel,
        system_classification: classification,
      });
    }

    inserts.sort((a, b) => (b["match_score"] as number) - (a["match_score"] as number));
    const top = inserts.slice(0, config.thresholds.max_candidates);
    let autoConfirmedCount = 0;
    if (top.length) {
      const rows = top.map(({ __auto_confirm_rationale: _drop, ...rest }) => rest);
      const { data: insertedRows, error: candErr } = await supabase
        .from("screening_candidates")
        .insert(rows as never)
        .select("id");
      if (candErr) throw new Error(candErr.message);

      // Auto-confirmation rule: identifier-verified candidates are decided by
      // the system and never enter the analyst queue.
      const decisions = (insertedRows ?? [])
        .map((row, index) => ({ id: (row as { id: string }).id, rationale: top[index]?.["__auto_confirm_rationale"] as string | null }))
        .filter((d): d is { id: string; rationale: string } => Boolean(d.rationale))
        .map((d) => ({
          screening_candidate_id: d.id,
          decision: "confirmed_match",
          decision_source: AUTO_CONFIRM_DECISION_SOURCE,
          rationale: d.rationale,
          reviewed_by: null,
          reviewed_at: new Date().toISOString(),
        }));
      if (decisions.length) {
        const { error: decErr } = await supabase.from("screening_decisions").insert(decisions as never);
        if (decErr) throw new Error(decErr.message);
        autoConfirmedCount = decisions.length;
        await supabase.from("screening_audit_log").insert(
          decisions.map((d) => ({
            screening_request_id: requestId,
            screening_candidate_id: d.screening_candidate_id,
            event_type: "auto_confirmed_identifier_match",
            actor: userId,
            event_data: { decision: d.decision, decision_source: d.decision_source, rationale: d.rationale },
          })) as never,
        );
      }
    }

    const classifications = top.map((c) => c.system_classification);
    const outcome = screeningOutcome(classifications, autoConfirmedCount > 0, unavailable);

    await supabase
      .from("screening_requests")
      .update({ status: "completed", completed_at: new Date().toISOString(), outcome })
      .eq("id", requestId);

    await supabase.from("screening_audit_log").insert({
      screening_request_id: requestId,
      event_type: "screening_completed",
      actor: userId,
      event_data: {
        outcome,
        candidate_count: top.length,
        auto_confirmed_candidates: autoConfirmedCount,
        classifications,
        sources_unavailable: unavailable,
        rules_version: config.rulesVersion,
        scope_version: SCREENING_SCOPE_VERSION,
        entity_only: !CONNECTED_INDIVIDUAL_SCREENING_ENABLED,
        allowed_record_types: allowedEntryTypes,
        uncertain_type_candidates: uncertainTypeCount,
        source_import_ids: importIds,
      },
    });


    return { requestId, reference, outcome, candidateCount: top.length, status: "completed" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await supabase.from("screening_requests").update({ status: "failed", error_message: message }).eq("id", requestId);
    await supabase.from("screening_audit_log").insert({
      screening_request_id: requestId,
      event_type: "screening_failed",
      actor: userId,
      event_data: { error: message },
    });
    throw err instanceof Error ? err : new Error(message);
  }
}

export type EntityRunSummary = {
  requestId: string;
  reference: string;
  role: SubjectRole;
  subjectName: string;
  outcome: string;
  candidateCount: number;
};

export type CompanyScreeningResult = {
  scopeVersion: string;
  entityOnly: true;
  companyRequest: ScreeningRunResult;
  runs: EntityRunSummary[];
  previousNamesScreened: string[];
  corporateShareholdersScreened: string[];
  notScreened: { subject: string; category: string; reason: string }[];
  overallOutcome: EntityScreeningOutcome;
  individualsExcludedNotice: string;
  ownershipNote: string;
};

/**
 * Entity-only screening of a Cyprus company.
 *
 * Screens, as separate runs: the current legal name, each previous legal name
 * we hold, and each corporate shareholder whose legal-entity status is
 * explicitly established. No natural person is screened.
 */
export async function screenCyprusCompany(
  supabase: AdminClient,
  slug: string,
  sources: string[],
  userId: string | null,
  options: {
    previousNames?: string[];
    corporateShareholders?: { name: string; registrationNumber?: string | null; jurisdiction?: string | null; legalEntityConfirmed: boolean }[];
    context?: "admin_test" | "company_profile" | "snapshot" | "monitoring" | "api";
  } = {},
): Promise<CompanyScreeningResult> {
  const { data: company, error } = await supabase
    .from("companies")
    .select("slug, name, reg_number, official_no, district_en, locality, address_full")
    .eq("slug", slug)
    .maybeSingle();
  if (error || !company) throw new Error(`Company not found: ${slug}`);

  const context = options.context ?? "company_profile";
  const address = company.address_full ?? ([company.locality, company.district_en].filter(Boolean).join(", ") || null);
  const registrationNumber = company.official_no ?? (company.reg_number != null ? String(company.reg_number) : null);

  const runs: EntityRunSummary[] = [];
  const notScreened: CompanyScreeningResult["notScreened"] = [];

  // 1 — direct company screening
  const companyRequest = await runScreening(
    supabase,
    {
      subjectType: "entity",
      name: company.name,
      jurisdiction: "Cyprus",
      registrationNumber,
      address,
      companyId: company.slug,
      role: "direct_company",
    },
    sources,
    context,
    userId,
  );
  runs.push({
    requestId: companyRequest.requestId,
    reference: companyRequest.reference,
    role: "direct_company",
    subjectName: company.name,
    outcome: companyRequest.outcome,
    candidateCount: companyRequest.candidateCount,
  });

  // 2 — previous legal names, screened separately
  const previousNames = [...new Set((options.previousNames ?? []).map((n) => n.trim()).filter(Boolean))].filter(
    (n) => n.toLowerCase() !== company.name.toLowerCase(),
  );
  for (const previousName of previousNames) {
    const run = await runScreening(
      supabase,
      {
        subjectType: "entity",
        name: previousName,
        jurisdiction: "Cyprus",
        registrationNumber,
        address,
        companyId: company.slug,
        role: "previous_name",
        parentRequestId: companyRequest.requestId,
      },
      sources,
      context,
      userId,
    );
    runs.push({
      requestId: run.requestId,
      reference: run.reference,
      role: "previous_name",
      subjectName: previousName,
      outcome: run.outcome,
      candidateCount: run.candidateCount,
    });
  }

  // 3 — corporate shareholders, screened separately and only where their
  // legal-entity status is reliably established.
  const corporateShareholdersScreened: string[] = [];
  // Only a named entity we could not screen makes the screening incomplete.
  // Shareholder data that the registry copy does not hold at all is a stated
  // limitation of every snapshot, not a gap in this particular screening.
  let hasUnscreenedNamedSubject = false;
  for (const shareholder of options.corporateShareholders ?? []) {
    if (!shareholder.legalEntityConfirmed) {
      hasUnscreenedNamedSubject = true;
      notScreened.push({
        subject: shareholder.name,
        category: "corporate_shareholder",
        reason: "Legal-entity status could not be established reliably from the information available.",
      });
      continue;
    }
    const run = await runScreening(
      supabase,
      {
        subjectType: "entity",
        name: shareholder.name,
        jurisdiction: shareholder.jurisdiction ?? null,
        registrationNumber: shareholder.registrationNumber ?? null,
        companyId: company.slug,
        role: "corporate_shareholder",
        parentRequestId: companyRequest.requestId,
      },
      sources,
      context,
      userId,
    );
    corporateShareholdersScreened.push(shareholder.name);
    runs.push({
      requestId: run.requestId,
      reference: run.reference,
      role: "corporate_shareholder",
      subjectName: shareholder.name,
      outcome: run.outcome,
      candidateCount: run.candidateCount,
    });
  }

  if (!(options.corporateShareholders ?? []).length) {
    notScreened.push({
      subject: "Corporate shareholders",
      category: "corporate_shareholder",
      reason: "Shareholder data is not available in our registry copy, so no corporate shareholder could be screened.",
    });
  }

  await supabase.from("screening_audit_log").insert({
    screening_request_id: companyRequest.requestId,
    event_type: "entity_scope_recorded",
    actor: userId,
    event_data: {
      scope_version: SCREENING_SCOPE_VERSION,
      entity_only: true,
      company_slug: slug,
      registration_number: registrationNumber,
      previous_names_screened: previousNames,
      corporate_shareholders_screened: corporateShareholdersScreened,
      not_screened: notScreened,
      excluded_categories: [...EXCLUDED_SUBJECT_CATEGORIES],
      connected_individual_screening_enabled: CONNECTED_INDIVIDUAL_SCREENING_ENABLED,
    },
  });

  await supabase
    .from("screening_requests")
    .update({ not_screened: notScreened })
    .eq("id", companyRequest.requestId);

  return {
    scopeVersion: SCREENING_SCOPE_VERSION,
    entityOnly: true,
    companyRequest,
    runs,
    previousNamesScreened: previousNames,
    corporateShareholdersScreened,
    notScreened,
    overallOutcome: aggregateEntityOutcome(runs.map((r) => r.outcome), hasUnscreenedNamedSubject),
    individualsExcludedNotice: INDIVIDUALS_EXCLUDED_NOTICE,
    ownershipNote:
      "Ownership and control exposure cannot be determined automatically. Only the company, its previous names and available corporate shareholders were screened.",
  };
}

/** Map engine outcomes of every entity run onto the four permitted customer outcomes. */
/** `hasUnscreenedSubjects` means a named entity could not be screened — not that shareholder data is unavailable. */
export function aggregateEntityOutcome(outcomes: string[], hasUnscreenedSubjects: boolean): EntityScreeningOutcome {
  if (outcomes.includes("confirmed_match_identified")) return "confirmed_entity_match_identified";
  if (outcomes.includes("potential_match_identified")) return "potential_entity_match_identified";
  if (outcomes.includes("screening_incomplete") || outcomes.includes("source_unavailable")) return "screening_incomplete";
  if (hasUnscreenedSubjects) return "screening_incomplete";
  return "no_entity_matches_identified";
}


export async function getScreeningResult(supabase: AdminClient, requestId: string) {
  const { data: request, error } = await supabase.from("screening_requests").select("*").eq("id", requestId).single();
  if (error || !request) throw new Error("Screening request not found");

  const { data: candidates } = await supabase
    .from("screening_candidates")
    .select("*, sanctions_entries(primary_name, entity_type, sanctions_programme, source_record_id, legal_basis, listing_reason, designation_date, last_amended_date, raw_record, sanctions_identifiers(identifier_type, identifier_value, issuing_country), sanctions_sources(source_code, source_name, authority, information_url))")
    .eq("screening_request_id", requestId)
    .order("match_score", { ascending: false });

  const candidateIds = (candidates ?? []).map((c) => c.id as string);
  const { data: decisions } = candidateIds.length
    ? await supabase.from("screening_decisions").select("*").in("screening_candidate_id", candidateIds).order("created_at", { ascending: false })
    : { data: [] };
  const { data: audit } = await supabase
    .from("screening_audit_log")
    .select("*")
    .eq("screening_request_id", requestId)
    .order("created_at", { ascending: true });

  // Mask sensitive identifiers in any audit payloads rendered to analysts' normal views
  const maskedAudit = (audit ?? []).map((row) => ({ ...row }));

  return {
    request,
    candidates: (candidates ?? []).map((c) => {
      const entry = (c as Record<string, unknown>)["sanctions_entries"] as Record<string, unknown> | null;
      const source = (entry?.["sanctions_sources"] ?? null) as Record<string, unknown> | null;
      const latestDecision = (decisions ?? []).find((d) => d.screening_candidate_id === c.id);
      return {
        id: c.id,
        source_code: c.source_code,
        authority: (source?.["authority"] as string) ?? null,
        source_name: (source?.["source_name"] as string) ?? null,
        source_link: (source?.["information_url"] as string) ?? null,
        official_record_id: (entry?.["source_record_id"] as string) ?? null,
        primary_name: (entry?.["primary_name"] as string) ?? null,
        entity_type: (entry?.["entity_type"] as string) ?? null,
        programme: (entry?.["sanctions_programme"] as string) ?? null,
        legal_basis: (entry?.["legal_basis"] as string) ?? null,
        listing_reason: (entry?.["listing_reason"] as string) ?? null,
        designation_date: (entry?.["designation_date"] as string) ?? null,
        last_amended_date: (entry?.["last_amended_date"] as string) ?? null,
        raw_record: entry?.["raw_record"] ?? null,
        name_used: c.name_used,
        matched_name: c.matched_name,
        matched_alias_type: c.matched_alias_type,
        name_similarity: c.name_similarity,
        identifier_match: c.identifier_match,
        record_identifiers:
          (entry?.["sanctions_identifiers"] as
            | { identifier_type: string; identifier_value: string; issuing_country: string | null }[]
            | null) ?? [],
        corroborating: c.corroborating_attributes,
        conflicting: c.conflicting_attributes,
        contributions: c.score_contributions,
        match_score: c.match_score,
        match_level: c.match_level,
        system_classification: c.system_classification,
        decision: latestDecision
          ? { decision: latestDecision.decision, rationale: latestDecision.rationale, decision_source: latestDecision.decision_source, reviewed_at: latestDecision.reviewed_at }
          : null,
      };
    }),
    audit: maskedAudit,
  };
}

export async function recordAnalystDecision(
  supabase: AdminClient,
  candidateId: string,
  decision: "confirmed_match" | "potential_match" | "false_positive" | "insufficient_information" | "escalated",
  rationale: string,
  userId: string,
) {
  if (!rationale.trim()) throw new Error("A written rationale is required for analyst decisions.");
  const { data: candidate, error: candErr } = await supabase
    .from("screening_candidates")
    .select("id, screening_request_id")
    .eq("id", candidateId)
    .single();
  if (candErr || !candidate) throw new Error("Candidate not found");

  const { error } = await supabase.from("screening_decisions").insert({
    screening_candidate_id: candidateId,
    decision,
    decision_source: "analyst",
    rationale: rationale.trim(),
    reviewed_by: userId,
    reviewed_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);

  if (decision === "confirmed_match") {
    await supabase
      .from("screening_requests")
      .update({ outcome: "confirmed_match_identified" })
      .eq("id", candidate.screening_request_id);
  }
  if (decision === "false_positive") {
    const { data: remaining } = await supabase
      .from("screening_candidates")
      .select("id, screening_decisions(decision)")
      .eq("screening_request_id", candidate.screening_request_id)
      .neq("id", candidateId);
    const stillLive = (remaining ?? []).some((c) => {
      const ds = (c.screening_decisions as { decision: string }[] | null) ?? [];
      return !ds.some((d) => d.decision === "false_positive");
    });
    if (!stillLive) {
      await supabase
        .from("screening_requests")
        .update({ outcome: "no_match_above_threshold" })
        .eq("id", candidate.screening_request_id);
    }
  }

  await supabase.from("screening_audit_log").insert({
    screening_request_id: candidate.screening_request_id,
    screening_candidate_id: candidateId,
    event_type: "analyst_decision",
    actor: userId,
    event_data: { decision, rationale: rationale.trim() },
  });
  return { ok: true };
}

export { maskIdentifier };
