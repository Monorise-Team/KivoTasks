import type {
  IntakeTeam,
  IssuePriorityValue,
  Label,
  ProjectSummary,
  StorageUsage,
  Team,
  TeamMember,
  WorkflowState,
} from "@kivotasks/client";
import {
  filterAssignableProjectsForTeam,
  formatDueDate,
  formatMemberName,
  formatPriorityLabel,
  formatStorageBanner,
  resolveDefaultWorkflowStateId,
  todayDateOnlyString,
} from "@kivotasks/client/display";
import {
  AppText,
  Avatar,
  Banner,
  Button,
  Card,
  EmptyState,
  ListItem,
  Screen,
  ScreenHeader,
  SectionHeader,
  Separator,
  TextField,
  useMobileTheme,
} from "@monorise-team/mobile/ui";
import { usePreventRemove } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import Calendar from "lucide-react-native/icons/calendar";
import Camera from "lucide-react-native/icons/camera";
import Folder from "lucide-react-native/icons/folder";
import Tag from "lucide-react-native/icons/tag";
import Users from "lucide-react-native/icons/users";
import UserX from "lucide-react-native/icons/user-x";
import X from "lucide-react-native/icons/x";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Image, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { client } from "../api";
import { useAppState } from "../app-state";
import type { RootStackParams } from "../navigation";
import { buildCreateIssueInput, formatUploadFailuresMessage, isNewIssueDirty } from "../new-issue";
import { DueDateSheet } from "../parts/DueDateSheet";
import { PriorityIcon, StateIcon, tokenColor } from "../parts/issue";
import { ListBanner, ListSkeleton } from "../parts/ListStatus";
import { PhotoSourceSheet } from "../parts/PhotoSourceSheet";
import { AssigneeSheet, LabelsSheet, PrioritySheet, ProjectSheet, StateSheet, TeamSheet } from "../parts/Pickers";
import { MAX_PHOTOS_PER_PICK } from "../photo-helpers";
import { cleanupPhoto, cleanupPhotos, type PreparedPhoto } from "../photos";

type ActiveSheet = "team" | "state" | "priority" | "assignee" | "dueDate" | "project" | "labels" | "photo" | null;

interface TeamMeta {
  readonly teamId: string;
  readonly states: readonly WorkflowState[];
  readonly labels: readonly Label[];
  readonly members: readonly TeamMember[];
  readonly error: string | null;
}

