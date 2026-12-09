/**
 * Direct Supabase Auth + Postgres (+ Storage) path for the phone when
 * EXPO_PUBLIC_SUPABASE_URL + anon key are set. Mirrors LightLift: no LAN API.
 */
import type { Session } from "@supabase/supabase-js";
import {
  ApiError,
  normalizeLabelValue,
  type AppFace,
  type AuthResponse,
  type CreateAssetInput,
  type CreateHomeFactInput,
  type CreatePropertyInput,
  type CreateReminderInput,
  type DocumentType,
  type MeResponse,
  type PropertyLabelKind,
  type PublicAsset,
  type PublicDocument,
  type PublicHomeFact,
  type PublicProperty,
  type PublicPropertyLabel,
  type PublicReminder,
  type PublicReminderCompletion,
  type PublicUser,
  type ReminderTemplate,
  type UpdateAssetInput,
  type UpdateHomeFactInput,
  type UpdateReminderInput,
  type AssetCategory,
} from "./api";
import { getSupabasePublicUrl, requireSupabaseClient } from "./supabase";
import { newUuid } from "./uuid";

type PropertyLabelRow = {
  id: string;
  property_id: string;
  kind: PropertyLabelKind;
  value: string;
  created_at: string;
  updated_at: string;
};

async function cloudRememberLabelQuiet(
  propertyId: string,
  kind: PropertyLabelKind,
  rawValue: string,
): Promise<void> {
  try {
    await cloudRememberPropertyLabel("", propertyId, kind, rawValue);
  } catch (err) {
    console.warn("[cloud] remember property label failed", {
      propertyId,
      kind,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function cloudListPropertyLabels(
  _accessToken: string,
  propertyId: string,
  kind: PropertyLabelKind,
): Promise<{
  propertyId: string;
  kind: PropertyLabelKind;
  labels: PublicPropertyLabel[];
}> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("property_labels")
      .select("id, value, created_at, updated_at")
      .eq("property_id", propertyId)
      .eq("kind", kind)
      .order("value", { ascending: true });
    if (error) mapCloudError(error, "Could not load labels.");
    const labels = ((data as PropertyLabelRow[]) ?? []).map((row) => ({
      id: row.id,
      value: row.value,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
    return { propertyId, kind, labels };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load labels.");
  }
}

export async function cloudRenamePropertyLabel(
  _accessToken: string,
  propertyId: string,
  kind: PropertyLabelKind,
  oldValueRaw: string,
  newValueRaw: string,
): Promise<{
  label: PublicPropertyLabel & { kind: PropertyLabelKind };
  updatedAssets: number;
  updatedDocuments: number;
  updatedHomeFacts: number;
  privacy: { writes: boolean; confirmedByUser: boolean; note: string };
}> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const oldValue = normalizeLabelValue(oldValueRaw);
    const newValue = normalizeLabelValue(newValueRaw);
    if (!oldValue || !newValue) {
      throw new ApiError("Value cannot be empty.", "client", 400);
    }

    const { data, error } = await supabase.rpc("rename_property_label", {
      p_property_id: propertyId,
      p_kind: kind,
      p_old_value: oldValue,
      p_new_value: newValue,
    });
    if (error) {
      // Fallback when RPC not applied yet: client-side cascade via RLS.
      console.warn("[cloud] rename_property_label RPC failed; using client cascade", {
        message: error.message,
      });
      return cloudRenamePropertyLabelClientFallback(
        propertyId,
        kind,
        oldValue,
        newValue,
      );
    }
    const payload = data as {
      label?: {
        id: string;
        value: string;
        kind: PropertyLabelKind;
        createdAt: string;
        updatedAt: string;
      };
      updatedAssets?: number;
      updatedDocuments?: number;
      updatedHomeFacts?: number;
      privacy?: { writes: boolean; confirmedByUser: boolean; note: string };
    };
    if (!payload?.label) {
      throw new ApiError("Could not rename that category.", "server", 502);
    }
    return {
      label: {
        id: payload.label.id,
        value: payload.label.value,
        kind: payload.label.kind ?? kind,
        createdAt: payload.label.createdAt,
        updatedAt: payload.label.updatedAt,
      },
      updatedAssets: payload.updatedAssets ?? 0,
      updatedDocuments: payload.updatedDocuments ?? 0,
      updatedHomeFacts: payload.updatedHomeFacts ?? 0,
      privacy: payload.privacy ?? {
        writes: true,
        confirmedByUser: true,
        note: "Renamed only because you confirmed. Home-scoped; no silent renames.",
      },
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not rename category.");
  }
}

async function cloudRenamePropertyLabelClientFallback(
  propertyId: string,
  kind: PropertyLabelKind,
  oldValue: string,
  newValue: string,
): Promise<{
  label: PublicPropertyLabel & { kind: PropertyLabelKind };
  updatedAssets: number;
  updatedDocuments: number;
  updatedHomeFacts: number;
  privacy: { writes: boolean; confirmedByUser: boolean; note: string };
}> {
  const supabase = requireSupabaseClient();
  const oldKey = oldValue.toLowerCase();
  const now = new Date().toISOString();
  let updatedAssets = 0;
  let updatedDocuments = 0;
  let updatedHomeFacts = 0;

  if (kind === "asset_category") {
    const { data: rows, error } = await supabase
      .from("assets")
      .select("id, category")
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not rename category.");
    const matches = ((rows as Array<{ id: string; category: string }>) ?? []).filter(
      (row) => row.category.trim().toLowerCase() === oldKey,
    );
    for (const row of matches) {
      const { error: updErr } = await supabase
        .from("assets")
        .update({ category: newValue, updated_at: now })
        .eq("id", row.id)
        .eq("property_id", propertyId);
      if (updErr) mapCloudError(updErr, "Could not rename category on assets.");
      updatedAssets += 1;
    }
  } else if (kind === "document_type") {
    const { data: rows, error } = await supabase
      .from("documents")
      .select("id, doc_type")
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not rename document type.");
    const matches = (
      (rows as Array<{ id: string; doc_type: string }>) ?? []
    ).filter((row) => row.doc_type.trim().toLowerCase() === oldKey);
    for (const row of matches) {
      const { error: updErr } = await supabase
        .from("documents")
        .update({ doc_type: newValue, updated_at: now })
        .eq("id", row.id)
        .eq("property_id", propertyId);
      if (updErr) mapCloudError(updErr, "Could not rename document type.");
      updatedDocuments += 1;
    }
  } else {
    const { data: rows, error } = await supabase
      .from("home_facts")
      .select("id, topic")
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not rename home fact topic.");
    const matches = (
      (rows as Array<{ id: string; topic: string }>) ?? []
    ).filter((row) => row.topic.trim().toLowerCase() === oldKey);
    for (const row of matches) {
      const { error: updErr } = await supabase
        .from("home_facts")
        .update({ topic: newValue, updated_at: now })
        .eq("id", row.id)
        .eq("property_id", propertyId);
      if (updErr) mapCloudError(updErr, "Could not rename topic on home facts.");
      updatedHomeFacts += 1;
    }
  }

  const remembered = await cloudRememberPropertyLabel(
    "",
    propertyId,
    kind,
    newValue,
  );
  const newKey = newValue.toLowerCase();
  if (oldKey !== newKey) {
    const { data: oldRows } = await supabase
      .from("property_labels")
      .select("id, value")
      .eq("property_id", propertyId)
      .eq("kind", kind);
    const oldLabel = ((oldRows as Array<{ id: string; value: string }>) ?? []).find(
      (row) => row.value.trim().toLowerCase() === oldKey,
    );
    if (oldLabel) {
      await supabase.from("property_labels").delete().eq("id", oldLabel.id);
    }
  }

  return {
    label: remembered.label,
    updatedAssets,
    updatedDocuments,
    updatedHomeFacts,
    privacy: {
      writes: true,
      confirmedByUser: true,
      note: "Renamed only because you confirmed. Home-scoped; no silent renames.",
    },
  };
}

export async function cloudRememberPropertyLabel(
  _accessToken: string,
  propertyId: string,
  kind: PropertyLabelKind,
  rawValue: string,
): Promise<{ label: PublicPropertyLabel & { kind: PropertyLabelKind } }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const value = normalizeLabelValue(rawValue);
    if (!value) {
      throw new ApiError("Value cannot be empty.", "client", 400);
    }
    const valueKey = value.toLowerCase();
    const now = new Date().toISOString();
    const { data: existing, error: lookupError } = await supabase
      .from("property_labels")
      .select("id, value, created_at, updated_at, kind")
      .eq("property_id", propertyId)
      .eq("kind", kind)
      .eq("value_key", valueKey)
      .maybeSingle();
    if (lookupError) mapCloudError(lookupError, "Could not save label.");

    let row: PropertyLabelRow;
    if (existing) {
      const { data, error } = await supabase
        .from("property_labels")
        .update({ value, updated_at: now })
        .eq("id", (existing as PropertyLabelRow).id)
        .select("id, value, created_at, updated_at, kind")
        .single();
      if (error) mapCloudError(error, "Could not save label.");
      row = data as PropertyLabelRow;
    } else {
      const { data, error } = await supabase
        .from("property_labels")
        .insert({
          property_id: propertyId,
          kind,
          value,
          created_at: now,
          updated_at: now,
        })
        .select("id, value, created_at, updated_at, kind")
        .single();
      if (error) mapCloudError(error, "Could not save label.");
      row = data as PropertyLabelRow;
    }
    return {
      label: {
        id: row.id,
        value: row.value,
        kind,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not save label.");
  }
}

type ProfileRow = {
  id: string;
  email: string;
  faces_json: AppFace[] | string;
  active_face: AppFace;
  active_property_id: string | null;
  created_at: string;
};

type PropertyRow = {
  id: string;
  owner_user_id: string;
  name: string;
  address_line1: string;
  address_line2: string | null;
  city: string;
  region: string;
  postal_code: string;
  country: string;
  created_at: string;
  updated_at: string;
};

type AssetRow = {
  id: string;
  property_id: string;
  name: string;
  category: AssetCategory;
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  purchase_date: string | null;
  install_date: string | null;
  installer_vendor: string | null;
  installer_contractor_id: string | null;
  last_serviced_at: string | null;
  confirmed_by_contractor_name: string | null;
  location: string | null;
  notes: string | null;
  warranty_end_date: string | null;
  warranty_term: string | null;
  provenance: "homeowner" | "contractor";
  created_at: string;
  updated_at: string;
};

type DocumentRow = {
  id: string;
  property_id: string;
  asset_id: string | null;
  title: string;
  doc_type: DocumentType;
  document_date: string | null;
  source: "user" | "ai_fetched" | "contractor";
  mime_type: string;
  original_filename: string;
  storage_key: string;
  byte_size: number;
  created_at: string;
  updated_at: string;
};

type ReminderRow = {
  id: string;
  property_id: string;
  asset_id: string;
  title: string;
  notes: string | null;
  due_date: string;
  recurrence: PublicReminder["recurrence"];
  status: PublicReminder["status"];
  last_completed_at: string | null;
  created_at: string;
  updated_at: string;
};

function facesFrom(value: AppFace[] | string): AppFace[] {
  if (Array.isArray(value)) return value;
  try {
    return JSON.parse(value) as AppFace[];
  } catch {
    return ["homeowner"];
  }
}

function profileToUser(row: ProfileRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    faces: facesFrom(row.faces_json),
    activeFace: row.active_face,
    activePropertyId: row.active_property_id,
  };
}

function propertyFromRow(row: PropertyRow): PublicProperty {
  return {
    id: row.id,
    name: row.name,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    city: row.city,
    region: row.region,
    postalCode: row.postal_code,
    country: row.country,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assetFromRow(row: AssetRow): PublicAsset {
  return {
    id: row.id,
    propertyId: row.property_id,
    name: row.name,
    category: row.category,
    manufacturer: row.manufacturer,
    model: row.model,
    serial: row.serial,
    purchaseDate: row.purchase_date,
    installDate: row.install_date,
    installerVendor: row.installer_vendor,
    installerContractorId: row.installer_contractor_id ?? null,
    lastServicedAt: row.last_serviced_at ?? null,
    confirmedByContractorName: row.confirmed_by_contractor_name ?? null,
    location: row.location,
    notes: row.notes,
    warrantyEndDate: row.warranty_end_date,
    warrantyTerm: row.warranty_term,
    provenance: row.provenance,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function documentFromRow(row: DocumentRow): PublicDocument {
  return {
    id: row.id,
    propertyId: row.property_id,
    assetId: row.asset_id,
    title: row.title,
    docType: row.doc_type,
    documentDate: row.document_date,
    source: row.source,
    mimeType: row.mime_type,
    originalFilename: row.original_filename,
    byteSize: row.byte_size,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function reminderFromRow(
  row: ReminderRow,
  assetName: string | null = null,
): PublicReminder {
  return {
    id: row.id,
    propertyId: row.property_id,
    assetId: row.asset_id,
    assetName,
    title: row.title,
    notes: row.notes,
    dueDate: row.due_date,
    recurrence: row.recurrence,
    status: row.status,
    lastCompletedAt: row.last_completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** PostgREST / Auth errors are often plain `{ message }` objects, not Error. */
function extractErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err.trim();
  if (err && typeof err === "object" && "message" in err) {
    const raw = (err as { message?: unknown }).message;
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallback;
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "23505") return true;
  const message = extractErrorMessage(err, "").toLowerCase();
  return (
    message.includes("duplicate key") ||
    message.includes("unique constraint") ||
    message.includes("already exists")
  );
}

function mapCloudError(err: unknown, fallback: string): never {
  const message = extractErrorMessage(err, fallback);
  const lower = message.toLowerCase();
  if (
    lower.includes("recall_notices") ||
    lower.includes("asset_recall_alerts") ||
    (lower.includes("recall") &&
      (lower.includes("schema cache") ||
        lower.includes("does not exist") ||
        lower.includes("could not find the table")))
  ) {
    throw new ApiError(
      "Safety recall tables are missing. In Supabase SQL Editor, run supabase/migrations/20261120000000_epic7_recalls.sql (after the init schema), then try Check safety recalls again.",
      "server",
    );
  }
  if (
    lower.includes("schema cache") ||
    lower.includes("could not find the table") ||
    lower.includes("could not find the function") ||
    lower.includes("function public.bootstrap_new_user") ||
    (lower.includes("relation") && lower.includes("does not exist")) ||
    (lower.includes("profiles") && lower.includes("does not exist"))
  ) {
    throw new ApiError(
      "HomeAsset cloud setup is incomplete. In Supabase SQL Editor, run in order: 20261118000000_init_schema.sql, 20261120000000_epic7_recalls.sql, then 20261121000000_bootstrap_new_user.sql (LightLift-style Auth bootstrap).",
      "server",
    );
  }
  if (
    lower.includes("invalid login") ||
    lower.includes("invalid credentials") ||
    lower.includes("email not confirmed")
  ) {
    throw new ApiError(
      lower.includes("email not confirmed")
        ? "Email not confirmed yet. For product testing, turn Confirm email OFF in Supabase Auth (Authentication → Providers → Email), or confirm via the inbox link."
        : "Email or password is incorrect.",
      "auth",
      401,
    );
  }
  if (lower.includes("already") || lower.includes("registered")) {
    throw new ApiError(
      "An account with that email already exists.",
      "client",
      409,
    );
  }
  if (
    lower.includes("network") ||
    lower.includes("fetch") ||
    lower.includes("failed to fetch")
  ) {
    throw new ApiError(
      `Cannot reach Supabase. Check EXPO_PUBLIC_SUPABASE_URL / network. (${message})`,
      "network",
    );
  }
  throw new ApiError(message || fallback, "client");
}

async function requireSession(): Promise<Session> {
  const supabase = requireSupabaseClient();
  const { data, error } = await supabase.auth.getSession();
  if (error) mapCloudError(error, "Could not read session.");
  if (!data.session) {
    throw new ApiError("Sign in required.", "auth", 401);
  }
  return data.session;
}

async function fetchProfile(userId: string): Promise<ProfileRow | null> {
  const supabase = requireSupabaseClient();
  const { data, error } = await supabase
    .from("profiles")
    .select(
      "id, email, faces_json, active_face, active_property_id, created_at",
    )
    .eq("id", userId)
    .maybeSingle();
  if (error) mapCloudError(error, "Could not load profile.");
  return (data as ProfileRow | null) ?? null;
}

function startingFaceFromSession(
  session: Session,
  fallback: AppFace = "homeowner",
): AppFace {
  const meta = session.user.user_metadata?.starting_face;
  if (meta === "homeowner" || meta === "contractor") return meta;
  return fallback;
}

/**
 * LightLift pattern: after Auth signup/sign-in (session required), call
 * security-definer RPC bootstrap_new_user. No Auth trigger dependency;
 * no client insert of another user's profile.
 */
async function bootstrapNewUser(
  email: string,
  startingFace: AppFace,
): Promise<ProfileRow> {
  const supabase = requireSupabaseClient();
  const normalizedEmail = email.trim().toLowerCase();
  const { data, error } = await supabase.rpc("bootstrap_new_user", {
    p_email: normalizedEmail,
    p_starting_face: startingFace,
  });
  if (error) {
    mapCloudError(
      error,
      "Could not finish account setup (bootstrap failed). In Supabase SQL Editor, run 20261121000000_bootstrap_new_user.sql, then try again.",
    );
  }
  const row = (Array.isArray(data) ? data[0] : data) as ProfileRow | null;
  if (!row?.id) {
    throw new ApiError(
      "Could not finish account setup (bootstrap returned no profile). Confirm 20261121000000_bootstrap_new_user.sql ran in Supabase.",
      "server",
    );
  }
  return row;
}

async function ensureBootstrappedProfile(
  session: Session,
  startingFace?: AppFace,
): Promise<ProfileRow> {
  const face = startingFace ?? startingFaceFromSession(session);
  const email = session.user.email ?? "";
  const existing = await fetchProfile(session.user.id);
  if (existing) return existing;
  return bootstrapNewUser(email, face);
}

async function listOwnedProperties(
  ownerUserId: string,
): Promise<PublicProperty[]> {
  const supabase = requireSupabaseClient();
  const { data, error } = await supabase
    .from("properties")
    .select("*")
    .eq("owner_user_id", ownerUserId)
    .order("created_at", { ascending: true });
  if (error) mapCloudError(error, "Could not load homes.");
  return ((data as PropertyRow[]) ?? []).map(propertyFromRow);
}

async function meFromSession(
  session: Session,
  startingFace?: AppFace,
): Promise<MeResponse> {
  const profile = await ensureBootstrappedProfile(session, startingFace);
  const user = profileToUser(profile);
  const properties = await listOwnedProperties(session.user.id);
  const activeProperty =
    properties.find((p) => p.id === user.activePropertyId) ?? null;
  return {
    user,
    properties,
    activeProperty,
    privacy: {
      ledgerOwner: "homeowner",
      silentSharing: false,
      approveBeforeOfficial: true,
      dataScope: "property",
    },
  };
}

function authResponse(session: Session, user: PublicUser): AuthResponse {
  return {
    accessToken: session.access_token,
    tokenType: "Bearer",
    expiresIn: session.expires_in ?? 3600,
    user,
  };
}

export async function cloudGetSession(): Promise<Session | null> {
  const supabase = requireSupabaseClient();
  const { data, error } = await supabase.auth.getSession();
  if (error) mapCloudError(error, "Could not read session.");
  return data.session;
}

export async function cloudSignOut(): Promise<void> {
  const supabase = requireSupabaseClient();
  const { error } = await supabase.auth.signOut();
  if (error) mapCloudError(error, "Could not sign out.");
}

export async function cloudSignup(input: {
  email: string;
  password: string;
  startingFace?: AppFace;
}): Promise<AuthResponse> {
  try {
    const supabase = requireSupabaseClient();
    const email = input.email.trim().toLowerCase();
    const startingFace: AppFace = input.startingFace ?? "homeowner";
    const { data, error } = await supabase.auth.signUp({
      email,
      password: input.password,
      options: {
        data: {
          starting_face: startingFace,
          faces: [startingFace],
        },
      },
    });
    if (error) mapCloudError(error, "Could not create account.");
    if (!data.user) {
      throw new ApiError("Could not create account.", "server");
    }
    if (!data.session) {
      throw new ApiError(
        "Account created, but no session yet. For product testing turn Confirm email OFF (Supabase → Authentication → Providers → Email), then sign in — or confirm via the email link first.",
        "auth",
        401,
      );
    }
    // Persist session before RLS / RPC (same race LightLift avoids after signUp).
    await supabase.auth.setSession({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });
    const me = await meFromSession(data.session, startingFace);
    return authResponse(data.session, me.user);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not create account.");
  }
}

export async function cloudLogin(input: {
  email: string;
  password: string;
}): Promise<AuthResponse> {
  try {
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: input.email.trim().toLowerCase(),
      password: input.password,
    });
    if (error || !data.session || !data.user) {
      mapCloudError(error ?? new Error("invalid credentials"), "Sign-in failed.");
    }
    await supabase.auth.setSession({
      access_token: data.session!.access_token,
      refresh_token: data.session!.refresh_token,
    });
    // Confirm-email path: first real session finishes bootstrap (idempotent).
    const me = await meFromSession(data.session!);
    return authResponse(data.session!, me.user);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Sign-in failed.");
  }
}

export async function cloudFetchMe(_accessToken?: string): Promise<MeResponse> {
  try {
    const session = await requireSession();
    return await meFromSession(session);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load account.");
  }
}

export async function cloudSwitchFace(
  _accessToken: string,
  face: AppFace,
  enableIfMissing = true,
): Promise<AuthResponse> {
  try {
    const session = await requireSession();
    const profile = await ensureBootstrappedProfile(session);
    let faces = facesFrom(profile.faces_json);
    if (!faces.includes(face)) {
      if (!enableIfMissing) {
        throw new ApiError(
          "That face is not on this account yet.",
          "auth",
          403,
        );
      }
      faces = [...faces, face];
    }
    const supabase = requireSupabaseClient();
    const { error } = await supabase
      .from("profiles")
      .update({ faces_json: faces, active_face: face })
      .eq("id", session.user.id);
    if (error) mapCloudError(error, "Could not switch face.");
    const me = await meFromSession(session);
    return authResponse(session, me.user);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not switch face.");
  }
}

export async function cloudCreateProperty(
  _accessToken: string,
  input: CreatePropertyInput,
): Promise<{ property: PublicProperty; user?: PublicUser }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("properties")
      .insert({
        owner_user_id: session.user.id,
        name: input.name.trim(),
        address_line1: input.addressLine1.trim(),
        address_line2: input.addressLine2?.trim() || null,
        city: input.city.trim(),
        region: input.region.trim(),
        postal_code: input.postalCode.trim(),
        country: (input.country ?? "US").trim() || "US",
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not add home.");
    const property = propertyFromRow(data as PropertyRow);
    const profile = await ensureBootstrappedProfile(session);
    if (!profile.active_property_id) {
      await supabase
        .from("profiles")
        .update({ active_property_id: property.id })
        .eq("id", session.user.id);
    }
    const me = await meFromSession(session);
    return { property, user: me.user };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not add home.");
  }
}

export async function cloudSelectProperty(
  _accessToken: string,
  propertyId: string,
): Promise<{ property: PublicProperty; user?: PublicUser }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("properties")
      .select("*")
      .eq("id", propertyId)
      .eq("owner_user_id", session.user.id)
      .maybeSingle();
    if (error) mapCloudError(error, "Could not switch homes.");
    if (!data) {
      throw new ApiError("Home not found.", "client", 404);
    }
    const { error: updateError } = await supabase
      .from("profiles")
      .update({ active_property_id: propertyId })
      .eq("id", session.user.id);
    if (updateError) mapCloudError(updateError, "Could not switch homes.");
    const me = await meFromSession(session);
    return { property: propertyFromRow(data as PropertyRow), user: me.user };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not switch homes.");
  }
}

export async function cloudListAssets(
  _accessToken: string,
  propertyId: string,
): Promise<{ assets: PublicAsset[]; propertyId: string }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("assets")
      .select("*")
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false });
    if (error) mapCloudError(error, "Could not load assets.");
    return {
      assets: ((data as AssetRow[]) ?? []).map(assetFromRow),
      propertyId,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load assets.");
  }
}

export async function cloudGetAsset(
  _accessToken: string,
  propertyId: string,
  assetId: string,
): Promise<{ asset: PublicAsset }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("assets")
      .select("*")
      .eq("id", assetId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) mapCloudError(error, "Could not load asset.");
    if (!data) throw new ApiError("Asset not found.", "client", 404);
    return { asset: assetFromRow(data as AssetRow) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load asset.");
  }
}

export async function cloudCreateAsset(
  _accessToken: string,
  propertyId: string,
  input: CreateAssetInput,
): Promise<{ asset: PublicAsset }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const assetName = input.name.trim();
    const linked = await resolveInstallerDirectoryLink(
      supabase,
      session.user.id,
      propertyId,
      {
        installerVendor: input.installerVendor,
        installerContractorId: input.installerContractorId,
        assetName,
        installDate: input.installDate,
        recordWork: true,
      },
    );
    const { data, error } = await supabase
      .from("assets")
      .insert({
        property_id: propertyId,
        name: assetName,
        category: input.category,
        manufacturer: input.manufacturer?.trim() || null,
        model: input.model?.trim() || null,
        serial: input.serial?.trim() || null,
        purchase_date: input.purchaseDate || null,
        install_date: input.installDate || null,
        installer_vendor: linked.installerVendor,
        installer_contractor_id: linked.installerContractorId,
        last_serviced_at: input.lastServicedAt || null,
        confirmed_by_contractor_name:
          input.confirmedByContractorName?.trim() || null,
        location: input.location?.trim() || null,
        notes: input.notes?.trim() || null,
        warranty_end_date: input.warrantyEndDate || null,
        warranty_term: input.warrantyTerm?.trim() || null,
        provenance: input.provenance === "contractor" ? "contractor" : "homeowner",
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not add asset.");
    const asset = assetFromRow(data as AssetRow);
    await cloudRememberLabelQuiet(
      propertyId,
      "asset_category",
      asset.category,
    );
    // Best-effort safety match after the homeowner saved identifiers — not a
    // silent ledger invent. Failures must not block the asset create.
    await maybeCloudRecallCheckAfterAssetSave(propertyId, asset);
    return { asset };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not add asset.");
  }
}

export async function cloudUpdateAsset(
  _accessToken: string,
  propertyId: string,
  assetId: string,
  input: UpdateAssetInput,
): Promise<{ asset: PublicAsset }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.category !== undefined) patch.category = input.category;
    if (input.manufacturer !== undefined)
      patch.manufacturer = input.manufacturer?.trim() || null;
    if (input.model !== undefined) patch.model = input.model?.trim() || null;
    if (input.serial !== undefined) patch.serial = input.serial?.trim() || null;
    if (input.purchaseDate !== undefined)
      patch.purchase_date = input.purchaseDate || null;
    if (input.installDate !== undefined)
      patch.install_date = input.installDate || null;
    if (
      input.installerVendor !== undefined ||
      input.installerContractorId !== undefined
    ) {
      const linked = await resolveInstallerDirectoryLink(
        supabase,
        session.user.id,
        propertyId,
        {
          installerVendor: input.installerVendor,
          installerContractorId: input.installerContractorId,
          assetName:
            typeof input.name === "string" ? input.name.trim() : undefined,
          installDate: input.installDate,
          recordWork: true,
        },
      );
      patch.installer_vendor = linked.installerVendor;
      patch.installer_contractor_id = linked.installerContractorId;
    }
    if (input.lastServicedAt !== undefined)
      patch.last_serviced_at = input.lastServicedAt || null;
    if (input.confirmedByContractorName !== undefined)
      patch.confirmed_by_contractor_name =
        input.confirmedByContractorName?.trim() || null;
    if (input.location !== undefined)
      patch.location = input.location?.trim() || null;
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;
    if (input.warrantyEndDate !== undefined)
      patch.warranty_end_date = input.warrantyEndDate || null;
    if (input.warrantyTerm !== undefined)
      patch.warranty_term = input.warrantyTerm?.trim() || null;

    const { data, error } = await supabase
      .from("assets")
      .update(patch)
      .eq("id", assetId)
      .eq("property_id", propertyId)
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not update asset.");
    const asset = assetFromRow(data as AssetRow);
    if (input.category !== undefined) {
      await cloudRememberLabelQuiet(
        propertyId,
        "asset_category",
        asset.category,
      );
    }
    await maybeCloudRecallCheckAfterAssetSave(propertyId, asset);
    return { asset };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not update asset.");
  }
}

