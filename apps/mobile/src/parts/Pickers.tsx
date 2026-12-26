import {
  ISSUE_PRIORITIES,
  type ColorToken,
  type IntakeTeam,
  type IssuePriorityValue,
  type Label,
  type ProjectSummary,
  type Team,
  type TeamMember,
  type WorkflowState,
} from "@kivotasks/client";
import { formatMemberName, formatPriorityLabel } from "@kivotasks/client/display";
import {
  AppText,
  Avatar,
  Button,
  OptionItem,
  SectionHeader,
  Sheet,
  TextField,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import Folder from "lucide-react-native/icons/folder";
import UserX from "lucide-react-native/icons/user-x";
import { useEffect, useMemo, useState } from "react";
import { Keyboard, Platform, StyleSheet, View } from "react-native";
import { PriorityIcon, StateIcon, tokenColor } from "./issue";

const ASSIGNEE_SEARCH_THRESHOLD = 8;

/** Wysokość otwartej klawiatury, żeby długie listy w arkuszu przewijały się do końca. */
function useKeyboardHeight(active: boolean): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvent, (event) => setHeight(event.endCoordinates.height));
    const hideSub = Keyboard.addListener(hideEvent, () => setHeight(0));
    return () => {
      showSub.remove();
      hideSub.remove();
      setHeight(0);
    };
  }, [active]);
  return active ? height : 0;
}

function ColorDot({ color }: { color: ColorToken }) {
  const theme = useMobileTheme();
  return <View aria-hidden style={[styles.dot, { backgroundColor: tokenColor(color, theme) }]} />;
}

export interface StateSheetProps {
  open: boolean;
  title?: string;
  states: readonly WorkflowState[];
  value: string;
  onSelect: (stateId: string) => void;
  onClose: () => void;
}

export function StateSheet({ open, title = "Zmień status", states, value, onSelect, onClose }: StateSheetProps) {
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      {states.map((state) => (
        <OptionItem
          key={state.id}
          label={state.name}
          leading={<StateIcon state={state} decorative />}
          selected={state.id === value}
          onPress={() => {
            onClose();
            onSelect(state.id);
          }}
        />
      ))}
    </Sheet>
  );
}

export interface PrioritySheetProps {
  open: boolean;
  title?: string;
  value: IssuePriorityValue;
  onSelect: (priority: IssuePriorityValue) => void;
  onClose: () => void;
}

export function PrioritySheet({ open, title = "Zmień priorytet", value, onSelect, onClose }: PrioritySheetProps) {
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      {ISSUE_PRIORITIES.map((priority) => (
        <OptionItem
          key={priority}
          label={formatPriorityLabel(priority)}
          leading={<PriorityIcon priority={priority} decorative />}
          selected={priority === value}
          onPress={() => {
            onClose();
            onSelect(priority);
          }}
        />
      ))}
    </Sheet>
  );
}

export interface AssigneeSheetProps {
  open: boolean;
  title?: string;
  members: readonly TeamMember[];
  value: string | null;
  currentAccountId?: string;
  onSelect: (accountId: string | null) => void;
  onClose: () => void;
}

function AssigneeList({
  members,
  value,
  currentAccountId,
  onSelect,
  onClose,
}: Omit<AssigneeSheetProps, "open" | "title">) {
  const { colors } = useMobileTheme();
  const [query, setQuery] = useState("");
  const keyboardHeight = useKeyboardHeight(true);
  const showSearch = members.length > ASSIGNEE_SEARCH_THRESHOLD;
  const trimmed = query.trim().toLowerCase();

  const ordered = useMemo(() => {
    const meLower = currentAccountId?.toLowerCase();
    const self = meLower ? members.filter((member) => member.accountId.toLowerCase() === meLower) : [];
    const rest = members
      .filter((member) => !meLower || member.accountId.toLowerCase() !== meLower)
      .sort((a, b) => formatMemberName(a).localeCompare(formatMemberName(b), "pl"));
    return [...self, ...rest];
  }, [members, currentAccountId]);

  const filtered = useMemo(() => {
    if (!trimmed) return ordered;
    return ordered.filter((member) => formatMemberName(member).toLowerCase().includes(trimmed));
  }, [ordered, trimmed]);

  const meLower = currentAccountId?.toLowerCase();
  return (
    <View style={styles.body}>
      {showSearch ? (
        <View style={styles.search}>
          <TextField
            label="Szukaj osoby"
            placeholder="Szukaj osoby"
            value={query}
            onChangeText={setQuery}
            autoCorrect={false}
          />
        </View>
      ) : null}
      {!trimmed ? (
        <OptionItem
          label="Nieprzypisane"
          leading={<UserX size={20} color={colors.textMuted} />}
          selected={value === null}
          onPress={() => {
            onClose();
            onSelect(null);
          }}
        />
      ) : null}
      {filtered.map((member) => {
        const name = formatMemberName(member);
        const isSelf = Boolean(meLower && member.accountId.toLowerCase() === meLower);
        return (
          <OptionItem
            key={member.accountId}
            label={name}
            description={isSelf ? "Ty" : undefined}
            leading={<Avatar name={name} seed={member.accountId} size={28} />}
            selected={member.accountId === value}
            onPress={() => {
              onClose();
              onSelect(member.accountId);
            }}
          />
        );
      })}
      {filtered.length === 0 && trimmed ? (
        <AppText variant="muted" style={styles.empty}>
          Brak pasujących osób.
        </AppText>
      ) : null}
      {keyboardHeight > 0 ? <View style={{ height: keyboardHeight }} /> : null}
    </View>
  );
}

