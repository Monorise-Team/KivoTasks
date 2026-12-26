import type { ColorToken, IssueLabelSummary, IssueListItem, WorkflowStateCategory } from "@kivotasks/client";
import {
  describeIssueSla,
  formatDueDate,
  formatPriorityLabel,
  isIssueOverdue,
  SLA_STATUS_TONES,
} from "@kivotasks/client/display";
import {
  AppText,
  Badge,
  IconLabel,
  ListItem,
  useMobileTheme,
  type IconComponent,
  type MobileTheme,
} from "@monorise-team/mobile/ui";
import { labelColors } from "@monorise-team/tokens";
import Calendar from "lucide-react-native/icons/calendar";
import CalendarX from "lucide-react-native/icons/calendar-x";
import Circle from "lucide-react-native/icons/circle";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleDashed from "lucide-react-native/icons/circle-dashed";
import CircleDot from "lucide-react-native/icons/circle-dot";
import CircleX from "lucide-react-native/icons/circle-x";
import Funnel from "lucide-react-native/icons/funnel";
import Minus from "lucide-react-native/icons/minus";
import OctagonAlert from "lucide-react-native/icons/octagon-alert";
import SignalHigh from "lucide-react-native/icons/signal-high";
import SignalLow from "lucide-react-native/icons/signal-low";
import SignalMedium from "lucide-react-native/icons/signal-medium";
import Timer from "lucide-react-native/icons/timer";
import TimerOff from "lucide-react-native/icons/timer-off";
import { StyleSheet, View } from "react-native";

/** Kolor nadany w KivoTasks statusowi, etykiecie albo projektowi, ten sam co w przeglądarce. */
export function tokenColor(color: ColorToken, { colors, mode }: MobileTheme): string {
  switch (color) {
    case "gray":
      return colors.textSecondary;
    case "green":
      return colors.success;
    case "yellow":
      return colors.warning;
    case "red":
      return colors.dangerText;
    default:
      return labelColors[color][mode];
  }
}

const STATE_ICONS: Record<WorkflowStateCategory, IconComponent> = {
  TRIAGE: Funnel,
  BACKLOG: CircleDashed,
  UNSTARTED: Circle,
  STARTED: CircleDot,
  COMPLETED: CircleCheck,
  CANCELED: CircleX,
};

export interface StateIconProps {
  state: { readonly name: string; readonly category: WorkflowStateCategory; readonly color: ColorToken };
  /** Nazwa statusu stoi obok, więc czytnik ekranu ma pominąć ikonę. */
  decorative?: boolean;
}

export function StateIcon({ state, decorative = false }: StateIconProps) {
  const theme = useMobileTheme();
  const Icon = STATE_ICONS[state.category];
  return (
    <View
      aria-hidden={decorative}
      importantForAccessibility={decorative ? "no-hide-descendants" : "auto"}
      accessible={!decorative}
      aria-label={decorative ? undefined : `Status: ${state.name}`}
    >
      <Icon size={20} color={tokenColor(state.color, theme)} />
    </View>
  );
}

const PRIORITY: Record<number, { icon: IconComponent; tone: "neutral" | "warning" | "danger" }> = {
  1: { icon: OctagonAlert, tone: "danger" },
  2: { icon: SignalHigh, tone: "warning" },
  3: { icon: SignalMedium, tone: "neutral" },
  4: { icon: SignalLow, tone: "neutral" },
};

export function PriorityIcon({ priority, decorative = false }: { priority: number; decorative?: boolean }) {
  const { colors } = useMobileTheme();
  const entry = PRIORITY[priority];
  const Icon = entry?.icon ?? Minus;
  const color =
    entry?.tone === "danger" ? colors.dangerText : entry?.tone === "warning" ? colors.warning : colors.textMuted;
  return (
    <View
      aria-hidden={decorative}
      importantForAccessibility={decorative ? "no-hide-descendants" : "auto"}
      accessible={!decorative}
      aria-label={decorative ? undefined : `Priorytet: ${formatPriorityLabel(priority)}`}
    >
      <Icon size={20} color={color} />
    </View>
  );
}

export function PriorityLabel({ priority }: { priority: number }) {
  const label = formatPriorityLabel(priority);
  const { icon, tone } = PRIORITY[priority] ?? { icon: Minus, tone: "neutral" as const };
  return <IconLabel icon={icon} tone={tone} label={label} description={`Priorytet: ${label}`} />;
}

export function DueLabel({ issue, today }: { issue: Pick<IssueListItem, "dueDate" | "state">; today: string }) {
  if (!issue.dueDate) return null;
  const overdue = isIssueOverdue(issue, today);
  const date = formatDueDate(issue.dueDate, today);
  return (
    <IconLabel
      icon={overdue ? CalendarX : Calendar}
      tone={overdue ? "danger" : "neutral"}
      label={date}
      description={overdue ? `Termin minął: ${date}` : `Termin: ${date}`}
    />
  );
}

export function SlaLabel({ issue }: { issue: Pick<IssueListItem, "sla" | "completedAt" | "canceledAt"> }) {
  const sla = describeIssueSla(issue);
  if (!sla) return null;
  return (
    <IconLabel
      icon={sla.status === "BREACHED" ? TimerOff : Timer}
      tone={SLA_STATUS_TONES[sla.status]}
      label={sla.label}
      description={sla.title}
    />
  );
}

/** Kolorowa kropka z nazwą: projekt albo etykieta. */
export function DotLabel({ item, description }: { item: Omit<IssueLabelSummary, "id">; description: string }) {
  const theme = useMobileTheme();
  return (
    <View accessible aria-label={`${description}: ${item.name}`} style={styles.dotLabel}>
      <View style={[styles.dot, { backgroundColor: tokenColor(item.color, theme) }]} />
      <AppText variant="muted" numberOfLines={1} style={styles.shrink}>
        {item.name}
      </AppText>
    </View>
  );
}

/** Wiersz zadania na liście „Moje zadania” i w wynikach szukania. */
export function IssueItem({ issue, today, onPress }: { issue: IssueListItem; today: string; onPress: () => void }) {
  const details = [
    issue.archivedAt ? <Badge key="archived" label="W archiwum" tone="neutral" /> : null,
    issue.priority > 0 ? <PriorityLabel key="priority" priority={issue.priority} /> : null,
    issue.dueDate ? <DueLabel key="due" issue={issue} today={today} /> : null,
    issue.sla ? <SlaLabel key="sla" issue={issue} /> : null,
    issue.project ? <DotLabel key="project" item={issue.project} description="Projekt" /> : null,
    ...issue.labels.slice(0, 3).map((label) => <DotLabel key={label.id} item={label} description="Etykieta" />),
  ].filter(Boolean);
  return (
    <ListItem title={issue.title} leading={<StateIcon state={issue.state} />} meta={issue.identifier} onPress={onPress}>
      {details.length > 0 ? <View style={styles.details}>{details}</View> : null}
    </ListItem>
  );
}

const styles = StyleSheet.create({
  details: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, marginTop: 2 },
  dotLabel: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  shrink: { flexShrink: 1 },
});