export async function cloudDeleteAsset(
  _accessToken: string,
  propertyId: string,
  assetId: string,
): Promise<{ ok: boolean }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { error } = await supabase
      .from("assets")
      .delete()
      .eq("id", assetId)
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not delete asset.");
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not delete asset.");
  }
}

type HomeFactRow = {
  id: string;
  property_id: string;
  topic: string;
  value: string;
  location: string | null;
  notes: string | null;
  provenance: "homeowner" | "contractor";
  source_document_id: string | null;
  created_at: string;
  updated_at: string;
};

function homeFactFromRow(row: HomeFactRow): PublicHomeFact {
  return {
    id: row.id,
    propertyId: row.property_id,
    topic: row.topic,
    value: row.value,
    location: row.location,
    notes: row.notes,
    provenance: row.provenance,
    sourceDocumentId: row.source_document_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function cloudListHomeFacts(
  _accessToken: string,
  propertyId: string,
): Promise<{ facts: PublicHomeFact[]; propertyId: string }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("home_facts")
      .select("*")
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false });
    if (error) mapCloudError(error, "Could not load home facts.");
    return {
      facts: ((data as HomeFactRow[]) ?? []).map(homeFactFromRow),
      propertyId,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load home facts.");
  }
}

export async function cloudGetHomeFact(
  _accessToken: string,
  propertyId: string,
  factId: string,
): Promise<{ fact: PublicHomeFact }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("home_facts")
      .select("*")
      .eq("id", factId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) mapCloudError(error, "Could not load home fact.");
    if (!data) throw new ApiError("Home fact not found.", "client", 404);
    return { fact: homeFactFromRow(data as HomeFactRow) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load home fact.");
  }
}