/** Formularz nowego zadania i zgłoszenia do kolejki triage zespołu. */
export function NewIssue({ navigation }: NativeStackScreenProps<RootStackParams, "NewIssue">) {
  const { me, describeError } = useAppState();
  const theme = useMobileTheme();
  const { colors, gap, radius } = theme;

  const [bootLoaded, setBootLoaded] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [teams, setTeams] = useState<readonly Team[]>([]);
  const [intakeTeams, setIntakeTeams] = useState<readonly IntakeTeam[]>([]);
  const [allProjects, setAllProjects] = useState<readonly ProjectSummary[]>([]);
  const [storageUsage, setStorageUsage] = useState<StorageUsage | null>(null);

  const [teamId, setTeamId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [stateId, setStateId] = useState("");
  const [priority, setPriority] = useState<IssuePriorityValue>(0);
  const [assigneeAccountId, setAssigneeAccountId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [labelIds, setLabelIds] = useState<readonly string[]>([]);
  const [photos, setPhotos] = useState<readonly PreparedPhoto[]>([]);

  const [meta, setMeta] = useState<TeamMeta | null>(null);
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const metaRequestRef = useRef(0);
  const submittingRef = useRef(false);
  const leavingRef = useRef(false);
  const photosRef = useRef<readonly PreparedPhoto[]>([]);

  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);

  useEffect(
    () => () => {
      cleanupPhotos(photosRef.current);
    },
    [],
  );

  const loadBoot = useCallback(() => {
    Promise.all([
      client.teams.list(),
      // Lista zespołów przyjmujących zgłoszenia jest dodatkiem; błąd jej nie blokuje formularza
      client.teams.intake().catch(() => ({ teams: [] as IntakeTeam[] })),
      client.projects.list({ includeArchived: false }).catch(() => ({ projects: [] as ProjectSummary[] })),
      client.storage.get().catch(() => null),
    ]).then(
      ([teamsRes, intakeRes, projectsRes, storageRes]) => {
        const ownTeams = teamsRes.teams;
        const onlyIntake = intakeRes.teams.filter((candidate) => !ownTeams.some((own) => own.id === candidate.id));
        setTeams(ownTeams);
        setIntakeTeams(intakeRes.teams);
        setAllProjects(projectsRes.projects);
        setStorageUsage(storageRes);
        setTeamId((current) => current || ownTeams[0]?.id || onlyIntake[0]?.id || "");
        setBootLoaded(true);
      },
      (reason: unknown) => {
        setBootError(describeError(reason));
        setBootLoaded(true);
      },
    );
  }, [describeError]);

  useEffect(() => {
    loadBoot();
  }, [loadBoot]);

  const intakeOnlyTeams = useMemo(
    () => intakeTeams.filter((candidate) => !teams.some((own) => own.id === candidate.id)),
    [intakeTeams, teams],
  );
  const ownTeam = teams.find((item) => item.id === teamId) ?? null;
  const intakeTeam = intakeOnlyTeams.find((item) => item.id === teamId) ?? null;
  const isIntake = intakeTeam !== null;
  const totalTeams = teams.length + intakeOnlyTeams.length;

  useEffect(() => {
    if (!teamId || isIntake) return undefined;
    const requestId = ++metaRequestRef.current;
    Promise.all([client.states.list(teamId), client.labels.list(teamId), client.teams.members(teamId)]).then(
      ([statesRes, labelsRes, membersRes]) => {
        if (requestId !== metaRequestRef.current) return;
        setMeta({
          teamId,
          states: statesRes.states,
          labels: labelsRes.labels,
          members: membersRes.members,
          error: null,
        });
        setStateId((current) =>
          current && statesRes.states.some((item) => item.id === current)
            ? current
            : (resolveDefaultWorkflowStateId(statesRes.states) ?? ""),
        );
      },
      (reason: unknown) => {
        if (requestId !== metaRequestRef.current) return;
        setMeta({
          teamId,
          states: [],
          labels: [],
          members: [],
          error: describeError(reason),
        });
      },
    );
    return undefined;
  }, [teamId, isIntake, describeError]);

  const currentMeta = meta?.teamId === teamId ? meta : null;
  const states = useMemo(() => currentMeta?.states ?? [], [currentMeta]);
  const labels = useMemo(() => currentMeta?.labels ?? [], [currentMeta]);
  const members = useMemo(() => currentMeta?.members ?? [], [currentMeta]);
  const metaLoading = Boolean(teamId) && !isIntake && !currentMeta;
  const assignableProjects = useMemo(() => filterAssignableProjectsForTeam(allProjects, teamId), [allProjects, teamId]);

  const selectedState = states.find((item) => item.id === stateId) ?? null;
  const selectedAssignee = assigneeAccountId
    ? (members.find((member) => member.accountId === assigneeAccountId) ?? null)
    : null;
  const selectedProject = projectId ? (assignableProjects.find((project) => project.id === projectId) ?? null) : null;
  const selectedLabels = useMemo(() => labels.filter((label) => labelIds.includes(label.id)), [labels, labelIds]);
  const existingPhotoNames = useMemo(() => new Set(photos.map((photo) => photo.fileName)), [photos]);
  const storageFull = storageUsage?.state === "FULL";
  const storageBanner = storageUsage ? formatStorageBanner(storageUsage) : null;
  const today = todayDateOnlyString();

  const dirty = isNewIssueDirty(
    { title, description, priority, assigneeAccountId, dueDate, projectId, labelIds },
    photos.length,
  );

  usePreventRemove(dirty && !submitting, ({ data }) => {
    if (leavingRef.current) {
      navigation.dispatch(data.action);
      return;
    }
    Alert.alert("Odrzucić nowe zadanie?", "Wpisane dane i wybrane zdjęcia zostaną utracone.", [
      { text: "Zostań", style: "cancel" },
      {
        text: "Odrzuć",
        style: "destructive",
        onPress: () => {
          cleanupPhotos(photosRef.current);
          photosRef.current = [];
          leavingRef.current = true;
          navigation.dispatch(data.action);
        },
      },
    ]);
  });

  const handleTeamChange = (nextTeamId: string) => {
    if (nextTeamId === teamId) return;
    metaRequestRef.current += 1;
    setTeamId(nextTeamId);
    setStateId("");
    setAssigneeAccountId(null);
    setLabelIds([]);
    setSubmitError(null);
    const nextIsIntake = intakeOnlyTeams.some((item) => item.id === nextTeamId);
    if (nextIsIntake) {
      setDueDate(null);
      setProjectId(null);
      cleanupPhotos(photosRef.current);
      photosRef.current = [];
      setPhotos([]);
    } else if (projectId) {
      const nextProjects = filterAssignableProjectsForTeam(allProjects, nextTeamId);
      if (!nextProjects.some((project) => project.id === projectId)) {
        setProjectId(null);
      }
    }
  };

  const toggleLabel = (labelId: string) => {
    setLabelIds((current) =>
      current.includes(labelId) ? current.filter((id) => id !== labelId) : [...current, labelId],
    );
  };

  const removePhoto = (photo: PreparedPhoto) => {
    cleanupPhoto(photo);
    setPhotos((current) => current.filter((item) => item.id !== photo.id));
  };

  const handleSubmit = async () => {
    if (submittingRef.current) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setTitleError("Podaj tytuł zadania.");
      return;
    }
    if (trimmedTitle.length > 255) {
      setTitleError("Tytuł zadania może mieć najwyżej 255 znaków.");
      return;
    }
    if (!teamId) {
      setSubmitError("Wybierz zespół, do którego należy zadanie.");
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setTitleError(null);
    setSubmitError(null);

    try {
      const created = await client.issues.create(
        buildCreateIssueInput(
          {
            teamId,
            title,
            description,
            stateId,
            priority,
            assigneeAccountId,
            dueDate,
            projectId,
            labelIds,
          },
          { isIntake },
        ),
      );

      const failedNames: string[] = [];
      if (!isIntake && photosRef.current.length > 0) {
        for (const photo of photosRef.current) {
          try {
            await client.attachments.upload(created.id, photo.file, photo.fileName);
          } catch {
            failedNames.push(photo.fileName);
          } finally {
            cleanupPhoto(photo);
          }
        }
      }

      photosRef.current = [];
      setPhotos([]);
      leavingRef.current = true;
      navigation.replace("Issue", {
        identifier: created.identifier,
        ...(failedNames.length > 0 ? { uploadWarning: formatUploadFailuresMessage(failedNames) } : {}),
      });
    } catch (reason) {
      setSubmitError(describeError(reason));
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  /** Bez schowania klawiatura wracałaby po zamknięciu arkusza i zasłaniała formularz. */
  const openSheet = (sheet: ActiveSheet) => {
    Keyboard.dismiss();
    setActiveSheet(sheet);
  };

  const remainingSlots = Math.max(0, MAX_PHOTOS_PER_PICK - photos.length);
  const teamLabel = ownTeam
    ? `${ownTeam.key} · ${ownTeam.name}`
    : intakeTeam
      ? `${intakeTeam.key} · ${intakeTeam.name}`
      : "";
  const assigneeLabel = selectedAssignee ? formatMemberName(selectedAssignee) : "Nieprzypisane";
  const labelsSummary = selectedLabels.length > 0 ? selectedLabels.map((label) => label.name).join(", ") : "Brak";

  return (
    <Screen>
      <KeyboardAvoidingView behavior="padding" style={styles.screen}>
        <View style={[styles.screen, { padding: gap, gap }]}>
          <ScreenHeader title="Nowe zadanie" onBack={() => navigation.goBack()} />
          <Card fill style={styles.card}>
            {!bootLoaded ? (
              <ListSkeleton label="Wczytywanie formularza" rows={5} />
            ) : bootError ? (
              <View style={styles.errorBox}>
                <Banner tone="danger" message={bootError} />
                <View style={styles.retryRow}>
                  <Button
                    size="sm"
                    variant="outline"
                    label="Spróbuj ponownie"
                    onPress={() => {
                      setBootError(null);
                      setBootLoaded(false);
                      loadBoot();
                    }}
                  />
                </View>
              </View>
            ) : totalTeams === 0 ? (
              <EmptyState
                icon={Users}
                title="Brak zespołów"
                description="Nie masz jeszcze dostępu do żadnego zespołu. Zespół tworzy się w przeglądarce z jednostki organizacyjnej firmy."
              />
            ) : (
              <ScrollView
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                contentContainerStyle={styles.scrollContent}
              >
                {submitError ? <ListBanner tone="danger" message={submitError} /> : null}
                {!isIntake && currentMeta?.error ? <ListBanner tone="warning" message={currentMeta.error} /> : null}
                <ListItem
                  title={teamLabel || "Wybierz zespół"}
                  subtitle="Zespół"
                  leading={<Users size={20} color={colors.textSecondary} />}
                  onPress={!submitting && totalTeams > 1 ? () => openSheet("team") : undefined}
                />
                {intakeTeam ? (
                  <ListBanner
                    tone="accent"
                    message={`Zgłoszenie trafi do kolejki triage zespołu ${intakeTeam.key}. Zespół zdecyduje, czy przyjmie je do pracy.`}
                  />
                ) : null}
                <Separator />
                <View style={styles.fields}>
                  <View style={styles.fieldGroup}>
                    <TextField
                      label="Tytuł zadania"
                      placeholder="Co trzeba zrobić?"
                      value={title}
                      maxLength={255}
                      autoFocus
                      disabled={submitting}
                      onChangeText={(next) => {
                        setTitle(next);
                        if (titleError) setTitleError(null);
                      }}
                    />
                    {titleError ? <AppText variant="error">{titleError}</AppText> : null}
                  </View>
                  <TextField
                    label="Opis zadania"
                    placeholder="Szczegóły, kroki albo uwagi (opcjonalnie)"
                    value={description}
                    maxLength={50_000}
                    multiline
                    disabled={submitting}
                    onChangeText={setDescription}
                    style={styles.description}
                  />
                </View>
                <Separator />
                {isIntake ? (
                  <ListItem
                    title={formatPriorityLabel(priority)}
                    subtitle="Priorytet"
                    leading={<PriorityIcon priority={priority} decorative />}
                    onPress={!submitting ? () => openSheet("priority") : undefined}
                  />
                ) : (
                  <>
                    <ListItem
                      title={selectedState ? selectedState.name : metaLoading ? "Wczytywanie…" : "Domyślny status"}
                      subtitle="Status"
                      leading={selectedState ? <StateIcon state={selectedState} decorative /> : undefined}
                      onPress={!submitting && states.length > 0 ? () => openSheet("state") : undefined}
                    />
                    <Separator />
                    <ListItem
                      title={formatPriorityLabel(priority)}
                      subtitle="Priorytet"
                      leading={<PriorityIcon priority={priority} decorative />}
                      onPress={!submitting ? () => openSheet("priority") : undefined}
                    />
                    <Separator />
                    <ListItem
                      title={assigneeLabel}
                      subtitle="Osoba przypisana"
                      leading={
                        selectedAssignee ? (
                          <Avatar name={assigneeLabel} seed={selectedAssignee.accountId} size={24} />
                        ) : (
                          <UserX size={20} color={colors.textMuted} />
                        )
                      }
                      onPress={!submitting && !metaLoading ? () => openSheet("assignee") : undefined}
                    />
                    <Separator />
                    <ListItem
                      title={dueDate ? formatDueDate(dueDate, today) : "Bez terminu"}
                      subtitle="Termin"
                      leading={<Calendar size={20} color={colors.textSecondary} />}
                      onPress={!submitting ? () => openSheet("dueDate") : undefined}
                    />
                    <Separator />
                    <ListItem
                      title={selectedProject ? selectedProject.name : "Bez projektu"}
                      subtitle="Projekt"
                      leading={
                        selectedProject ? (
                          <View
                            aria-hidden
                            style={[styles.dot, { backgroundColor: tokenColor(selectedProject.color, theme) }]}
                          />
                        ) : (
                          <Folder size={20} color={colors.textMuted} />
                        )
                      }
                      onPress={!submitting ? () => openSheet("project") : undefined}
                    />
                    <Separator />
                    <ListItem
                      title={labelsSummary}
                      subtitle="Etykiety"
                      leading={<Tag size={20} color={colors.textSecondary} />}
                      onPress={!submitting && !metaLoading ? () => openSheet("labels") : undefined}
                    />
                    <Separator />
                    <SectionHeader title="Zdjęcia" count={photos.length > 0 ? photos.length : undefined} />
                    <View style={styles.photosSection}>
                      {storageBanner ? <Banner tone={storageBanner.tone} message={storageBanner.message} /> : null}
                      {photos.length > 0 ? (
                        <View style={styles.thumbs}>
                          {photos.map((photo) => (
                            <View key={photo.id} style={styles.thumbWrap}>
                              <Image
                                source={{ uri: photo.uri }}
                                accessibilityLabel={`Wybrane zdjęcie ${photo.fileName}`}
                                style={[
                                  styles.thumb,
                                  { borderRadius: radius.control, backgroundColor: colors.control },
                                ]}
                              />
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Usuń zdjęcie ${photo.fileName}`}
                                disabled={submitting}
                                onPress={() => removePhoto(photo)}
                                style={[
                                  styles.removeThumb,
                                  { backgroundColor: colors.sheet, borderColor: colors.border },
                                ]}
                              >
                                <X size={14} color={colors.text} />
                              </Pressable>
                            </View>
                          ))}
                        </View>
                      ) : null}
                      <View style={styles.addPhotoRow}>
                        <Button
                          size="sm"
                          variant="outline"
                          icon={Camera}
                          label="Dodaj zdjęcie"
                          disabled={submitting || storageFull || remainingSlots === 0}
                          onPress={() => openSheet("photo")}
                        />
                      </View>
                    </View>
                  </>
                )}
              </ScrollView>
            )}
          </Card>
          {bootLoaded && !bootError && totalTeams > 0 ? (
            <Card style={styles.submitCard}>
              <Button
                label={submitting ? "Tworzenie…" : "Utwórz"}
                busy={submitting}
                disabled={submitting || metaLoading}
                onPress={() => void handleSubmit()}
              />
            </Card>
          ) : null}
        </View>
      </KeyboardAvoidingView>

      <TeamSheet
        open={activeSheet === "team"}
        teams={teams}
        intakeTeams={intakeOnlyTeams}
        value={teamId}
        onSelect={handleTeamChange}
        onClose={() => setActiveSheet(null)}
      />
      <StateSheet
        open={activeSheet === "state"}
        title="Status"
        states={states}
        value={stateId}
        onSelect={setStateId}
        onClose={() => setActiveSheet(null)}
      />
      <PrioritySheet
        open={activeSheet === "priority"}
        title="Priorytet"
        value={priority}
        onSelect={setPriority}
        onClose={() => setActiveSheet(null)}
      />
      <AssigneeSheet
        open={activeSheet === "assignee"}
        members={members}
        value={assigneeAccountId}
        currentAccountId={me?.account.id}
        onSelect={setAssigneeAccountId}
        onClose={() => setActiveSheet(null)}
      />
      <DueDateSheet
        open={activeSheet === "dueDate"}
        value={dueDate}
        onSelect={setDueDate}
        onClose={() => setActiveSheet(null)}
      />
      <ProjectSheet
        open={activeSheet === "project"}
        projects={assignableProjects}
        value={projectId}
        onSelect={setProjectId}
        onClose={() => setActiveSheet(null)}
      />
      <LabelsSheet
        open={activeSheet === "labels"}
        labels={labels}
        values={labelIds}
        onToggle={toggleLabel}
        onClose={() => setActiveSheet(null)}
      />
      <PhotoSourceSheet
        open={activeSheet === "photo"}
        remainingSlots={remainingSlots}
        existingNames={existingPhotoNames}
        onPicked={(picked) => setPhotos((current) => [...current, ...picked].slice(0, MAX_PHOTOS_PER_PICK))}
        onClose={() => setActiveSheet(null)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  card: { padding: 0, gap: 0 },
  scrollContent: { paddingBottom: 12 },
  errorBox: { padding: 16, gap: 12 },
  retryRow: { flexDirection: "row" },
  fields: { padding: 16, gap: 12 },
  fieldGroup: { gap: 4 },
  description: { minHeight: 96, maxHeight: 200 },
  dot: { width: 12, height: 12, borderRadius: 6, marginHorizontal: 4 },
  photosSection: { paddingHorizontal: 16, paddingBottom: 12, gap: 10 },
  thumbs: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  thumbWrap: { position: "relative" },
  thumb: { width: 72, height: 72 },
  removeThumb: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  addPhotoRow: { flexDirection: "row" },
  submitCard: { padding: 8 },
});