export function AssigneeSheet({
  open,
  title = "Osoba przypisana",
  members,
  value,
  currentAccountId,
  onSelect,
  onClose,
}: AssigneeSheetProps) {
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      {open ? (
        <AssigneeList
          members={members}
          value={value}
          currentAccountId={currentAccountId}
          onSelect={onSelect}
          onClose={onClose}
        />
      ) : null}
    </Sheet>
  );
}

export interface ProjectSheetProps {
  open: boolean;
  projects: readonly ProjectSummary[];
  value: string | null;
  onSelect: (projectId: string | null) => void;
  onClose: () => void;
}

export function ProjectSheet({ open, projects, value, onSelect, onClose }: ProjectSheetProps) {
  const { colors } = useMobileTheme();
  return (
    <Sheet open={open} title="Projekt" onClose={onClose}>
      <OptionItem
        label="Bez projektu"
        leading={<Folder size={20} color={colors.textMuted} />}
        selected={value === null}
        onPress={() => {
          onClose();
          onSelect(null);
        }}
      />
      {projects.map((project) => (
        <OptionItem
          key={project.id}
          label={project.name}
          leading={<ColorDot color={project.color} />}
          selected={project.id === value}
          onPress={() => {
            onClose();
            onSelect(project.id);
          }}
        />
      ))}
    </Sheet>
  );
}

export interface LabelsSheetProps {
  open: boolean;
  labels: readonly Label[];
  values: readonly string[];
  onToggle: (labelId: string) => void;
  onClose: () => void;
}

export function LabelsSheet({ open, labels, values, onToggle, onClose }: LabelsSheetProps) {
  return (
    <Sheet open={open} title="Etykiety" onClose={onClose}>
      {labels.length === 0 ? (
        <AppText variant="muted" style={styles.empty}>
          Ten zespół nie ma jeszcze etykiet.
        </AppText>
      ) : (
        labels.map((label) => (
          <OptionItem
            key={label.id}
            label={label.name}
            leading={<ColorDot color={label.color} />}
            selected={values.includes(label.id)}
            onPress={() => onToggle(label.id)}
          />
        ))
      )}
      <View style={styles.footer}>
        <Button label="Gotowe" onPress={onClose} />
      </View>
    </Sheet>
  );
}

export interface TeamSheetProps {
  open: boolean;
  teams: readonly Team[];
  intakeTeams: readonly IntakeTeam[];
  value: string;
  onSelect: (teamId: string) => void;
  onClose: () => void;
}

export function TeamSheet({ open, teams, intakeTeams, value, onSelect, onClose }: TeamSheetProps) {
  const showSections = intakeTeams.length > 0;
  return (
    <Sheet open={open} title="Zespół" onClose={onClose}>
      {showSections && teams.length > 0 ? <SectionHeader title="Twoje zespoły" /> : null}
      {teams.map((team) => (
        <OptionItem
          key={team.id}
          label={team.name}
          description={team.key}
          selected={team.id === value}
          onPress={() => {
            onClose();
            onSelect(team.id);
          }}
        />
      ))}
      {showSections ? <SectionHeader title="Zgłoś do zespołu" /> : null}
      {intakeTeams.map((team) => (
        <OptionItem
          key={team.id}
          label={team.name}
          description={`${team.key} · kolejka triage`}
          selected={team.id === value}
          onPress={() => {
            onClose();
            onSelect(team.id);
          }}
        />
      ))}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingBottom: 8 },
  search: { paddingHorizontal: 16, paddingBottom: 8 },
  dot: { width: 12, height: 12, borderRadius: 6, marginHorizontal: 4 },
  empty: { paddingHorizontal: 16, paddingVertical: 16 },
  footer: { padding: 16 },
});