export async function cloudCreateHomeFact(
  _accessToken: string,
  propertyId: string,
  input: CreateHomeFactInput,
): Promise<{ fact: PublicHomeFact }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const topic = input.topic.trim();
    const value = input.value.trim();
    if (!topic) throw new ApiError("Topic is required.", "client", 400);
    if (!value) throw new ApiError("Value is required.", "client", 400);
    const { data, error } = await supabase
      .from("home_facts")
      .insert({
        property_id: propertyId,
        topic,
        value,
        location: input.location?.trim() || null,
        notes: input.notes?.trim() || null,
        provenance:
          input.provenance === "contractor" ? "contractor" : "homeowner",
        source_document_id: input.sourceDocumentId ?? null,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not save home fact.");
    const fact = homeFactFromRow(data as HomeFactRow);
    await cloudRememberLabelQuiet(propertyId, "home_fact_topic", fact.topic);
    return { fact };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not save home fact.");
  }
}

export async function cloudUpdateHomeFact(
  _accessToken: string,
  propertyId: string,
  factId: string,
  input: UpdateHomeFactInput,
): Promise<{ fact: PublicHomeFact }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (input.topic !== undefined) patch.topic = input.topic.trim();
    if (input.value !== undefined) patch.value = input.value.trim();
    if (input.location !== undefined)
      patch.location = input.location?.trim() || null;
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;
    if (input.provenance !== undefined) {
      patch.provenance =
        input.provenance === "contractor" ? "contractor" : "homeowner";
    }
    if (input.sourceDocumentId !== undefined) {
      patch.source_document_id = input.sourceDocumentId;
    }
    const { data, error } = await supabase
      .from("home_facts")
      .update(patch)
      .eq("id", factId)
      .eq("property_id", propertyId)
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not update home fact.");
    const fact = homeFactFromRow(data as HomeFactRow);
    if (input.topic !== undefined) {
      await cloudRememberLabelQuiet(propertyId, "home_fact_topic", fact.topic);
    }
    return { fact };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not update home fact.");
  }
}

export async function cloudDeleteHomeFact(
  _accessToken: string,
  propertyId: string,
  factId: string,
): Promise<{ ok: boolean }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { error } = await supabase
      .from("home_facts")
      .delete()
      .eq("id", factId)
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not delete home fact.");
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not delete home fact.");
  }
}

export async function cloudListDocuments(
  _accessToken: string,
  propertyId: string,
  options?: { assetId?: string; propertyOnly?: boolean },
): Promise<{ documents: PublicDocument[]; propertyId: string }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    let query = supabase
      .from("documents")
      .select("*")
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false });
    if (options?.assetId) query = query.eq("asset_id", options.assetId);
    if (options?.propertyOnly) query = query.is("asset_id", null);
    const { data, error } = await query;
    if (error) mapCloudError(error, "Could not load documents.");
    return {
      documents: ((data as DocumentRow[]) ?? []).map(documentFromRow),
      propertyId,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load documents.");
  }
}

export async function cloudUploadDocument(
  _accessToken: string,
  propertyId: string,
  input: {
    uri: string;
    name: string;
    mimeType: string;
    title: string;
    docType: DocumentType;
    documentDate?: string | null;
    assetId?: string | null;
  },
): Promise<{ document: PublicDocument }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const documentId = newUuid();
    const safeName = input.name.replace(/[^\w.\-()+ ]+/g, "_") || "file";
    const storageKey = `${propertyId}/${documentId}/${safeName}`;

    const fileRes = await fetch(input.uri);
    if (!fileRes.ok) {
      throw new ApiError("Could not read the selected file.", "client");
    }
    const blob = await fileRes.blob();

    const { error: uploadError } = await supabase.storage
      .from("documents")
      .upload(storageKey, blob, {
        contentType: input.mimeType || "application/octet-stream",
        upsert: false,
      });
    if (uploadError) mapCloudError(uploadError, "Could not upload file.");

    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("documents")
      .insert({
        id: documentId,
        property_id: propertyId,
        asset_id: input.assetId || null,
        title: input.title.trim(),
        doc_type: input.docType,
        document_date: input.documentDate?.trim() || null,
        source: "user",
        mime_type: input.mimeType || "application/octet-stream",
        original_filename: safeName,
        storage_key: storageKey,
        byte_size: blob.size,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) {
      await supabase.storage.from("documents").remove([storageKey]);
      mapCloudError(error, "Could not save document.");
    }
    const document = documentFromRow(data as DocumentRow);
    await cloudRememberLabelQuiet(
      propertyId,
      "document_type",
      document.docType,
    );
    return { document };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not upload document.");
  }
}

