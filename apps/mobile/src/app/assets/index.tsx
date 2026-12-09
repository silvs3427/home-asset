import { Redirect, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ScreenHeader } from "@/components/ScreenHeader";
import {
  categoryLabel,
  listAssets,
  listHomeFacts,
  listPropertyLabels,
  normalizeLabelValue,
  renamePropertyLabel,
  type PublicAsset,
  type PublicHomeFact,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { colors } from "@/lib/theme";

type KindFilter = "all" | "assets" | "facts";

/**
 * View Home — browse assets and quiet home facts for this address.
 * Kind filter: All / Assets / Home facts. Ask remains primary retrieval.
 */
export default function ViewHomeScreen() {
  const router = useRouter();
  const { user, accessToken, activeProperty } = useAuth();
  const [assets, setAssets] = useState<PublicAsset[]>([]);
  const [facts, setFacts] = useState<PublicHomeFact[]>([]);
  const [knownCategories, setKnownCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [groupByCategory, setGroupByCategory] = useState(false);
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    () => new Set(),
  );
  const [renamingCategory, setRenamingCategory] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);

  const load = useCallback(async () => {
    if (!accessToken || !activeProperty) {
      setAssets([]);
      setFacts([]);
      setKnownCategories([]);
      setLoading(false);
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const [res, factRes, labels] = await Promise.all([
        listAssets(accessToken, activeProperty.id),
        listHomeFacts(accessToken, activeProperty.id).catch(() => ({
          facts: [] as PublicHomeFact[],
        })),
        listPropertyLabels(
          accessToken,
          activeProperty.id,
          "asset_category",
        ).catch(() => ({ labels: [] as { value: string }[] })),
      ]);
      setAssets(res.assets);
      setFacts(factRes.facts);
      const fromAssets = res.assets.map((a) => a.category.trim()).filter(Boolean);
      const fromLabels = labels.labels.map((l) => l.value.trim()).filter(Boolean);
      const merged = new Map<string, string>();
      for (const raw of [...fromLabels, ...fromAssets]) {
        const key = raw.toLowerCase();
        if (!merged.has(key)) merged.set(key, raw);
      }
      setKnownCategories(
        [...merged.values()].sort((a, b) =>
          categoryLabel(a).localeCompare(categoryLabel(b), undefined, {
            sensitivity: "base",
          }),
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load home.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, activeProperty]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const showAssets = kindFilter === "all" || kindFilter === "assets";
  const showFacts = kindFilter === "all" || kindFilter === "facts";

  const filteredAssets = useMemo(() => {
    if (!showAssets) return [];
    const q = query.trim().toLowerCase();
    return assets.filter((asset) => {
      if (categoryFilter) {
        if (
          asset.category.trim().toLowerCase() !== categoryFilter.toLowerCase()
        ) {
          return false;
        }
      }
      if (!q) return true;
      const hay = [
        asset.name,
        categoryLabel(asset.category),
        asset.category,
        asset.manufacturer,
        asset.model,
        asset.serial,
        asset.location,
        asset.installerVendor,
        asset.notes,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [assets, categoryFilter, query, showAssets]);

  const filteredFacts = useMemo(() => {
    if (!showFacts) return [];
    const q = query.trim().toLowerCase();
    return facts.filter((fact) => {
      if (!q) return true;
      const hay = [fact.topic, fact.value, fact.location, fact.notes]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [facts, query, showFacts]);

  const grouped = useMemo(() => {
    if (!groupByCategory || !showAssets) return null;
    const map = new Map<string, PublicAsset[]>();
    for (const asset of filteredAssets) {
      const key = asset.category.trim() || "Uncategorized";
      const list = map.get(key) ?? [];
      list.push(asset);
      map.set(key, list);
    }
    return [...map.entries()].sort(([a], [b]) =>
      categoryLabel(a).localeCompare(categoryLabel(b), undefined, {
        sensitivity: "base",
      }),
    );
  }, [filteredAssets, groupByCategory, showAssets]);

  useEffect(() => {
    if (!groupByCategory || !grouped || grouped.length === 0) return;
    setExpandedCategories((prev) => {
      const keys = grouped.map(([cat]) => cat.toLowerCase());
      const keySet = new Set(keys);
      if (prev.size === 0) {
        return new Set([keys[0]]);
      }
      const pruned = new Set([...prev].filter((k) => keySet.has(k)));
      if (pruned.size === 0) {
        return new Set([keys[0]]);
      }
      if (
        pruned.size === prev.size &&
        [...prev].every((k) => pruned.has(k))
      ) {
        return prev;
      }
      return pruned;
    });
  }, [groupByCategory, grouped]);

  const toggleCategoryExpanded = useCallback((catKey: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(catKey)) next.delete(catKey);
      else next.add(catKey);
      return next;
    });
  }, []);

  const applyCategoryRename = useCallback(async () => {
    if (!accessToken || !activeProperty || !renamingCategory) return;
    const next = normalizeLabelValue(renameDraft);
    if (!next) {
      Alert.alert("Name required", "Enter a new category name.");
      return;
    }
    setRenaming(true);
    try {
      const res = await renamePropertyLabel(
        accessToken,
        activeProperty.id,
        "asset_category",
        renamingCategory,
        next,
      );
      if (
        categoryFilter &&
        categoryFilter.toLowerCase() === renamingCategory.toLowerCase()
      ) {
        setCategoryFilter(res.label.value);
      }
      setRenamingCategory(null);
      setRenameDraft("");
      await load();
      Alert.alert(
        "Category renamed",
        res.updatedAssets > 0
          ? `Updated to “${res.label.value}” on ${res.updatedAssets} asset${res.updatedAssets === 1 ? "" : "s"}.`
          : `Saved as “${res.label.value}”.`,
      );
    } catch (err) {
      Alert.alert(
        "Could not rename",
        err instanceof Error ? err.message : "Try again.",
      );
    } finally {
      setRenaming(false);
    }
  }, [
    accessToken,
    activeProperty,
    renamingCategory,
    renameDraft,
    categoryFilter,
    load,
  ]);

  if (!user) {
    return <Redirect href="/sign-in" />;
  }

  if (!activeProperty) {
    return <Redirect href="/home" />;
  }

  const hasActiveFilters = Boolean(
    query.trim() || categoryFilter || kindFilter !== "all",
  );
  const emptyHome = assets.length === 0 && facts.length === 0;
  const emptyMatch =
    !emptyHome &&
    filteredAssets.length === 0 &&
    filteredFacts.length === 0;

  function onAdd() {
    if (kindFilter === "facts") {
      router.push("/ai/fact-intake");
    } else {
      router.push("/assets/new");
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScreenHeader
        title="View Home"
        right={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              kindFilter === "facts" ? "Add home fact" : "Add asset"
            }
            onPress={onAdd}
            style={styles.addBtn}
          >
            <Text style={styles.addLabel}>+</Text>
          </Pressable>
        }
      />

      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.eyebrow}>{activeProperty.name}</Text>

        <View style={styles.kindRow}>
          {(
            [
              ["all", "All"],
              ["assets", "Assets"],
              ["facts", "Home facts"],
            ] as const
          ).map(([key, label]) => {
            const on = kindFilter === key;
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => {
                  setKindFilter(key);
                  if (key === "facts") {
                    setCategoryFilter(null);
                    setGroupByCategory(false);
                  }
                }}
                style={[styles.kindChip, on && styles.kindChipOn]}
              >
                <Text
                  style={[styles.kindChipLabel, on && styles.kindChipLabelOn]}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <TextInput
          accessibilityLabel="Search home"
          value={query}
          onChangeText={setQuery}
          placeholder={
            kindFilter === "facts"
              ? "Search topic, value, room…"
              : "Search name, category, model…"
          }
          placeholderTextColor={colors.placeholder}
          style={styles.search}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
        />

        {showAssets && knownCategories.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: categoryFilter == null }}
              onPress={() => setCategoryFilter(null)}
              style={[
                styles.chip,
                categoryFilter == null && styles.chipOn,
              ]}
            >
              <Text
                style={[
                  styles.chipLabel,
                  categoryFilter == null && styles.chipLabelOn,
                ]}
              >
                All categories
              </Text>
            </Pressable>
            {knownCategories.map((cat) => {
              const on =
                categoryFilter != null &&
                categoryFilter.toLowerCase() === cat.toLowerCase();
              return (
                <Pressable
                  key={cat.toLowerCase()}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityHint="Long press to rename this category for the whole home"
                  onPress={() => setCategoryFilter(on ? null : cat)}
                  onLongPress={() => {
                    setRenamingCategory(cat);
                    setRenameDraft(cat);
                  }}
                  delayLongPress={350}
                  style={[styles.chip, on && styles.chipOn]}
                >
                  <Text style={[styles.chipLabel, on && styles.chipLabelOn]}>
                    {categoryLabel(cat)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {renamingCategory ? (
          <View style={styles.renameBox}>
            <Text style={styles.renameTitle}>
              Rename “{categoryLabel(renamingCategory)}”
            </Text>
            <View style={styles.renameRow}>
              <TextInput
                value={renameDraft}
                onChangeText={setRenameDraft}
                placeholder="New category name"
                placeholderTextColor={colors.placeholder}
                style={styles.renameInput}
                autoCapitalize="words"
                returnKeyType="done"
                onSubmitEditing={() => {
                  void applyCategoryRename();
                }}
              />
              <Pressable
                accessibilityRole="button"
                disabled={renaming || !renameDraft.trim()}
                onPress={() => {
                  void applyCategoryRename();
                }}
                style={[
                  styles.renameSave,
                  (renaming || !renameDraft.trim()) && styles.renameDisabled,
                ]}
              >
                {renaming ? (
                  <ActivityIndicator color={colors.onBrand} />
                ) : (
                  <Text style={styles.renameSaveLabel}>Save</Text>
                )}
              </Pressable>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setRenamingCategory(null);
                setRenameDraft("");
              }}
              style={styles.renameCancel}
            >
              <Text style={styles.renameCancelLabel}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}

        {showAssets ? (
          <View style={styles.toolbar}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: groupByCategory }}
              onPress={() => {
                setGroupByCategory((v) => {
                  const next = !v;
                  if (next) setExpandedCategories(new Set());
                  return next;
                });
              }}
              style={[
                styles.groupToggle,
                groupByCategory && styles.groupToggleOn,
              ]}
            >
              <Text
                style={[
                  styles.groupToggleLabel,
                  groupByCategory && styles.groupToggleLabelOn,
                ]}
              >
                {groupByCategory ? "Grouped by category" : "Group by category"}
              </Text>
            </Pressable>
            {hasActiveFilters ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setQuery("");
                  setCategoryFilter(null);
                  setKindFilter("all");
                }}
                style={styles.clearBtn}
              >
                <Text style={styles.clearLabel}>Clear</Text>
              </Pressable>
            ) : null}
          </View>
        ) : hasActiveFilters ? (
          <View style={styles.toolbar}>
            <View />
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setQuery("");
                setKindFilter("all");
              }}
              style={styles.clearBtn}
            >
              <Text style={styles.clearLabel}>Clear</Text>
            </Pressable>
          </View>
        ) : null}

        {loading ? (
          <ActivityIndicator style={styles.loader} color={colors.brand} />
        ) : null}

        {error ? <Text style={styles.error}>{error}</Text> : null}

        {!loading && emptyHome ? (
          <Text style={styles.empty}>Nothing saved for this home yet.</Text>
        ) : null}

        {!loading && emptyMatch ? (
          <Text style={styles.empty}>Nothing matches this search.</Text>
        ) : null}

        {!loading && showFacts && filteredFacts.length > 0 ? (
          <View style={styles.section}>
            {kindFilter === "all" ? (
              <Text style={styles.sectionHeading}>Home facts</Text>
            ) : null}
            <View style={styles.list}>
              {filteredFacts.map((fact) => (
                <FactRow
                  key={fact.id}
                  fact={fact}
                  onPress={() =>
                    router.push({
                      pathname: "/facts/[id]",
                      params: { id: fact.id },
                    })
                  }
                />
              ))}
            </View>
          </View>
        ) : null}

        {!loading &&
        showAssets &&
        filteredAssets.length > 0 &&
        !groupByCategory ? (
          <View style={styles.section}>
            {kindFilter === "all" ? (
              <Text style={styles.sectionHeading}>Assets</Text>
            ) : null}
            <View style={styles.list}>
              {filteredAssets.map((asset) => (
                <AssetRow
                  key={asset.id}
                  asset={asset}
                  onPress={() =>
                    router.push({
                      pathname: "/assets/[id]",
                      params: { id: asset.id },
                    })
                  }
                />
              ))}
            </View>
          </View>
        ) : null}

        {!loading && grouped
          ? grouped.map(([cat, items]) => {
              const catKey = cat.toLowerCase();
              const expanded = expandedCategories.has(catKey);
              return (
                <View key={catKey} style={styles.group}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    accessibilityLabel={`${categoryLabel(cat)}, ${items.length} assets`}
                    onPress={() => toggleCategoryExpanded(catKey)}
                    style={({ pressed }) => [
                      styles.groupHeader,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.groupChevron} accessibilityElementsHidden>
                      {expanded ? "▾" : "▸"}
                    </Text>
                    <Text style={styles.groupHeading}>
                      {categoryLabel(cat)}
                      <Text style={styles.groupCount}> · {items.length}</Text>
                    </Text>
                  </Pressable>
                  {expanded ? (
                    <View style={styles.groupList}>
                      {items.map((asset) => (
                        <AssetRow
                          key={asset.id}
                          asset={asset}
                          hideCategory
                          onPress={() =>
                            router.push({
                              pathname: "/assets/[id]",
                              params: { id: asset.id },
                            })
                          }
                        />
                      ))}
                    </View>
                  ) : null}
                </View>
              );
            })
          : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function AssetRow({
  asset,
  onPress,
  hideCategory = false,
}: {
  asset: PublicAsset;
  onPress: () => void;
  hideCategory?: boolean;
}) {
  const metaParts = [
    hideCategory ? null : categoryLabel(asset.category),
    asset.manufacturer || null,
    asset.lastServicedAt ? `Serviced ${asset.lastServicedAt}` : null,
    asset.confirmedByContractorName ? "Confirmed by contractor" : null,
    asset.warrantyEndDate
      ? `Warranty ends ${asset.warrantyEndDate}`
      : asset.warrantyTerm || null,
    asset.location || null,
  ].filter(Boolean);

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowName}>{asset.name}</Text>
        {metaParts.length > 0 ? (
          <Text style={styles.rowMeta}>{metaParts.join(" · ")}</Text>
        ) : null}
      </View>
      <Text style={styles.rowAction}>Open</Text>
    </Pressable>
  );
}

function FactRow({
  fact,
  onPress,
}: {
  fact: PublicHomeFact;
  onPress: () => void;
}) {
  const metaParts = [fact.location || null, fact.value].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowName}>{fact.topic}</Text>
        {metaParts.length > 0 ? (
          <Text style={styles.rowMeta} numberOfLines={2}>
            {metaParts.join(" · ")}
          </Text>
        ) : null}
      </View>
      <Text style={styles.rowAction}>Open</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  addBtn: {
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  addLabel: {
    color: colors.brand,
    fontSize: 28,
    fontWeight: "600",
    lineHeight: 32,
  },
  body: {
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: 40,
  },
  eyebrow: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: colors.muted,
  },
  kindRow: {
    marginTop: 14,
    flexDirection: "row",
    gap: 8,
  },
  kindChip: {
    borderWidth: 1,
    borderColor: colors.brand,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: colors.surface,
  },
  kindChipOn: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  kindChipLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.brand,
  },
  kindChipLabelOn: {
    color: colors.onBrand,
  },
  search: {
    marginTop: 14,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: colors.ink,
  },
  chips: {
    marginTop: 12,
    gap: 8,
    paddingRight: 8,
    alignItems: "center",
  },
  chip: {
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: colors.surface,
  },
  renameBox: {
    marginTop: 10,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  renameTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: colors.ink,
    marginBottom: 8,
  },
  renameRow: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
  },
  renameInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.ink,
  },
  renameSave: {
    backgroundColor: colors.brand,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minWidth: 64,
    alignItems: "center",
  },
  renameSaveLabel: {
    color: colors.onBrand,
    fontSize: 15,
    fontWeight: "600",
  },
  renameDisabled: {
    opacity: 0.55,
  },
  renameCancel: {
    marginTop: 8,
    alignItems: "center",
    paddingVertical: 4,
  },
  renameCancelLabel: {
    color: colors.brandMuted,
    fontSize: 13,
    fontWeight: "600",
  },
  chipOn: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  chipLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.accent,
  },
  chipLabelOn: {
    color: colors.onAccent,
  },
  toolbar: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  groupToggle: {
    borderWidth: 1,
    borderColor: colors.brand,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: colors.surface,
  },
  groupToggleOn: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  groupToggleLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.brand,
  },
  groupToggleLabelOn: {
    color: colors.onBrand,
  },
  clearBtn: {
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  clearLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.brandMuted,
  },
  pressed: {
    opacity: 0.9,
  },
  loader: {
    marginTop: 28,
  },
  error: {
    marginTop: 16,
    color: colors.danger,
    fontSize: 14,
  },
  empty: {
    marginTop: 24,
    fontSize: 15,
    lineHeight: 22,
    color: colors.muted,
  },
  section: {
    marginTop: 18,
  },
  sectionHeading: {
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.muted,
    marginBottom: 10,
  },
  list: {
    gap: 10,
  },
  group: {
    marginTop: 16,
  },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 2,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSoft,
  },
  groupChevron: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.accent,
    width: 16,
    textAlign: "center",
  },
  groupHeading: {
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    color: colors.brand,
  },
  groupCount: {
    fontWeight: "600",
    color: colors.muted,
  },
  groupList: {
    marginTop: 10,
    gap: 10,
  },
  row: {
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: 10,
    padding: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowName: {
    fontSize: 16,
    fontWeight: "600",
    color: colors.ink,
  },
  rowMeta: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.muted,
  },
  rowAction: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.brandMuted,
  },
});
