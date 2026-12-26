import { todayDateOnlyString } from "@kivotasks/client/display";
import { AppText, Button, IconButton, Separator, Sheet, useMobileTheme } from "@monorise-team/mobile/ui";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  addDays,
  buildMonthGrid,
  formatDayAccessibilityLabel,
  formatMonthTitle,
  monthFromYmd,
  shiftMonth,
  WEEKDAY_SHORT_LABELS,
} from "../calendar";

export interface DueDateSheetProps {
  open: boolean;
  title?: string;
  value: string | null;
  onSelect: (dueDate: string | null) => void;
  onClose: () => void;
}

function DueDateContent({ value, onSelect, onClose }: Omit<DueDateSheetProps, "open" | "title">) {
  const { colors, radius } = useMobileTheme();
  const today = todayDateOnlyString();
  const tomorrow = addDays(today, 1);
  const nextWeek = addDays(today, 7);
  const [month, setMonth] = useState(() => monthFromYmd(value ?? today));
  const weeks = useMemo(() => buildMonthGrid(month.year, month.month), [month.year, month.month]);

  const choose = (next: string | null) => {
    onClose();
    onSelect(next);
  };

  return (
    <View style={styles.content}>
      <View style={styles.shortcuts}>
        <Button
          size="sm"
          variant={value === today ? "primary" : "outline"}
          label="Dzisiaj"
          onPress={() => choose(today)}
        />
        <Button
          size="sm"
          variant={value === tomorrow ? "primary" : "outline"}
          label="Jutro"
          onPress={() => choose(tomorrow)}
        />
        <Button
          size="sm"
          variant={value === nextWeek ? "primary" : "outline"}
          label="Za tydzień"
          onPress={() => choose(nextWeek)}
        />
        <Button
          size="sm"
          variant={value === null ? "primary" : "outline"}
          label="Bez terminu"
          onPress={() => choose(null)}
        />
      </View>
      <Separator />
      <View style={styles.monthHeader}>
        <IconButton
          icon={ChevronLeft}
          label="Poprzedni miesiąc"
          onPress={() => setMonth((current) => shiftMonth(current, -1))}
        />
        <AppText variant="heading" style={styles.monthTitle}>
          {formatMonthTitle(month.year, month.month)}
        </AppText>
        <IconButton
          icon={ChevronRight}
          label="Następny miesiąc"
          onPress={() => setMonth((current) => shiftMonth(current, 1))}
        />
      </View>
      <View style={styles.weekRow} aria-hidden importantForAccessibility="no-hide-descendants">
        {WEEKDAY_SHORT_LABELS.map((label) => (
          <View key={label} style={styles.weekdayCell}>
            <AppText variant="muted" style={styles.weekdayLabel}>
              {label}
            </AppText>
          </View>
        ))}
      </View>
      <View style={styles.grid}>
        {weeks.map((week) => (
          <View key={week[0]!.ymd} style={styles.weekRow}>
            {week.map((day) => {
              const isSelected = value === day.ymd;
              const isToday = today === day.ymd;
              const label = formatDayAccessibilityLabel(day.ymd);
              return (
                <Pressable
                  key={day.ymd}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={isToday ? `${label}, dzisiaj` : label}
                  onPress={() => choose(day.ymd)}
                  style={({ pressed }) => [
                    styles.dayCell,
                    { borderRadius: radius.control },
                    isSelected
                      ? { backgroundColor: colors.accent }
                      : isToday
                        ? { borderWidth: 1.5, borderColor: colors.accent, backgroundColor: colors.selected }
                        : pressed
                          ? { backgroundColor: colors.pressed }
                          : null,
                  ]}
                >
                  <AppText
                    style={[
                      styles.dayText,
                      isSelected
                        ? { color: colors.onAccent, fontWeight: "600" }
                        : isToday
                          ? { color: colors.accentText, fontWeight: "600" }
                          : !day.inMonth
                            ? { color: colors.textMuted, opacity: 0.45 }
                            : null,
                    ]}
                  >
                    {day.day}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

/** Arkusz wyboru terminu ze skrótami i kalendarzem miesiąca w czystym React Native. */
export function DueDateSheet({ open, title = "Termin", value, onSelect, onClose }: DueDateSheetProps) {
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      {open ? <DueDateContent value={value} onSelect={onSelect} onClose={onClose} /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 16, gap: 8 },
  shortcuts: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 16, paddingBottom: 4 },
  monthHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8 },
  monthTitle: { textAlign: "center" },
  weekRow: { flexDirection: "row", paddingHorizontal: 12, gap: 2 },
  weekdayCell: { flex: 1, alignItems: "center", paddingVertical: 4 },
  weekdayLabel: { fontWeight: "600" },
  grid: { gap: 2 },
  // Najmniejszy cel dotyku 40 pt według specyfikacji
  dayCell: { flex: 1, minHeight: 40, minWidth: 40, alignItems: "center", justifyContent: "center" },
  dayText: { fontVariant: ["tabular-nums"] },
});