export async function cloudDeleteDocument(
  _accessToken: string,
  propertyId: string,
  documentId: string,
): Promise<{ ok: boolean }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("documents")
      .select("storage_key")
      .eq("id", documentId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) mapCloudError(error, "Could not delete document.");
    if (!data) throw new ApiError("Document not found.", "client", 404);
    const storageKey = (data as { storage_key: string }).storage_key;
    const { error: delError } = await supabase
      .from("documents")
      .delete()
      .eq("id", documentId)
      .eq("property_id", propertyId);
    if (delError) mapCloudError(delError, "Could not delete document.");
    await supabase.storage.from("documents").remove([storageKey]);
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not delete document.");
  }
}

/** Signed URL for sharing/viewing a private Storage object. */
export async function cloudDocumentDownloadUrl(
  propertyId: string,
  documentId: string,
): Promise<string> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("documents")
      .select("storage_key")
      .eq("id", documentId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) mapCloudError(error, "Could not open document.");
    if (!data) throw new ApiError("Document not found.", "client", 404);
    const storageKey = (data as { storage_key: string }).storage_key;
    const { data: signed, error: signError } = await supabase.storage
      .from("documents")
      .createSignedUrl(storageKey, 60 * 10);
    if (signError || !signed?.signedUrl) {
      mapCloudError(signError ?? new Error("signed url"), "Could not open document.");
    }
    return signed!.signedUrl;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not open document.");
  }
}

const CLOUD_REMINDER_TEMPLATES: ReminderTemplate[] = [
  {
    id: "hvac-filter",
    category: "hvac",
    title: "Replace air filter",
    recurrence: "quarterly",
    defaultDueInDays: 7,
    notes: "Check filter size before buying a replacement.",
  },
  {
    id: "hvac-tuneup",
    category: "hvac",
    title: "Annual HVAC tune-up",
    recurrence: "yearly",
    defaultDueInDays: 30,
    notes: null,
  },
  {
    id: "water-heater-flush",
    category: "water_heater",
    title: "Flush water heater",
    recurrence: "yearly",
    defaultDueInDays: 30,
    notes: null,
  },
  {
    id: "generator-test",
    category: "generator",
    title: "Test generator",
    recurrence: "monthly",
    defaultDueInDays: 14,
    notes: null,
  },
  {
    id: "dryer-vent",
    category: "appliance",
    title: "Clean dryer vent",
    recurrence: "yearly",
    defaultDueInDays: 21,
    notes: null,
  },
  {
    id: "roof-gutters",
    category: "roof",
    title: "Inspect roof and gutters",
    recurrence: "yearly",
    defaultDueInDays: 45,
    notes: null,
  },
  {
    id: "smoke-co",
    category: "electrical",
    title: "Test smoke / CO detectors",
    recurrence: "monthly",
    defaultDueInDays: 7,
    notes: null,
  },
  {
    id: "generic-service",
    category: "any",
    title: "Service check",
    recurrence: "yearly",
    defaultDueInDays: 30,
    notes: null,
  },
];

export async function cloudListReminderTemplates(
  _accessToken: string,
  _propertyId: string,
  category?: AssetCategory,
): Promise<{ templates: ReminderTemplate[] }> {
  const templates = category
    ? CLOUD_REMINDER_TEMPLATES.filter(
        (t) => t.category === category || t.category === "any",
      )
    : CLOUD_REMINDER_TEMPLATES;
  return { templates };
}

export async function cloudListReminders(
  _accessToken: string,
  propertyId: string,
  options?: { assetId?: string; includeCompleted?: boolean },
): Promise<{ reminders: PublicReminder[]; propertyId: string }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    let query = supabase
      .from("reminders")
      .select("*")
      .eq("property_id", propertyId)
      .order("due_date", { ascending: true });
    if (options?.assetId) query = query.eq("asset_id", options.assetId);
    if (!options?.includeCompleted) query = query.eq("status", "active");
    const { data, error } = await query;
    if (error) mapCloudError(error, "Could not load reminders.");
    const rows = (data as ReminderRow[]) ?? [];
    const assetIds = [...new Set(rows.map((r) => r.asset_id))];
    let nameById = new Map<string, string>();
    if (assetIds.length) {
      const { data: assets } = await supabase
        .from("assets")
        .select("id, name")
        .in("id", assetIds);
      nameById = new Map(
        ((assets as { id: string; name: string }[]) ?? []).map((a) => [
          a.id,
          a.name,
        ]),
      );
    }
    return {
      reminders: rows.map((r) =>
        reminderFromRow(r, nameById.get(r.asset_id) ?? null),
      ),
      propertyId,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load reminders.");
  }
}

export async function cloudCreateReminder(
  _accessToken: string,
  propertyId: string,
  input: CreateReminderInput,
): Promise<{ reminder: PublicReminder }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("reminders")
      .insert({
        property_id: propertyId,
        asset_id: input.assetId,
        title: input.title.trim(),
        notes: input.notes?.trim() || null,
        due_date: input.dueDate,
        recurrence: input.recurrence,
        status: "active",
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not create reminder.");
    const row = data as ReminderRow;
    const { data: asset } = await supabase
      .from("assets")
      .select("name")
      .eq("id", row.asset_id)
      .maybeSingle();
    return {
      reminder: reminderFromRow(
        row,
        (asset as { name: string } | null)?.name ?? null,
      ),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not create reminder.");
  }
}

function addRecurrence(dueDate: string, recurrence: PublicReminder["recurrence"]): string {
  const [y, m, d] = dueDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (recurrence === "monthly") date.setUTCMonth(date.getUTCMonth() + 1);
  else if (recurrence === "quarterly") date.setUTCMonth(date.getUTCMonth() + 3);
  else if (recurrence === "yearly") date.setUTCFullYear(date.getUTCFullYear() + 1);
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export async function cloudCompleteReminder(
  _accessToken: string,
  propertyId: string,
  reminderId: string,
  note?: string | null,
): Promise<{ reminder: PublicReminder }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data: existing, error: readError } = await supabase
      .from("reminders")
      .select("*")
      .eq("id", reminderId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (readError) mapCloudError(readError, "Could not complete reminder.");
    if (!existing) throw new ApiError("Reminder not found.", "client", 404);
    const row = existing as ReminderRow;
    const now = new Date().toISOString();
    await supabase.from("reminder_completions").insert({
      reminder_id: reminderId,
      property_id: propertyId,
      completed_at: now,
      due_date_at_completion: row.due_date,
      note: note?.trim() || null,
    });

    const nextDue =
      row.recurrence === "none"
        ? null
        : addRecurrence(row.due_date, row.recurrence);
    const patch =
      nextDue == null
        ? {
            status: "completed" as const,
            last_completed_at: now,
            updated_at: now,
          }
        : {
            due_date: nextDue,
            last_completed_at: now,
            status: "active" as const,
            updated_at: now,
          };

    const { data, error } = await supabase
      .from("reminders")
      .update(patch)
      .eq("id", reminderId)
      .eq("property_id", propertyId)
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not complete reminder.");
    return { reminder: reminderFromRow(data as ReminderRow) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not complete reminder.");
  }
}

export async function cloudUpdateReminder(
  _accessToken: string,
  propertyId: string,
  reminderId: string,
  input: UpdateReminderInput,
): Promise<{ reminder: PublicReminder }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (input.title !== undefined) patch.title = input.title.trim();
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;
    if (input.dueDate !== undefined) patch.due_date = input.dueDate;
    if (input.recurrence !== undefined) patch.recurrence = input.recurrence;
    const { data, error } = await supabase
      .from("reminders")
      .update(patch)
      .eq("id", reminderId)
      .eq("property_id", propertyId)
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not update reminder.");
    return { reminder: reminderFromRow(data as ReminderRow) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not update reminder.");
  }
}

export async function cloudDeleteReminder(
  _accessToken: string,
  propertyId: string,
  reminderId: string,
): Promise<{ ok: boolean }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { error } = await supabase
      .from("reminders")
      .delete()
      .eq("id", reminderId)
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not delete reminder.");
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not delete reminder.");
  }
}

export async function cloudReminderHistory(
  _accessToken: string,
  propertyId: string,
  reminderId: string,
): Promise<{ completions: PublicReminderCompletion[] }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("reminder_completions")
      .select("*")
      .eq("reminder_id", reminderId)
      .eq("property_id", propertyId)
      .order("completed_at", { ascending: false });
    if (error) mapCloudError(error, "Could not load history.");
    return {
      completions: ((data as Array<Record<string, unknown>>) ?? []).map(
        (row) => ({
          id: String(row.id),
          reminderId: String(row.reminder_id),
          completedAt: String(row.completed_at),
          dueDateAtCompletion: String(row.due_date_at_completion),
          note: (row.note as string | null) ?? null,
        }),
      ),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load history.");
  }
}

export async function cloudGetNotificationPreferences(
  _accessToken: string,
): Promise<{
  preferences: {
    remindersEnabled: boolean;
    recallsEnabled: boolean;
    contractorSubmitsEnabled: boolean;
    reminderLeadDays: number;
    pushEnabled: boolean;
    inAppEnabled: boolean;
  };
}> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("notification_preferences")
      .select("*")
      .eq("user_id", session.user.id)
      .maybeSingle();
    if (error) mapCloudError(error, "Could not load preferences.");
    const row = data as Record<string, unknown> | null;
    return {
      preferences: {
        remindersEnabled: Boolean(row?.reminders_enabled ?? true),
        recallsEnabled: Boolean(row?.recalls_enabled ?? true),
        contractorSubmitsEnabled: Boolean(
          row?.contractor_submits_enabled ?? true,
        ),
        reminderLeadDays: Number(row?.reminder_lead_days ?? 3),
        pushEnabled: Boolean(row?.push_enabled ?? true),
        inAppEnabled: Boolean(row?.in_app_enabled ?? true),
      },
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load preferences.");
  }
}

export async function cloudUpdateNotificationPreferences(
  _accessToken: string,
  input: Partial<{
    remindersEnabled: boolean;
    recallsEnabled: boolean;
    contractorSubmitsEnabled: boolean;
    reminderLeadDays: number;
    pushEnabled: boolean;
    inAppEnabled: boolean;
  }>,
): Promise<{
  preferences: {
    remindersEnabled: boolean;
    recallsEnabled: boolean;
    contractorSubmitsEnabled: boolean;
    reminderLeadDays: number;
    pushEnabled: boolean;
    inAppEnabled: boolean;
  };
}> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (input.remindersEnabled !== undefined)
      patch.reminders_enabled = input.remindersEnabled;
    if (input.recallsEnabled !== undefined)
      patch.recalls_enabled = input.recallsEnabled;
    if (input.contractorSubmitsEnabled !== undefined)
      patch.contractor_submits_enabled = input.contractorSubmitsEnabled;
    if (input.reminderLeadDays !== undefined)
      patch.reminder_lead_days = input.reminderLeadDays;
    if (input.pushEnabled !== undefined) patch.push_enabled = input.pushEnabled;
    if (input.inAppEnabled !== undefined)
      patch.in_app_enabled = input.inAppEnabled;

    const { error } = await supabase.from("notification_preferences").upsert(
      { user_id: session.user.id, ...patch },
      { onConflict: "user_id" },
    );
    if (error) mapCloudError(error, "Could not save preferences.");
    return cloudGetNotificationPreferences(_accessToken);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not save preferences.");
  }
}

