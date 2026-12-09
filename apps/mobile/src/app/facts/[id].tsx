import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect } from "expo-router";
import {
  KeyboardAwareScroll,
  KeyboardAwareTextInput,
} from "@/components/KeyboardAwareScroll";
import { OpenLabelField } from "@/components/OpenLabelField";
import { ScreenHeader } from "@/components/ScreenHeader";
import {
  deleteHomeFact,
  getHomeFact,
  normalizeLabelValue,
  updateHomeFact,
  type PublicHomeFact,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { colors } from "@/lib/theme";

export default function HomeFactDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user, accessToken, activeProperty } = useAuth();
  const [fact, setFact] = useState<PublicHomeFact | null>(null);
  const [editing, setEditing] = useState(false);
  const [topic, setTopic] = useState("");
  const [value, setValue] = useState("");
  const [location, setLocation] = useState("");
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accessToken || !activeProperty || !id) {
      setFact(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await getHomeFact(accessToken, activeProperty.id, id);
      setFact(res.fact);
      setTopic(res.fact.topic);
      setValue(res.fact.value);
      setLocation(res.fact.location ?? "");
      setNotes(res.fact.notes ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load home fact.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, activeProperty, id]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  if (!user) return <Redirect href="/sign-in" />;
  if (!activeProperty) return <Redirect href="/home" />;

  async function onSave() {
    if (!accessToken || !activeProperty || !id) return;
    const nextTopic = normalizeLabelValue(topic);
    const nextValue = value.trim();
    if (!nextTopic || !nextValue) {
      setError("Topic and value are required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await updateHomeFact(accessToken, activeProperty.id, id, {
        topic: nextTopic,
        value: nextValue,
        location: location.trim() || null,
        notes: notes.trim() || null,
      });
      setFact(res.fact);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update.");
    } finally {
      setBusy(false);
    }
  }

  function onDelete() {
    if (!accessToken || !activeProperty || !id) return;
    Alert.alert("Delete home fact?", "This removes it from this home.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            setBusy(true);
            try {
              await deleteHomeFact(accessToken, activeProperty.id, id);
              router.replace("/assets");
            } catch (err) {
              setError(
                err instanceof Error ? err.message : "Could not delete.",
              );
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScreenHeader
        title="Home fact"
        right={
          fact && !editing ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setEditing(true)}
            >
              <Text style={styles.editLabel}>Edit</Text>
            </Pressable>
          ) : null
        }
      />

      <KeyboardAwareScroll contentContainerStyle={styles.body}>
        {loading ? (
          <ActivityIndicator color={colors.brand} />
        ) : fact ? (
          editing ? (
            <>
              {accessToken ? (
                <OpenLabelField
                  accessToken={accessToken}
                  propertyId={activeProperty.id}
                  kind="home_fact_topic"
                  label="Topic"
                  value={topic}
                  onChange={setTopic}
                />
              ) : null}
              <Text style={styles.fieldLabel}>Value</Text>
              <KeyboardAwareTextInput
                value={value}
                onChangeText={setValue}
                style={styles.input}
              />
              <Text style={styles.fieldLabel}>Location</Text>
              <KeyboardAwareTextInput
                value={location}
                onChangeText={setLocation}
                style={styles.input}
              />
              <Text style={styles.fieldLabel}>Notes</Text>
              <KeyboardAwareTextInput
                value={notes}
                onChangeText={setNotes}
                style={[styles.input, styles.multiline]}
                multiline
                textAlignVertical="top"
              />
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => {
                  void onSave();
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
                  <Text style={styles.primaryLabel}>Save</Text>
                )}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setEditing(false);
                  setTopic(fact.topic);
                  setValue(fact.value);
                  setLocation(fact.location ?? "");
                  setNotes(fact.notes ?? "");
                }}
                style={styles.secondaryBtn}
              >
                <Text style={styles.secondaryLabel}>Cancel</Text>
              </Pressable>
            </>
          ) : (
            <View style={styles.card}>
              <Text style={styles.topic}>{fact.topic}</Text>
              <Text style={styles.value}>{fact.value}</Text>
              {fact.location ? (
                <Text style={styles.meta}>{fact.location}</Text>
              ) : null}
              {fact.notes ? (
                <Text style={styles.notes}>{fact.notes}</Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={onDelete}
                style={styles.deleteBtn}
              >
                <Text style={styles.deleteLabel}>Delete</Text>
              </Pressable>
            </View>
          )
        ) : null}

        {error ? <Text style={styles.error}>{error}</Text> : null}
      </KeyboardAwareScroll>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  body: { paddingHorizontal: 24, paddingTop: 16, paddingBottom: 40, gap: 12 },
  editLabel: { color: colors.brand, fontWeight: "700", fontSize: 15 },
  fieldLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.muted,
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
  multiline: { minHeight: 100 },
  card: { gap: 8 },
  topic: {
    fontSize: 22,
    fontWeight: "700",
    color: colors.ink,
    letterSpacing: -0.3,
  },
  value: { fontSize: 17, color: colors.ink, lineHeight: 24 },
  meta: { fontSize: 14, color: colors.muted, fontWeight: "600" },
  notes: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  primaryBtn: {
    backgroundColor: colors.brand,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
  },
  primaryLabel: { color: colors.onBrand, fontWeight: "700", fontSize: 16 },
  secondaryBtn: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
  },
  secondaryLabel: { color: colors.brand, fontWeight: "600" },
  deleteBtn: { marginTop: 24, alignItems: "center", paddingVertical: 10 },
  deleteLabel: { color: colors.danger, fontWeight: "600" },
  error: { color: colors.danger, fontSize: 14 },
  pressed: { opacity: 0.88 },
  disabled: { opacity: 0.5 },
});
