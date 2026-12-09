import { Redirect, useRouter } from "expo-router";
import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  KeyboardAwareScroll,
  KeyboardAwareTextInput,
} from "@/components/KeyboardAwareScroll";
import { OpenLabelField } from "@/components/OpenLabelField";
import { ScreenHeader } from "@/components/ScreenHeader";
import {
  aiConfirmFactIntake,
  aiFactIntake,
  normalizeLabelValue,
  type FactIntakeDraft,
  type FactIntakeSuggested,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { pickFromCamera, pickFromLibrary } from "@/lib/documents";
import { colors } from "@/lib/theme";

/**
 * Home-fact intake (talk / text / paint-lid photo) → draft → confirm.
 * AI never writes the ledger silently.
 */
export default function FactIntakeScreen() {
  const router = useRouter();
  const { user, accessToken, activeProperty } = useAuth();
  const [notes, setNotes] = useState("");
  const [photoName, setPhotoName] = useState<string | null>(null);
  const [heldMedia, setHeldMedia] = useState<{
    base64: string;
    mimeType: string;
    filename: string;
  } | null>(null);
  const [draft, setDraft] = useState<FactIntakeDraft | null>(null);
  const [fields, setFields] = useState<FactIntakeSuggested | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!user) return <Redirect href="/sign-in" />;
  if (!activeProperty) return <Redirect href="/home" />;

  async function runIntake(input: {
    sourceKind: "photo" | "notes";
    text?: string | null;
    hint?: string | null;
    filename?: string | null;
    imageBase64?: string | null;
    mediaMimeType?: string | null;
  }) {
    if (!accessToken || !activeProperty) return;
    setError(null);
    setBusy(true);
    try {
      const res = await aiFactIntake(accessToken, activeProperty.id, input);
      setDraft(res.draft);
      setFields({ ...res.draft.suggestedFact });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not draft home fact.");
    } finally {
      setBusy(false);
    }
  }

  async function onPhoto(source: "camera" | "library") {
    setError(null);
    try {
      const picked =
        source === "camera"
          ? await pickFromCamera({ forAi: true })
          : await pickFromLibrary({ forAi: true });
      if (!picked) return;
      if (!picked.base64) {
        setError("Could not read that photo. Try again.");
        return;
      }
      setPhotoName(picked.name);
      setHeldMedia({
        base64: picked.base64,
        mimeType: picked.mimeType,
        filename: picked.name,
      });
      await runIntake({
        sourceKind: "photo",
        hint: notes.trim() || null,
        filename: picked.name,
        imageBase64: picked.base64,
        mediaMimeType: picked.mimeType,
        text: notes.trim() || null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not use photo.");
    }
  }

  async function onFormatNotes() {
    const text = notes.trim();
    if (!text && !heldMedia) {
      setError("Type a home fact, or attach a photo.");
      return;
    }
    if (heldMedia) {
      await runIntake({
        sourceKind: "photo",
        text: text || null,
        hint: text || null,
        filename: heldMedia.filename,
        imageBase64: heldMedia.base64,
        mediaMimeType: heldMedia.mimeType,
      });
      return;
    }
    await runIntake({
      sourceKind: "notes",
      text,
      hint: text,
    });
  }

  async function onConfirm() {
    if (!accessToken || !activeProperty || !draft || !fields) return;
    const topic = normalizeLabelValue(fields.topic);
    const value = fields.value.trim();
    if (!topic || !value) {
      setError("Topic and value are required.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await aiConfirmFactIntake(accessToken, activeProperty.id, {
        draftId: draft.draftId,
        factOverrides: {
          topic,
          value,
          location: fields.location?.trim() || null,
          notes: fields.notes?.trim() || null,
        },
      });
      router.replace({
        pathname: "/facts/[id]",
        params: { id: res.fact.id },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save home fact.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScreenHeader title="Save a home fact" backLabel="Close" />

      <KeyboardAwareScroll contentContainerStyle={styles.body}>
        {!draft ? (
          <>
            <KeyboardAwareTextInput
              value={notes}
              onChangeText={setNotes}
              placeholder="e.g. Living room paint is Benjamin Moore OC-17"
              placeholderTextColor={colors.placeholder}
              style={[styles.input, styles.multiline]}
              multiline
              textAlignVertical="top"
              autoCapitalize="sentences"
            />

            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => {
                void onPhoto("camera");
              }}
              style={({ pressed }) => [
                styles.secondaryBtn,
                pressed && styles.pressed,
                busy && styles.disabled,
              ]}
            >
              <Text style={styles.secondaryLabel}>Photo of paint lid</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => {
                void onPhoto("library");
              }}
              style={({ pressed }) => [
                styles.secondaryBtn,
                pressed && styles.pressed,
                busy && styles.disabled,
              ]}
            >
              <Text style={styles.secondaryLabel}>Choose photo</Text>
            </Pressable>
            {photoName ? (
              <Text style={styles.meta} numberOfLines={1}>
                {photoName}
              </Text>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={busy || (!notes.trim() && !heldMedia)}
              onPress={() => {
                void onFormatNotes();
              }}
              style={({ pressed }) => [
                styles.primaryBtn,
                pressed && styles.pressed,
                (busy || (!notes.trim() && !heldMedia)) && styles.disabled,
              ]}
            >
              {busy ? (
                <ActivityIndicator color={colors.onBrand} />
              ) : (
                <Text style={styles.primaryLabel}>Format with HomeAsset</Text>
              )}
            </Pressable>
          </>
        ) : (
          <>
            {accessToken && activeProperty && fields ? (
              <>
                <OpenLabelField
                  accessToken={accessToken}
                  propertyId={activeProperty.id}
                  kind="home_fact_topic"
                  label="Topic"
                  value={fields.topic}
                  onChange={(topic) =>
                    setFields((prev) => (prev ? { ...prev, topic } : prev))
                  }
                  placeholder="Living room paint"
                />
                <Text style={styles.fieldLabel}>Value</Text>
                <KeyboardAwareTextInput
                  value={fields.value}
                  onChangeText={(value) =>
                    setFields((prev) => (prev ? { ...prev, value } : prev))
                  }
                  style={styles.input}
                  placeholder="Benjamin Moore OC-17"
                  placeholderTextColor={colors.placeholder}
                />
                <Text style={styles.fieldLabel}>Location</Text>
                <KeyboardAwareTextInput
                  value={fields.location ?? ""}
                  onChangeText={(location) =>
                    setFields((prev) =>
                      prev ? { ...prev, location: location || null } : prev,
                    )
                  }
                  style={styles.input}
                  placeholder="Living room"
                  placeholderTextColor={colors.placeholder}
                />
                <Text style={styles.fieldLabel}>Notes</Text>
                <KeyboardAwareTextInput
                  value={fields.notes ?? ""}
                  onChangeText={(n) =>
                    setFields((prev) =>
                      prev ? { ...prev, notes: n || null } : prev,
                    )
                  }
                  style={[styles.input, styles.multiline]}
                  multiline
                  textAlignVertical="top"
                  placeholderTextColor={colors.placeholder}
                />
              </>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => {
                void onConfirm();
              }}
              style={({ pressed }) => [
                styles.primaryBtn,
                pressed && styles.pressed,
                busy && styles.disabled,
              ]}
            >
              {busy ? (
                <ActivityIndicator color={colors.onBrand} />
              ) : (
                <Text style={styles.primaryLabel}>Confirm</Text>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => {
                setDraft(null);
                setFields(null);
              }}
              style={({ pressed }) => [
                styles.secondaryBtn,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.secondaryLabel}>Start over</Text>
            </Pressable>
          </>
        )}

        {error ? <Text style={styles.error}>{error}</Text> : null}
      </KeyboardAwareScroll>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  body: {
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: 40,
    gap: 12,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.muted,
    marginTop: 4,
  },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: colors.ink,
  },
  multiline: {
    minHeight: 110,
  },
  primaryBtn: {
    marginTop: 8,
    backgroundColor: colors.brand,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
  },
  primaryLabel: {
    color: colors.onBrand,
    fontSize: 16,
    fontWeight: "700",
  },
  secondaryBtn: {
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
  },
  secondaryLabel: {
    color: colors.brand,
    fontSize: 15,
    fontWeight: "600",
  },
  meta: {
    fontSize: 13,
    color: colors.muted,
  },
  error: {
    color: colors.danger,
    fontSize: 14,
    marginTop: 8,
  },
  pressed: { opacity: 0.88 },
  disabled: { opacity: 0.5 },
});