export async function cloudListNotifications(
  _accessToken: string,
  options?: { unreadOnly?: boolean },
): Promise<{
  notifications: Array<{
    id: string;
    propertyId: string | null;
    kind: string;
    title: string;
    body: string;
    relatedReminderId: string | null;
    relatedAssetId: string | null;
    relatedEntityId: string | null;
    readAt: string | null;
    createdAt: string;
  }>;
}> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    let query = supabase
      .from("notifications")
      .select("*")
      .eq("user_id", session.user.id)
      .order("created_at", { ascending: false });
    if (options?.unreadOnly) query = query.is("read_at", null);
    const { data, error } = await query;
    if (error) mapCloudError(error, "Could not load notifications.");
    return {
      notifications: ((data as Array<Record<string, unknown>>) ?? []).map(
        (row) => ({
          id: String(row.id),
          propertyId: (row.property_id as string | null) ?? null,
          kind: String(row.kind),
          title: String(row.title),
          body: String(row.body),
          relatedReminderId: (row.related_reminder_id as string | null) ?? null,
          relatedAssetId: (row.related_asset_id as string | null) ?? null,
          relatedEntityId: (row.related_entity_id as string | null) ?? null,
          readAt: (row.read_at as string | null) ?? null,
          createdAt: String(row.created_at),
        }),
      ),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load notifications.");
  }
}

export async function cloudMarkNotificationRead(
  _accessToken: string,
  notificationId: string,
): Promise<{ ok: boolean }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const { error } = await supabase
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", notificationId)
      .eq("user_id", session.user.id);
    if (error) mapCloudError(error, "Could not mark read.");
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not mark read.");
  }
}

export async function cloudMarkAllNotificationsRead(
  _accessToken: string,
): Promise<{ ok: boolean }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const { error } = await supabase
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("user_id", session.user.id)
      .is("read_at", null);
    if (error) mapCloudError(error, "Could not mark all read.");
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not mark all read.");
  }
}

export async function cloudRegisterPushDevice(
  _accessToken: string,
  input: {
    expoPushToken: string;
    platform?: string | null;
    deviceName?: string | null;
  },
): Promise<{ ok: boolean }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const { error } = await supabase.from("push_devices").upsert(
      {
        user_id: session.user.id,
        expo_push_token: input.expoPushToken,
        platform: input.platform ?? null,
        device_name: input.deviceName ?? null,
        updated_at: now,
      },
      { onConflict: "expo_push_token" },
    );
    if (error) mapCloudError(error, "Could not register device.");
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not register device.");
  }
}

type RecallNoticeRow = {
  id: string;
  external_id: string;
  source: string;
  title: string;
  summary: string;
  hazard: string | null;
  manufacturer: string;
  model: string;
  serial_pattern: string | null;
  product_type: string | null;
  recall_date: string | null;
  source_url: string | null;
};

type AssetRecallAlertRow = {
  id: string;
  property_id: string;
  asset_id: string;
  recall_notice_id: string;
  status: "open" | "acknowledged" | "dismissed";
  matched_on: "manufacturer_model" | "manufacturer_model_serial";
  notified_at: string | null;
  acknowledged_at: string | null;
  dismissed_at: string | null;
  created_at: string;
  updated_at: string;
  assets?: { name: string } | null;
  recall_notices?: RecallNoticeRow | null;
};

function publicAlertFromCloudRow(row: AssetRecallAlertRow): import("./api").PublicAssetRecallAlert {
  const notice = row.recall_notices;
  return {
    id: row.id,
    propertyId: row.property_id,
    assetId: row.asset_id,
    assetName: row.assets?.name ?? null,
    status: row.status,
    matchedOn: row.matched_on,
    notifiedAt: row.notified_at,
    acknowledgedAt: row.acknowledged_at,
    dismissedAt: row.dismissed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    recall: {
      id: row.recall_notice_id,
      externalId: notice?.external_id ?? "",
      source: notice?.source ?? "cpsc_fixture",
      title: notice?.title ?? "Safety recall",
      summary: notice?.summary ?? "",
      hazard: notice?.hazard ?? null,
      manufacturer: notice?.manufacturer ?? "",
      model: notice?.model ?? "",
      recallDate: notice?.recall_date ?? null,
      sourceUrl: notice?.source_url ?? null,
    },
  };
}

export async function cloudListRecallAlerts(
  _accessToken: string,
  propertyId: string,
  options?: { assetId?: string; status?: "open" | "acknowledged" | "dismissed" | "all" },
): Promise<{ alerts: import("./api").PublicAssetRecallAlert[] }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    let query = supabase
      .from("asset_recall_alerts")
      .select("*, assets(name), recall_notices(*)")
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false });
    if (options?.assetId) query = query.eq("asset_id", options.assetId);
    if (options?.status && options.status !== "all") {
      query = query.eq("status", options.status);
    }
    const { data, error } = await query;
    if (error) mapCloudError(error, "Could not load recall alerts.");
    return {
      alerts: ((data as AssetRecallAlertRow[]) ?? []).map(publicAlertFromCloudRow),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load recall alerts.");
  }
}

export async function cloudAcknowledgeRecallAlert(
  _accessToken: string,
  propertyId: string,
  alertId: string,
): Promise<{ alert: import("./api").PublicAssetRecallAlert }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const { error } = await supabase
      .from("asset_recall_alerts")
      .update({
        status: "acknowledged",
        acknowledged_at: now,
        dismissed_at: null,
        updated_at: now,
      })
      .eq("id", alertId)
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not acknowledge recall.");
    const listed = await cloudListRecallAlerts(_accessToken, propertyId);
    const alert = listed.alerts.find((a) => a.id === alertId);
    if (!alert) throw new ApiError("Recall alert not found.", "client", 404);
    return { alert };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not acknowledge recall.");
  }
}

export async function cloudDismissRecallAlert(
  _accessToken: string,
  propertyId: string,
  alertId: string,
): Promise<{ alert: import("./api").PublicAssetRecallAlert }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const { error } = await supabase
      .from("asset_recall_alerts")
      .update({
        status: "dismissed",
        dismissed_at: now,
        updated_at: now,
      })
      .eq("id", alertId)
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not dismiss recall.");
    const listed = await cloudListRecallAlerts(_accessToken, propertyId);
    const alert = listed.alerts.find((a) => a.id === alertId);
    if (!alert) throw new ApiError("Recall alert not found.", "client", 404);
    return { alert };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not dismiss recall.");
  }
}

/**
 * After the homeowner saves manufacturer+model, match free public lists for
 * that home. Best-effort only — never blocks asset create/update, never invents
 * assets/docs (alerts + in-app notices only).
 */
async function maybeCloudRecallCheckAfterAssetSave(
  propertyId: string,
  asset: PublicAsset,
): Promise<void> {
  if (!asset.manufacturer?.trim() || !asset.model?.trim()) return;
  try {
    await cloudRunRecallCheck("", propertyId);
  } catch {
    // Swallow: asset save already succeeded; Check safety recalls remains.
  }
}

/**
 * Cloud-path recall match using fixture public lists (no LAN API).
 * Upserts notices, creates alerts, writes in-app notifications, and
 * requests Expo push via edge `send-push` when prefs allow (secret stays
 * server-side). Does not write assets/documents — alerts only, RLS-scoped.
 */
export async function cloudRunRecallCheck(
  _accessToken: string,
  propertyIdFilter?: string,
): Promise<{
  ok: boolean;
  result: {
    mode: string;
    catalogSize: number;
    assetsScanned: number;
    matchesFound: number;
    alertsCreated: number;
    alertsExisting: number;
    notificationsCreated: number;
    pushesAttempted: number;
  };
  unreadCount: number;
  openCount?: number;
}> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const { matchMobileRecallFixtures, MOBILE_RECALL_FIXTURES } = await import(
      "./recallFixtures"
    );

    const result = {
      mode: "fixture",
      catalogSize: MOBILE_RECALL_FIXTURES.length,
      assetsScanned: 0,
      matchesFound: 0,
      alertsCreated: 0,
      alertsExisting: 0,
      notificationsCreated: 0,
      pushesAttempted: 0,
    };

    // Seed / refresh fixture notices (idempotent by source+external_id).
    // Upsert avoids select-then-insert races when two accounts check at once.
    const noticeIdByExternal = new Map<string, string>();
    for (const entry of MOBILE_RECALL_FIXTURES) {
      const now = new Date().toISOString();
      const { data: upserted, error } = await supabase
        .from("recall_notices")
        .upsert(
          {
            external_id: entry.externalId,
            source: entry.source,
            title: entry.title,
            summary: entry.summary,
            hazard: entry.hazard,
            manufacturer: entry.manufacturer,
            model: entry.model,
            serial_pattern: entry.serialPattern,
            product_type: entry.productType,
            recall_date: entry.recallDate,
            source_url: entry.sourceUrl,
            updated_at: now,
          },
          { onConflict: "source,external_id" },
        )
        .select("id")
        .single();
      if (error) {
        // Race / missing return: re-read by natural key.
        const { data: existing, error: readErr } = await supabase
          .from("recall_notices")
          .select("id")
          .eq("source", entry.source)
          .eq("external_id", entry.externalId)
          .maybeSingle();
        if (readErr || !existing?.id) {
          mapCloudError(error, "Could not store recall notice.");
        }
        noticeIdByExternal.set(entry.externalId, String(existing!.id));
        continue;
      }
      noticeIdByExternal.set(entry.externalId, String(upserted.id));
    }

    let propQuery = supabase
      .from("properties")
      .select("id")
      .eq("owner_user_id", session.user.id);
    if (propertyIdFilter) propQuery = propQuery.eq("id", propertyIdFilter);
    const { data: props, error: propErr } = await propQuery;
    if (propErr) mapCloudError(propErr, "Could not load homes.");
    const propertyIds = ((props as Array<{ id: string }>) ?? []).map((p) => p.id);

    const { data: prefsRow } = await supabase
      .from("notification_preferences")
      .select("recalls_enabled, in_app_enabled, push_enabled")
      .eq("user_id", session.user.id)
      .maybeSingle();
    const recallsEnabled = prefsRow?.recalls_enabled !== false;
    const inAppEnabled = prefsRow?.in_app_enabled !== false;
    const pushEnabled = prefsRow?.push_enabled !== false;

    for (const propertyId of propertyIds) {
      const { data: assets, error: assetErr } = await supabase
        .from("assets")
        .select("id, name, manufacturer, model, serial, property_id")
        .eq("property_id", propertyId);
      if (assetErr) mapCloudError(assetErr, "Could not load assets.");

      for (const asset of (assets as AssetRow[]) ?? []) {
        result.assetsScanned += 1;
        const hits = matchMobileRecallFixtures({
          manufacturer: asset.manufacturer,
          model: asset.model,
          serial: asset.serial,
        });
        result.matchesFound += hits.length;

        for (const hit of hits) {
          const noticeId = noticeIdByExternal.get(hit.entry.externalId);
          if (!noticeId) continue;

          const { data: existingAlert } = await supabase
            .from("asset_recall_alerts")
            .select("id, notified_at")
            .eq("asset_id", asset.id)
            .eq("recall_notice_id", noticeId)
            .maybeSingle();

          let alertId: string;
          let notifiedAt: string | null = existingAlert?.notified_at ?? null;
          if (existingAlert?.id) {
            result.alertsExisting += 1;
            alertId = String(existingAlert.id);
          } else {
            const now = new Date().toISOString();
            const { data: created, error: createErr } = await supabase
              .from("asset_recall_alerts")
              .insert({
                property_id: propertyId,
                asset_id: asset.id,
                recall_notice_id: noticeId,
                status: "open",
                matched_on: hit.matchedOn,
                created_at: now,
                updated_at: now,
              })
              .select("id, notified_at")
              .single();
            if (createErr) {
              if (!isUniqueViolation(createErr)) {
                mapCloudError(createErr, "Could not create recall alert.");
              }
              const { data: raced, error: racedErr } = await supabase
                .from("asset_recall_alerts")
                .select("id, notified_at")
                .eq("asset_id", asset.id)
                .eq("recall_notice_id", noticeId)
                .maybeSingle();
              if (racedErr || !raced?.id) {
                mapCloudError(createErr, "Could not create recall alert.");
              }
              result.alertsExisting += 1;
              alertId = String(raced!.id);
              notifiedAt = raced!.notified_at ?? null;
            } else {
              alertId = String(created.id);
              notifiedAt = created.notified_at ?? null;
              result.alertsCreated += 1;
            }
          }

          // Prefs: Safety recall alerts must be on. Then in-app and/or push.
          if (!notifiedAt && recallsEnabled && (inAppEnabled || pushEnabled)) {
            const now = new Date().toISOString();
            const dedupe = `recall_alert:${alertId}:${asset.id}`;
            const title = `Safety recall: ${asset.name}`;
            const body = `${hit.entry.title}. Open the asset to acknowledge or dismiss.`;
            let notificationId: string | null = null;
            let notified = false;
            const initialPushStatus = pushEnabled ? "pending" : "skipped";

            if (inAppEnabled) {
              const { data: noteRow, error: noteErr } = await supabase
                .from("notifications")
                .upsert(
                  {
                    user_id: session.user.id,
                    property_id: propertyId,
                    kind: "recall_alert",
                    title,
                    body,
                    related_asset_id: asset.id,
                    related_entity_id: alertId,
                    dedupe_key: dedupe,
                    push_status: initialPushStatus,
                    created_at: now,
                  },
                  { onConflict: "user_id,dedupe_key" },
                )
                .select("id")
                .single();
              if (noteErr) {
                console.error(
                  "[cloud:recalls] in-app notice failed",
                  noteErr.message,
                );
              } else if (noteRow?.id) {
                notificationId = String(noteRow.id);
                result.notificationsCreated += 1;
                notified = true;
              }
            }

            if (pushEnabled) {
              result.pushesAttempted += 1;
              try {
                const { invokeSendPush } = await import("./pushEdge");
                await invokeSendPush({
                  kind: "recall_alert",
                  title,
                  body,
                  notificationId,
                  propertyId,
                  relatedAssetId: asset.id,
                  relatedEntityId: alertId,
                });
                notified = true;
              } catch (pushErr) {
                console.error(
                  "[cloud:recalls] push edge failed",
                  pushErr instanceof Error ? pushErr.message : pushErr,
                );
                if (notificationId) {
                  await supabase
                    .from("notifications")
                    .update({
                      push_status: "failed",
                      push_sent_at: now,
                    })
                    .eq("id", notificationId)
                    .eq("user_id", session.user.id);
                }
                // In-app notice (if any) still counts; do not throw.
                if (notificationId) notified = true;
              }
            }

            if (notified) {
              await supabase
                .from("asset_recall_alerts")
                .update({ notified_at: now, updated_at: now })
                .eq("id", alertId);
            }
          }
        }
      }
    }

    const listed = await cloudListNotifications(_accessToken);
    const unreadCount = listed.notifications.filter((n) => !n.readAt).length;
    let openCount: number | undefined;
    if (propertyIdFilter) {
      const open = await cloudListRecallAlerts(_accessToken, propertyIdFilter, {
        status: "open",
      });
      openCount = open.alerts.length;
    }

    return { ok: true, result, unreadCount, openCount };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not check recalls.");
  }
}

/**
 * Upload a plain-text / binary document from in-memory bytes (AI confirm path).
 * Source defaults to ai_fetched — homeowner already confirmed in the UI.
 */
export async function cloudCreateDocumentFromBytes(
  propertyId: string,
  input: {
    title: string;
    docType: DocumentType;
    documentDate?: string | null;
    assetId?: string | null;
    source?: "user" | "ai_fetched" | "contractor";
    mimeType: string;
    originalFilename: string;
    bytes: Uint8Array;
  },
): Promise<{ document: PublicDocument }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const documentId = newUuid();
    const safeName =
      input.originalFilename.replace(/[^\w.\-()+ ]+/g, "_") || "file.txt";
    const storageKey = `${propertyId}/${documentId}/${safeName}`;

    const { error: uploadError } = await supabase.storage
      .from("documents")
      .upload(storageKey, input.bytes, {
        contentType: input.mimeType || "text/plain",
        upsert: false,
      });
    if (uploadError) mapCloudError(uploadError, "Could not upload file.");

    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("documents")
      .insert({
        id: documentId,
        property_id: propertyId,
        asset_id: input.assetId || null,
        title: input.title.trim(),
        doc_type: input.docType,
        document_date: input.documentDate?.trim() || null,
        source: input.source ?? "ai_fetched",
        mime_type: input.mimeType || "text/plain",
        original_filename: safeName,
        storage_key: storageKey,
        byte_size: input.bytes.byteLength,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) {
      await supabase.storage.from("documents").remove([storageKey]);
      mapCloudError(error, "Could not save document.");
    }
    const document = documentFromRow(data as DocumentRow);
    await cloudRememberLabelQuiet(
      propertyId,
      "document_type",
      document.docType,
    );
    return { document };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not save document.");
  }
}

// ---------------------------------------------------------------------------
// Contractor invite links + pending submissions (Path B — non-LightLift)
// ---------------------------------------------------------------------------

export type ContractorInviteDraftAsset = {
  name: string;
  category: string;
  manufacturer: string | null;
  model: string | null;
  notes: string | null;
};

export type ContractorInviteDraft = {
  summary: string;
  workPerformed: string;
  contractorName: string | null;
  workDate: string | null;
  assetsSuggested: ContractorInviteDraftAsset[];
  materials: string[];
  followUps: string[];
};

export type PublicContractorInvite = {
  id: string;
  propertyId: string;
  label: string | null;
  token: string;
  inviteUrl: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};

export type PublicContractorSubmissionMedia = {
  id: string;
  kind: "photo" | "audio" | "other";
  mimeType: string;
  originalFilename: string;
  byteSize: number;
  createdAt: string;
  signedUrl: string | null;
};

export type PublicContractorSubmission = {
  id: string;
  inviteId: string;
  propertyId: string;
  status: "pending" | "approved" | "declined";
  contractorName: string | null;
  companyName: string | null;
  phone: string | null;
  email: string | null;
  servicesOffered: string[];
  notesText: string | null;
  draft: ContractorInviteDraft;
  aiMode: "mock" | "live";
  reviewedAt: string | null;
  createdAt: string;
  media: PublicContractorSubmissionMedia[];
};

export type PublicHomeContractorWork = {
  id: string;
  contractorId: string;
  propertyId: string;
  submissionId: string | null;
  summary: string;
  workPerformed: string | null;
  workDate: string | null;
  createdAt: string;
};

export type PublicHomeContractor = {
  id: string;
  propertyId: string;
  displayName: string;
  companyName: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  servicesOffered: string[];
  notes: string | null;
  lastWorkedAt: string | null;
  createdAt: string;
  updatedAt: string;
  work: PublicHomeContractorWork[];
};

type InviteRow = {
  id: string;
  property_id: string;
  label: string | null;
  token: string;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

type SubmissionRow = {
  id: string;
  invite_id: string;
  property_id: string;
  status: "pending" | "approved" | "declined";
  contractor_name: string | null;
  company_name: string | null;
  phone: string | null;
  email: string | null;
  services_offered: string[] | null;
  notes_text: string | null;
  draft_json: ContractorInviteDraft | Record<string, unknown>;
  ai_mode: "mock" | "live";
  reviewed_at: string | null;
  created_at: string;
};

type HomeContractorRow = {
  id: string;
  property_id: string;
  display_name: string;
  company_name: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  services_offered: string[] | null;
  notes: string | null;
  last_worked_at: string | null;
  created_at: string;
  updated_at: string;
};

type HomeContractorWorkRow = {
  id: string;
  contractor_id: string;
  property_id: string;
  submission_id: string | null;
  summary: string;
  work_performed: string | null;
  work_date: string | null;
  created_at: string;
};

type MediaRow = {
  id: string;
  kind: "photo" | "audio" | "other";
  mime_type: string;
  original_filename: string;
  storage_key: string;
  byte_size: number;
  created_at: string;
};

/**
 * Contractor-facing HTML is on GitHub Pages (not the edge URL).
 * Supabase project hosts rewrite GET text/html → text/plain, so opening
 * /functions/v1/invite-submit in a browser shows source instead of a page.
 * Override with EXPO_PUBLIC_INVITE_LANDING_URL if the Pages URL changes.
 */
const DEFAULT_INVITE_LANDING_BASE = "https://silvs3427.github.io/home-asset/";

function inviteLandingBaseUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_INVITE_LANDING_URL?.trim();
  const raw = fromEnv || DEFAULT_INVITE_LANDING_BASE;
  return raw.endsWith("/") ? raw : `${raw}/`;
}

function inviteUrlForToken(token: string): string {
  const landing = new URL(inviteLandingBaseUrl());
  landing.searchParams.set("t", token);
  landing.searchParams.set("api", getSupabasePublicUrl());
  return landing.toString();
}

function inviteFromRow(row: InviteRow): PublicContractorInvite {
  return {
    id: row.id,
    propertyId: row.property_id,
    label: row.label,
    token: row.token,
    inviteUrl: inviteUrlForToken(row.token),
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

function normalizeDraft(raw: unknown): ContractorInviteDraft {
  const d = (raw && typeof raw === "object" ? raw : {}) as Partial<ContractorInviteDraft>;
  return {
    summary: String(d.summary ?? "Contractor submission").slice(0, 200),
    workPerformed: String(d.workPerformed ?? "").slice(0, 4000),
    contractorName: d.contractorName != null ? String(d.contractorName) : null,
    workDate: d.workDate != null ? String(d.workDate) : null,
    assetsSuggested: Array.isArray(d.assetsSuggested)
      ? d.assetsSuggested.map((a) => ({
          name: String(a?.name ?? "Installed item"),
          category: String(a?.category ?? "other"),
          manufacturer: a?.manufacturer != null ? String(a.manufacturer) : null,
          model: a?.model != null ? String(a.model) : null,
          notes: a?.notes != null ? String(a.notes) : null,
        }))
      : [],
    materials: Array.isArray(d.materials)
      ? d.materials.map((m) => String(m))
      : [],
    followUps: Array.isArray(d.followUps)
      ? d.followUps.map((f) => String(f))
      : [],
  };
}

function newInviteToken(): string {
  return `${newUuid()}${newUuid()}`.replace(/-/g, "");
}

export async function cloudCreateContractorInvite(
  _accessToken: string,
  propertyId: string,
  input: { label?: string | null; expiresInDays?: number | null } = {},
): Promise<{ invite: PublicContractorInvite }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date();
    const expiresInDays =
      input.expiresInDays === null
        ? null
        : Math.min(Math.max(input.expiresInDays ?? 14, 1), 90);
    const expiresAt =
      expiresInDays == null
        ? null
        : new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();
    const token = newInviteToken();
    const { data, error } = await supabase
      .from("contractor_invites")
      .insert({
        property_id: propertyId,
        created_by: session.user.id,
        token,
        label: input.label?.trim() || null,
        expires_at: expiresAt,
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
      })
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not create invite link.");
    return { invite: inviteFromRow(data as InviteRow) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not create invite link.");
  }
}

export async function cloudListContractorInvites(
  _accessToken: string,
  propertyId: string,
): Promise<{ invites: PublicContractorInvite[] }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("contractor_invites")
      .select("*")
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false });
    if (error) mapCloudError(error, "Could not load invite links.");
    return {
      invites: ((data as InviteRow[]) ?? []).map(inviteFromRow),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load invite links.");
  }
}

export async function cloudRevokeContractorInvite(
  _accessToken: string,
  propertyId: string,
  inviteId: string,
): Promise<{ invite: PublicContractorInvite }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("contractor_invites")
      .update({ revoked_at: now, updated_at: now })
      .eq("id", inviteId)
      .eq("property_id", propertyId)
      .is("revoked_at", null)
      .select("*")
      .maybeSingle();
    if (error) mapCloudError(error, "Could not revoke invite.");
    if (!data) throw new ApiError("Invite not found or already revoked.", "client", 404);
    return { invite: inviteFromRow(data as InviteRow) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not revoke invite.");
  }
}

async function loadSubmissionMedia(
  supabase: ReturnType<typeof requireSupabaseClient>,
  submissionId: string,
): Promise<PublicContractorSubmissionMedia[]> {
  const { data, error } = await supabase
    .from("contractor_submission_media")
    .select("*")
    .eq("submission_id", submissionId)
    .order("created_at", { ascending: true });
  if (error) mapCloudError(error, "Could not load submission media.");
  const rows = (data as MediaRow[]) ?? [];
  const out: PublicContractorSubmissionMedia[] = [];
  for (const row of rows) {
    let signedUrl: string | null = null;
    const { data: signed } = await supabase.storage
      .from("invite-media")
      .createSignedUrl(row.storage_key, 60 * 30);
    if (signed?.signedUrl) signedUrl = signed.signedUrl;
    out.push({
      id: row.id,
      kind: row.kind,
      mimeType: row.mime_type,
      originalFilename: row.original_filename,
      byteSize: row.byte_size,
      createdAt: row.created_at,
      signedUrl,
    });
  }
  return out;
}

function submissionFromRow(
  row: SubmissionRow,
  media: PublicContractorSubmissionMedia[],
): PublicContractorSubmission {
  return {
    id: row.id,
    inviteId: row.invite_id,
    propertyId: row.property_id,
    status: row.status,
    contractorName: row.contractor_name,
    companyName: row.company_name,
    phone: row.phone ?? null,
    email: row.email ?? null,
    servicesOffered: Array.isArray(row.services_offered)
      ? row.services_offered.map((s) => String(s))
      : [],
    notesText: row.notes_text,
    draft: normalizeDraft(row.draft_json),
    aiMode: row.ai_mode,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    media,
  };
}

function workFromRow(row: HomeContractorWorkRow): PublicHomeContractorWork {
  return {
    id: row.id,
    contractorId: row.contractor_id,
    propertyId: row.property_id,
    submissionId: row.submission_id,
    summary: row.summary,
    workPerformed: row.work_performed,
    workDate: row.work_date,
    createdAt: row.created_at,
  };
}

function contractorFromRow(
  row: HomeContractorRow,
  work: PublicHomeContractorWork[] = [],
): PublicHomeContractor {
  return {
    id: row.id,
    propertyId: row.property_id,
    displayName: row.display_name,
    companyName: row.company_name,
    phone: row.phone,
    email: row.email,
    website: row.website,
    servicesOffered: Array.isArray(row.services_offered)
      ? row.services_offered.map((s) => String(s))
      : [],
    notes: row.notes,
    lastWorkedAt: row.last_worked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    work,
  };
}

function normalizeServices(raw: string[] | string | null | undefined): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((s) => String(s).trim())
      .filter(Boolean)
      .slice(0, 20)
      .map((s) => s.slice(0, 80));
  }
  if (typeof raw === "string") {
    return raw
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20)
      .map((s) => s.slice(0, 80));
  }
  return [];
}

function mergeServices(a: string[], b: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...a, ...b]) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= 20) break;
  }
  return out;
}

export async function cloudListContractorSubmissions(
  _accessToken: string,
  propertyId: string,
  options: { status?: "pending" | "approved" | "declined" | "all" } = {},
): Promise<{ submissions: PublicContractorSubmission[] }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    let query = supabase
      .from("contractor_submissions")
      .select("*")
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false });
    if (options.status && options.status !== "all") {
      query = query.eq("status", options.status);
    }
    const { data, error } = await query;
    if (error) mapCloudError(error, "Could not load contractor submissions.");
    const rows = (data as SubmissionRow[]) ?? [];
    const submissions: PublicContractorSubmission[] = [];
    for (const row of rows) {
      const media = await loadSubmissionMedia(supabase, row.id);
      submissions.push(submissionFromRow(row, media));
    }
    return { submissions };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load contractor submissions.");
  }
}

export async function cloudGetContractorSubmission(
  _accessToken: string,
  propertyId: string,
  submissionId: string,
): Promise<{ submission: PublicContractorSubmission }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("contractor_submissions")
      .select("*")
      .eq("id", submissionId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) mapCloudError(error, "Could not load submission.");
    if (!data) throw new ApiError("Submission not found.", "client", 404);
    const media = await loadSubmissionMedia(supabase, submissionId);
    return {
      submission: submissionFromRow(data as SubmissionRow, media),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load submission.");
  }
}

export async function cloudDeclineContractorSubmission(
  _accessToken: string,
  propertyId: string,
  submissionId: string,
): Promise<{ submission: PublicContractorSubmission }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("contractor_submissions")
      .update({
        status: "declined",
        reviewed_at: now,
        reviewed_by: session.user.id,
        updated_at: now,
      })
      .eq("id", submissionId)
      .eq("property_id", propertyId)
      .eq("status", "pending")
      .select("*")
      .maybeSingle();
    if (error) mapCloudError(error, "Could not decline submission.");
    if (!data) {
      throw new ApiError(
        "Submission not found or already reviewed.",
        "client",
        404,
      );
    }
    const media = await loadSubmissionMedia(supabase, submissionId);
    return {
      submission: submissionFromRow(data as SubmissionRow, media),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not decline submission.");
  }
}

export async function cloudApproveContractorSubmission(
  accessToken: string,
  propertyId: string,
  submissionId: string,
  input: {
    selectedAssetIndexes: number[];
    storeSummaryDocument?: boolean;
  },
): Promise<{
  submission: PublicContractorSubmission;
  assets: PublicAsset[];
  summaryDocument: PublicDocument | null;
  privacy: { writes: boolean; confirmedByUser: boolean; note: string };
}> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const { submission } = await cloudGetContractorSubmission(
      accessToken,
      propertyId,
      submissionId,
    );
    if (submission.status !== "pending") {
      throw new ApiError(
        "This submission was already reviewed.",
        "client",
        409,
      );
    }

    // Directory upsert only after homeowner approve tap (privacy: no silent add).
    // Run before asset creates so Installer / vendor links to Past contractors.
    let directoryContractorId: string | null = null;
    try {
      const upserted = await upsertDirectoryFromApprovedSubmission(
        supabase,
        session.user.id,
        propertyId,
        submission,
      );
      directoryContractorId = upserted.contractorId;
    } catch (dirErr) {
      console.warn(
        JSON.stringify({
          msg: "home_contractor_directory_upsert_failed",
          propertyId,
          submissionId,
          error: dirErr instanceof Error ? dirErr.message : String(dirErr),
        }),
      );
    }

    const assets: PublicAsset[] = [];
    for (const index of [...new Set(input.selectedAssetIndexes)].sort(
      (a, b) => a - b,
    )) {
      const base = submission.draft.assetsSuggested[index];
      if (!base) continue;
      const contractorName =
        submission.contractorName ||
        submission.companyName ||
        submission.draft.contractorName ||
        null;
      const workDate =
        submission.draft.workDate &&
        /^\d{4}-\d{2}-\d{2}$/.test(submission.draft.workDate)
          ? submission.draft.workDate
          : null;
      // Keep homeowner open categories (e.g. "Pool gear"); do not coerce to legacy enum.
      const categoryRaw = (base.category || "Other").trim() || "Other";
      const created = await cloudCreateAsset(accessToken, propertyId, {
        name: base.name,
        category: categoryRaw.slice(0, 80),
        manufacturer: base.manufacturer,
        model: base.model,
        installerVendor: contractorName,
        installerContractorId: directoryContractorId,
        installDate: workDate,
        lastServicedAt: workDate,
        confirmedByContractorName: contractorName,
        notes: base.notes,
        provenance: "contractor",
      });
      assets.push(created.asset);
    }

    let summaryDocument: PublicDocument | null = null;
    if (input.storeSummaryDocument !== false) {
      const bodyText = [
        "HomeAsset contractor invite submission",
        "",
        `Summary: ${submission.draft.summary}`,
        "",
        "Work performed:",
        submission.draft.workPerformed,
        "",
        submission.contractorName
          ? `Contractor: ${submission.contractorName}`
          : null,
        submission.companyName ? `Company: ${submission.companyName}` : null,
        submission.draft.workDate
          ? `Date hint: ${submission.draft.workDate}`
          : null,
        "",
        submission.notesText
          ? ["Original notes:", submission.notesText].join("\n")
          : null,
        "",
        `Media files: ${submission.media.length}`,
        `AI mode: ${submission.aiMode}`,
      ]
        .filter((line) => line != null)
        .join("\n");
      const { document } = await cloudCreateDocumentFromBytes(propertyId, {
        title: `Contractor submit: ${submission.draft.summary.slice(0, 80)}`,
        docType: "install_paperwork",
        documentDate:
          submission.draft.workDate &&
          /^\d{4}-\d{2}-\d{2}$/.test(submission.draft.workDate)
            ? submission.draft.workDate
            : null,
        assetId: assets[0]?.id ?? null,
        source: "contractor",
        mimeType: "text/plain",
        originalFilename: "contractor-invite-summary.txt",
        bytes: new TextEncoder().encode(bodyText),
      });
      summaryDocument = document;
    }

    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("contractor_submissions")
      .update({
        status: "approved",
        reviewed_at: now,
        reviewed_by: session.user.id,
        updated_at: now,
      })
      .eq("id", submissionId)
      .eq("property_id", propertyId)
      .eq("status", "pending")
      .select("*")
      .maybeSingle();
    if (error) mapCloudError(error, "Could not approve submission.");
    if (!data) {
      throw new ApiError(
        "Submission not found or already reviewed.",
        "client",
        404,
      );
    }

    const media = await loadSubmissionMedia(supabase, submissionId);
    return {
      submission: submissionFromRow(data as SubmissionRow, media),
      assets,
      summaryDocument,
      privacy: {
        writes: true,
        confirmedByUser: true,
        note: "Saved only because you approved. Invite-link submits never auto-add to your ledger.",
      },
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not approve submission.");
  }
}

/**
 * Resolve Installer / vendor against Past contractors for this home.
 * Pick by id, or find/create by name so the searchable directory stays in sync
 * after the homeowner saves (approve-before-official still applies to invites).
 */
async function resolveInstallerDirectoryLink(
  supabase: ReturnType<typeof requireSupabaseClient>,
  userId: string,
  propertyId: string,
  input: {
    installerVendor?: string | null;
    installerContractorId?: string | null;
    assetName?: string;
    installDate?: string | null;
    recordWork?: boolean;
  },
): Promise<{
  installerVendor: string | null;
  installerContractorId: string | null;
}> {
  const nameHint = input.installerVendor?.trim() || null;
  const idHint = input.installerContractorId?.trim() || null;
  if (!nameHint && !idHint) {
    return { installerVendor: null, installerContractorId: null };
  }

  const workDate =
    input.installDate && /^\d{4}-\d{2}-\d{2}$/.test(input.installDate)
      ? input.installDate
      : null;

  let contractor: HomeContractorRow | null = null;

  if (idHint) {
    const { data, error } = await supabase
      .from("home_contractors")
      .select("*")
      .eq("id", idHint)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) {
      console.warn(
        JSON.stringify({
          msg: "installer_contractor_lookup_failed",
          propertyId,
          error: error.message,
        }),
      );
    } else if (data) {
      contractor = data as HomeContractorRow;
    }
  }

  if (!contractor && nameHint) {
    const { data: existingRows, error: listErr } = await supabase
      .from("home_contractors")
      .select("*")
      .eq("property_id", propertyId);
    if (listErr) {
      console.warn(
        JSON.stringify({
          msg: "installer_directory_list_failed",
          propertyId,
          error: listErr.message,
        }),
      );
    } else {
      const needle = nameHint.toLowerCase();
      const rows = (existingRows as HomeContractorRow[]) ?? [];
      contractor =
        rows.find((row) => {
          const display = row.display_name.trim().toLowerCase();
          const company = (row.company_name ?? "").trim().toLowerCase();
          return display === needle || (company && company === needle);
        }) ?? null;
    }
  }

  const now = new Date().toISOString();
  if (!contractor && nameHint) {
    const { data: inserted, error: insErr } = await supabase
      .from("home_contractors")
      .insert({
        property_id: propertyId,
        display_name: nameHint.slice(0, 120),
        company_name: null,
        last_worked_at: workDate,
        created_by: userId,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (insErr) {
      console.warn(
        JSON.stringify({
          msg: "installer_directory_create_failed",
          propertyId,
          error: insErr.message,
        }),
      );
      // Still store free-text vendor on the asset when directory write fails.
      return { installerVendor: nameHint, installerContractorId: null };
    }
    contractor = inserted as HomeContractorRow;
  }

  if (!contractor) {
    return { installerVendor: nameHint, installerContractorId: null };
  }

  const displayName =
    nameHint ||
    contractor.display_name.trim() ||
    contractor.company_name?.trim() ||
    null;

  if (workDate && workDate !== contractor.last_worked_at) {
    await supabase
      .from("home_contractors")
      .update({ last_worked_at: workDate, updated_at: now })
      .eq("id", contractor.id)
      .eq("property_id", propertyId);
  }

  if (input.recordWork && input.assetName?.trim()) {
    const summary = `Installed ${input.assetName.trim()}`.slice(0, 200);
    try {
      const { data: prior } = await supabase
        .from("home_contractor_work")
        .select("id")
        .eq("contractor_id", contractor.id)
        .eq("property_id", propertyId)
        .eq("summary", summary)
        .limit(1);
      if (!prior || prior.length === 0) {
        await supabase.from("home_contractor_work").insert({
          contractor_id: contractor.id,
          property_id: propertyId,
          summary,
          work_performed: null,
          work_date: workDate,
          created_at: now,
        });
      }
    } catch (workErr) {
      console.warn(
        JSON.stringify({
          msg: "installer_directory_work_failed",
          propertyId,
          error: workErr instanceof Error ? workErr.message : String(workErr),
        }),
      );
    }
  }

  return {
    installerVendor: displayName,
    installerContractorId: contractor.id,
  };
}

async function upsertDirectoryFromApprovedSubmission(
  supabase: ReturnType<typeof requireSupabaseClient>,
  userId: string,
  propertyId: string,
  submission: PublicContractorSubmission,
): Promise<{ contractorId: string }> {
  const displayName = (
    submission.contractorName ||
    submission.draft.contractorName ||
    submission.companyName ||
    "Contractor"
  ).trim();
  const companyName = submission.companyName?.trim() || null;
  const workDate =
    submission.draft.workDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(submission.draft.workDate)
      ? submission.draft.workDate
      : null;

  const { data: existingRows, error: listErr } = await supabase
    .from("home_contractors")
    .select("*")
    .eq("property_id", propertyId);
  if (listErr) mapCloudError(listErr, "Could not load contractor directory.");

  const rows = (existingRows as HomeContractorRow[]) ?? [];
  const match = rows.find((row) => {
    const sameCompany =
      companyName &&
      row.company_name &&
      row.company_name.trim().toLowerCase() === companyName.toLowerCase();
    const sameName =
      row.display_name.trim().toLowerCase() === displayName.toLowerCase();
    return sameCompany || sameName;
  });

  const now = new Date().toISOString();
  let contractorId: string;

  if (match) {
    const mergedServices = mergeServices(
      Array.isArray(match.services_offered)
        ? match.services_offered.map(String)
        : [],
      submission.servicesOffered,
    );
    const { data: updated, error: updErr } = await supabase
      .from("home_contractors")
      .update({
        phone: submission.phone || match.phone,
        email: submission.email || match.email,
        company_name: companyName || match.company_name,
        services_offered: mergedServices,
        last_worked_at: workDate || match.last_worked_at,
        updated_at: now,
      })
      .eq("id", match.id)
      .eq("property_id", propertyId)
      .select("*")
      .single();
    if (updErr) mapCloudError(updErr, "Could not update contractor directory.");
    contractorId = (updated as HomeContractorRow).id;
  } else {
    const { data: inserted, error: insErr } = await supabase
      .from("home_contractors")
      .insert({
        property_id: propertyId,
        display_name: displayName.slice(0, 120),
        company_name: companyName,
        phone: submission.phone,
        email: submission.email,
        services_offered: submission.servicesOffered,
        last_worked_at: workDate,
        created_by: userId,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (insErr) mapCloudError(insErr, "Could not save contractor to directory.");
    contractorId = (inserted as HomeContractorRow).id;
  }

  const { error: workErr } = await supabase.from("home_contractor_work").insert({
    contractor_id: contractorId,
    property_id: propertyId,
    submission_id: submission.id,
    summary: submission.draft.summary.slice(0, 200),
    work_performed: submission.draft.workPerformed || null,
    work_date: workDate,
    created_at: now,
  });
  if (workErr) mapCloudError(workErr, "Could not save contractor work history.");
  return { contractorId };
}

export async function cloudListHomeContractors(
  _accessToken: string,
  propertyId: string,
): Promise<{ contractors: PublicHomeContractor[] }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("home_contractors")
      .select("*")
      .eq("property_id", propertyId)
      .order("display_name", { ascending: true });
    if (error) mapCloudError(error, "Could not load contractors.");
    const rows = (data as HomeContractorRow[]) ?? [];
    if (rows.length === 0) return { contractors: [] };

    const ids = rows.map((r) => r.id);
    const { data: workData, error: workErr } = await supabase
      .from("home_contractor_work")
      .select("*")
      .eq("property_id", propertyId)
      .in("contractor_id", ids)
      .order("work_date", { ascending: false, nullsFirst: false });
    if (workErr) mapCloudError(workErr, "Could not load contractor work.");
    const workRows = (workData as HomeContractorWorkRow[]) ?? [];
    const byContractor = new Map<string, PublicHomeContractorWork[]>();
    for (const row of workRows) {
      const list = byContractor.get(row.contractor_id) ?? [];
      list.push(workFromRow(row));
      byContractor.set(row.contractor_id, list);
    }
    return {
      contractors: rows.map((row) =>
        contractorFromRow(row, byContractor.get(row.id) ?? []),
      ),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load contractors.");
  }
}

export async function cloudGetHomeContractor(
  _accessToken: string,
  propertyId: string,
  contractorId: string,
): Promise<{ contractor: PublicHomeContractor }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { data, error } = await supabase
      .from("home_contractors")
      .select("*")
      .eq("id", contractorId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) mapCloudError(error, "Could not load contractor.");
    if (!data) throw new ApiError("Contractor not found.", "client", 404);
    const { data: workData, error: workErr } = await supabase
      .from("home_contractor_work")
      .select("*")
      .eq("contractor_id", contractorId)
      .eq("property_id", propertyId)
      .order("work_date", { ascending: false, nullsFirst: false });
    if (workErr) mapCloudError(workErr, "Could not load contractor work.");
    return {
      contractor: contractorFromRow(
        data as HomeContractorRow,
        ((workData as HomeContractorWorkRow[]) ?? []).map(workFromRow),
      ),
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not load contractor.");
  }
}

export type HomeContractorInput = {
  displayName: string;
  companyName?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  servicesOffered?: string[] | string | null;
  notes?: string | null;
  lastWorkedAt?: string | null;
};

export async function cloudCreateHomeContractor(
  _accessToken: string,
  propertyId: string,
  input: HomeContractorInput,
): Promise<{ contractor: PublicHomeContractor }> {
  try {
    const session = await requireSession();
    const supabase = requireSupabaseClient();
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw new ApiError("Name is required.", "client", 400);
    }
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("home_contractors")
      .insert({
        property_id: propertyId,
        display_name: displayName.slice(0, 120),
        company_name: input.companyName?.trim() || null,
        phone: input.phone?.trim() || null,
        email: input.email?.trim() || null,
        website: input.website?.trim() || null,
        services_offered: normalizeServices(input.servicesOffered),
        notes: input.notes?.trim() || null,
        last_worked_at:
          input.lastWorkedAt && /^\d{4}-\d{2}-\d{2}$/.test(input.lastWorkedAt)
            ? input.lastWorkedAt
            : null,
        created_by: session.user.id,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not add contractor.");
    return { contractor: contractorFromRow(data as HomeContractorRow, []) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not add contractor.");
  }
}

export async function cloudUpdateHomeContractor(
  _accessToken: string,
  propertyId: string,
  contractorId: string,
  input: HomeContractorInput,
): Promise<{ contractor: PublicHomeContractor }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw new ApiError("Name is required.", "client", 400);
    }
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("home_contractors")
      .update({
        display_name: displayName.slice(0, 120),
        company_name: input.companyName?.trim() || null,
        phone: input.phone?.trim() || null,
        email: input.email?.trim() || null,
        website: input.website?.trim() || null,
        services_offered: normalizeServices(input.servicesOffered),
        notes: input.notes?.trim() || null,
        last_worked_at:
          input.lastWorkedAt && /^\d{4}-\d{2}-\d{2}$/.test(input.lastWorkedAt)
            ? input.lastWorkedAt
            : null,
        updated_at: now,
      })
      .eq("id", contractorId)
      .eq("property_id", propertyId)
      .select("*")
      .maybeSingle();
    if (error) mapCloudError(error, "Could not update contractor.");
    if (!data) throw new ApiError("Contractor not found.", "client", 404);
    const { contractor } = await cloudGetHomeContractor(
      _accessToken,
      propertyId,
      contractorId,
    );
    return { contractor };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not update contractor.");
  }
}

export async function cloudDeleteHomeContractor(
  _accessToken: string,
  propertyId: string,
  contractorId: string,
): Promise<{ ok: true }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const { error } = await supabase
      .from("home_contractors")
      .delete()
      .eq("id", contractorId)
      .eq("property_id", propertyId);
    if (error) mapCloudError(error, "Could not remove contractor.");
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not remove contractor.");
  }
}

export async function cloudAddHomeContractorWork(
  _accessToken: string,
  propertyId: string,
  contractorId: string,
  input: {
    summary: string;
    workPerformed?: string | null;
    workDate?: string | null;
  },
): Promise<{ work: PublicHomeContractorWork }> {
  try {
    await requireSession();
    const supabase = requireSupabaseClient();
    const summary = input.summary.trim();
    if (!summary) {
      throw new ApiError("Work summary is required.", "client", 400);
    }
    const workDate =
      input.workDate && /^\d{4}-\d{2}-\d{2}$/.test(input.workDate)
        ? input.workDate
        : null;
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("home_contractor_work")
      .insert({
        contractor_id: contractorId,
        property_id: propertyId,
        summary: summary.slice(0, 200),
        work_performed: input.workPerformed?.trim() || null,
        work_date: workDate,
        created_at: now,
      })
      .select("*")
      .single();
    if (error) mapCloudError(error, "Could not add work history.");
    if (workDate) {
      await supabase
        .from("home_contractors")
        .update({ last_worked_at: workDate, updated_at: now })
        .eq("id", contractorId)
        .eq("property_id", propertyId);
    }
    return { work: workFromRow(data as HomeContractorWorkRow) };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    mapCloudError(err, "Could not add work history.");
  }
}
