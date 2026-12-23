import { permissionKeySchema, permissionManifestSchema } from "@monorise-team/permissions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AddProjectGuestInput,
  AddProjectMemberInput,
  ApiErrorResponse,
  ApiListMeta,
  apiListSuccessSchema,
  apiSuccessSchema,
  ATTACHMENT_CONTENT_TYPES,
  COMMENT_REACTION_EMOJIS,
  CommentReactionEmoji,
  COMPANY_DAY_OFF_KINDS,
  CompanyDayOff,
  CompanyDaysOff,
  CompanyDaysOffQuery,
  CreateIssueCommentInput,
  CreateIssueInput,
  CreateIssueRelationInput,
  CreateLabelInput,
  CreateProjectInput,
  CreateProjectMilestoneInput,
  CreateProjectUpdateInput,
  CreateTeamInput,
  CreateWorkflowStateInput,
  DEFAULT_WORKFLOW_STATES,
  ERROR_CODES,
  Health,
  INBOX_ITEM_KINDS,
  InboxListQuery,
  ISSUE_EVENT_TYPES,
  IssueAttachment,
  IssueAttachmentEventPayload,
  IssueAttachmentsQuery,
  IssueList,
  IssueListQuery,
  KIVOTASKS_PERMISSION_MANIFEST,
  KIVOTASKS_PERMISSIONS,
  KIVOTASKS_ROLE_TEMPLATES,
  Me,
  MemberAbsence,
  PERSON_LIST_KINDS,
  PersonListKind,
  PROJECT_HEALTHS,
  PROJECT_STATUSES,
  ProjectListQuery,
  ProjectTimelineMilestone,
  STORAGE_USAGE_STATES,
  StorageUsage,
  TeamKey,
  TeamMember,
  UpdateInboxItemInput,
  UpdateIssueCommentInput,
  UpdatePersonListRuleInput,
  UpdateProjectInput,
  UpdateProjectMilestoneInput,
  UpdateProjectUpdateInput,
  AcceptTriageInput,
  DeclineTriageInput,
  EDITABLE_WORKFLOW_STATE_CATEGORIES,
  UpdateWorkflowStateInput,
  WORKFLOW_STATE_CATEGORIES,
} from "../src/index.js";

/** Minimalny schemat żądania `PUT /core/v1/products/{productKey}/role-templates` zgodny z MonoriseCore. */
const CoreRoleTemplateKey = z.string().regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/);
const CoreRoleTemplateEntry = z.object({
  key: CoreRoleTemplateKey,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(500).nullable().optional(),
  permissions: z
    .array(permissionKeySchema)
    .min(1)
    .max(200)
    .refine((keys) => new Set(keys).size === keys.length, "Zduplikowane klucze uprawnień w roli"),
});
const CoreRegisterRoleTemplatesRequest = z
  .array(CoreRoleTemplateEntry)
  .max(100)
  .refine((entries) => new Set(entries.map((entry) => entry.key)).size === entries.length, "Zduplikowane klucze ról");

const SAMPLE_UUID = "019a0000-0000-7000-8000-000000000001";

describe("manifest uprawnień KivoTasks", () => {
  it("spełnia schemat manifestu z @monorise-team/permissions", () => {
    const parsed = permissionManifestSchema.parse(KIVOTASKS_PERMISSION_MANIFEST);
    expect(parsed).toHaveLength(8);
    expect(KIVOTASKS_PERMISSIONS.product).toBe("kivotasks");
  });

  it("zawiera wszystkie uprawnienia KivoTasks i opisy po polsku", () => {
    expect(Object.values(KIVOTASKS_PERMISSIONS.keys)).toEqual([
      "kivotasks.issues.read",
      "kivotasks.issues.write",
      "kivotasks.issues.comment",
      "kivotasks.teams.manage",
      "kivotasks.projects.manage",
      "kivotasks.integrations.manage",
      "kivotasks.time.log",
      "kivotasks.time.read",
    ]);
    for (const entry of KIVOTASKS_PERMISSION_MANIFEST) {
      expect(entry.key.startsWith("kivotasks.")).toBe(true);
      expect(entry.description.length).toBeGreaterThan(10);
    }
  });

  it("oznacza uprawnienia, które wymagają drugiego składnika logowania (ADR-0117)", () => {
    const mfa = KIVOTASKS_PERMISSION_MANIFEST.filter((entry) => entry.mfa === true).map((entry) => entry.key);
    expect(mfa).toEqual(["kivotasks.integrations.manage"]);
    for (const entry of KIVOTASKS_PERMISSION_MANIFEST) {
      if (!mfa.includes(entry.key)) expect(entry).not.toHaveProperty("mfa");
    }
  });
});

describe("gotowe role (szablony) KivoTasks", () => {
  it("spełniają schemat żądania MonoriseCore i mają prefiks kivotasks.", () => {
    const parsed = CoreRegisterRoleTemplatesRequest.parse(KIVOTASKS_ROLE_TEMPLATES);
    expect(parsed).toHaveLength(3);
    for (const template of parsed) {
      expect(template.key.startsWith("kivotasks.")).toBe(true);
    }
  });

  it("odwołują się wyłącznie do uprawnień z manifestu KivoTasks", () => {
    const manifestKeys = new Set<string>(KIVOTASKS_PERMISSION_MANIFEST.map((entry) => entry.key));
    for (const template of KIVOTASKS_ROLE_TEMPLATES) {
      for (const permission of template.permissions) {
        expect(manifestKeys.has(permission)).toBe(true);
      }
    }
  });

  it("definiują role Członek KivoTasks, Administrator KivoTasks i Gość z oczekiwanymi uprawnieniami", () => {
    const byKey = new Map<string, (typeof KIVOTASKS_ROLE_TEMPLATES)[number]>(
      KIVOTASKS_ROLE_TEMPLATES.map((template) => [template.key, template]),
    );

    expect(byKey.get("kivotasks.member")).toEqual({
      key: "kivotasks.member",
      name: "Członek KivoTasks",
      description: "Przegląda, tworzy i edytuje zadania we własnych zespołach oraz zapisuje przy nich swój czas pracy",
      permissions: ["kivotasks.issues.read", "kivotasks.issues.write", "kivotasks.time.log"],
    });

    expect(byKey.get("kivotasks.admin")).toEqual({
      key: "kivotasks.admin",
      name: "Administrator KivoTasks",
      description:
        "Zarządza zespołami, obiegami statusów, etykietami, projektami, zadaniami i integracjami firmy oraz widzi czas pracy osób",
      permissions: [
        "kivotasks.issues.read",
        "kivotasks.issues.write",
        "kivotasks.teams.manage",
        "kivotasks.projects.manage",
        "kivotasks.integrations.manage",
        "kivotasks.time.log",
        "kivotasks.time.read",
      ],
    });

    expect(byKey.get("kivotasks.guest")).toEqual({
      key: "kivotasks.guest",
      name: "Gość",
      description: "Przegląda zadania i komentuje je w udostępnionych projektach lub zespołach",
      permissions: ["kivotasks.issues.read", "kivotasks.issues.comment"],
    });
  });
});

describe("schematy kopert API i profilu Me", () => {
  it("waliduje capabilities w Me wraz z createTeams", () => {
    const meParsed = Me.parse({
      account: { id: "acc-1", email: "anna@acme.test" },
      employee: { id: "emp-1", firstName: "Anna", lastName: "Nowak", fullName: "Anna Nowak", jobTitle: null },
      organization: { id: "org-1", name: "Acme" },
      apps: { products: ["kivotasks"], portal: false },
      support: null,
      capabilities: {
        hasProductAccess: true,
        readIssues: true,
        writeIssues: true,
        commentIssues: true,
        manageTeams: false,
        createTeams: false,
        manageProjects: false,
        manageInitiatives: false,
        manageIntegrations: false,
      },
    });
    expect(meParsed.apps).toEqual({ products: ["kivotasks"], portal: false });
    expect(meParsed.capabilities).toEqual({
      hasProductAccess: true,
      readIssues: true,
      writeIssues: true,
      commentIssues: true,
      manageTeams: false,
      createTeams: false,
      manageProjects: false,
      manageInitiatives: false,
      manageIntegrations: false,
    });
  });

  it("zawiera PRODUCT_ACCESS_REQUIRED oraz waliduje koperty sukcesu, listy i błędu", () => {
    expect(ERROR_CODES).toContain("PRODUCT_ACCESS_REQUIRED");
    expect(ERROR_CODES).toContain("APP_ACCESS_REQUIRED");
    expect(
      ApiErrorResponse.parse({
        data: null,
        meta: { requestId: "req_123" },
        error: { code: "PRODUCT_ACCESS_REQUIRED", message: "Brak dostępu", details: [] },
      }).error.code,
    ).toBe("PRODUCT_ACCESS_REQUIRED");

    const healthEnvelope = apiSuccessSchema(Health).parse({
      data: { status: "ok", version: "0.0.0" },
      meta: { requestId: "req_123" },
      error: null,
    });
    expect(healthEnvelope.data.status).toBe("ok");

    const listEnvelope = apiListSuccessSchema(IssueList).parse({
      data: [],
      meta: ApiListMeta.parse({ requestId: "req_456", nextCursor: null }),
      error: null,
    });
    expect(listEnvelope.meta.nextCursor).toBeNull();
  });
});

describe("schematy etapu 1a: zespoły, statusy, etykiety i zadania", () => {
  it("waliduje klucz zespołu (2-5 wielkich liter A-Z)", () => {
    expect(TeamKey.parse("MAG")).toBe("MAG");
    expect(TeamKey.parse("AB")).toBe("AB");
    expect(TeamKey.parse("ABCDE")).toBe("ABCDE");
    expect(() => TeamKey.parse("A")).toThrow();
    expect(() => TeamKey.parse("ABCDEF")).toThrow();
    expect(() => TeamKey.parse("mag")).toThrow();
    expect(() => TeamKey.parse("MA1")).toThrow();
  });

  it("definiuje 6 domyślnych statusów obiegu w oczekiwanej kolejności", () => {
    expect(DEFAULT_WORKFLOW_STATES.map((s) => [s.name, s.category, s.color])).toEqual([
      ["Backlog", "BACKLOG", "gray"],
      ["Do zrobienia", "UNSTARTED", "blue"],
      ["W toku", "STARTED", "yellow"],
      ["Do przeglądu", "STARTED", "purple"],
      ["Zrobione", "COMPLETED", "green"],
      ["Anulowane", "CANCELED", "red"],
    ]);
  });

  it("waliduje dane wejściowe tworzenia zespołu, statusu, etykiety, zadania i relacji", () => {
    expect(CreateTeamInput.parse({ unitId: SAMPLE_UUID, key: "MAG" })).toEqual({
      unitId: SAMPLE_UUID,
      key: "MAG",
    });
    expect(CreateWorkflowStateInput.parse({ name: "Testy", category: "STARTED", color: "cyan" })).toMatchObject({
      name: "Testy",
      category: "STARTED",
      color: "cyan",
    });
    expect(CreateLabelInput.parse({ name: "Błąd", color: "red" })).toEqual({ name: "Błąd", color: "red" });

    expect(
      CreateIssueInput.parse({
        teamId: SAMPLE_UUID,
        title: "Przegląd strefy przyjęć",
        priority: 1,
        dueDate: "2026-12-04",
        estimate: 5,
      }),
    ).toMatchObject({
      teamId: SAMPLE_UUID,
      title: "Przegląd strefy przyjęć",
      priority: 1,
      dueDate: "2026-12-04",
      estimate: 5,
    });

    // Odrzuca nieistniejącą datę kalendarzową i błędne zakresy priorytetu/szacunku
    expect(() => CreateIssueInput.parse({ teamId: SAMPLE_UUID, title: "X", dueDate: "2026-02-31" })).toThrow();
    expect(() => CreateIssueInput.parse({ teamId: SAMPLE_UUID, title: "X", priority: 5 })).toThrow();
    expect(() => CreateIssueInput.parse({ teamId: SAMPLE_UUID, title: "X", estimate: 101 })).toThrow();

    expect(CreateIssueRelationInput.parse({ relatedIssueId: SAMPLE_UUID, type: "BLOCKED_BY" })).toEqual({
      relatedIssueId: SAMPLE_UUID,
      type: "BLOCKED_BY",
    });
  });

  it("waliduje parametry filtrowania, sortowania i stronicowania listy zadań", () => {
    const defaults = IssueListQuery.parse({});
    expect(defaults.sort).toBe("updated");
    expect(defaults.limit).toBe(50);

    const parsed = IssueListQuery.parse({
      teamId: SAMPLE_UUID,
      assignee: "me",
      priority: "1",
      includeCompleted: "true",
      sort: "priority",
      limit: "25",
    });
    expect(parsed).toMatchObject({
      teamId: SAMPLE_UUID,
      assignee: "me",
      priority: 1,
      includeCompleted: true,
      sort: "priority",
      limit: 25,
    });

    expect(() => IssueListQuery.parse({ assignee: "invalid-assignee" })).toThrow();
    expect(() => IssueListQuery.parse({ limit: 101 })).toThrow();
  });
});

describe("schematy etapu 2a: komentarze, reakcje, historia i skrzynka", () => {
  it("definiuje stały zestaw 6 emoji reakcji, 24 typy zdarzeń historii i 10 rodzajów wpisów skrzynki", () => {
    expect(COMMENT_REACTION_EMOJIS).toEqual(["👍", "❤️", "🎉", "😄", "👀", "🚀"]);
    expect(CommentReactionEmoji.parse("🚀")).toBe("🚀");
    expect(() => CommentReactionEmoji.parse("🔥")).toThrow();

    expect(ISSUE_EVENT_TYPES).toHaveLength(24);
    expect(ISSUE_EVENT_TYPES).toContain("TRIAGE_DECLINED");
    expect(ISSUE_EVENT_TYPES).toContain("ARCHIVED");
    expect(ISSUE_EVENT_TYPES).toContain("UNARCHIVED");
    expect(ISSUE_EVENT_TYPES).toContain("CREATED");
    expect(ISSUE_EVENT_TYPES).toContain("DESCRIPTION_CHANGED");
    expect(ISSUE_EVENT_TYPES).toContain("RELATION_REMOVED");
    expect(ISSUE_EVENT_TYPES).toContain("DELETED");
    expect(ISSUE_EVENT_TYPES).toContain("ATTACHMENT_ADDED");
    expect(ISSUE_EVENT_TYPES).toContain("ATTACHMENT_REMOVED");
    expect(ISSUE_EVENT_TYPES).toContain("CYCLE_CHANGED");

    expect(INBOX_ITEM_KINDS).toEqual([
      "ASSIGNED",
      "MENTIONED",
      "COMMENTED",
      "TRIAGE_ACCEPTED",
      "TRIAGE_DECLINED",
      "SLA_WARNING",
      "SLA_BREACHED",
      "TIMER_AUTO_STOPPED",
      "DUE_SOON",
      "OVERDUE",
    ]);
  });

  it("waliduje kody błędów i schematy etapu 2b (załączniki i zużycie miejsca firmy)", () => {
    expect(ERROR_CODES).toContain("PAYLOAD_TOO_LARGE");
    expect(ERROR_CODES).toContain("STORAGE_QUOTA_EXCEEDED");
    expect(ATTACHMENT_CONTENT_TYPES).toEqual([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "application/octet-stream",
    ]);
    expect(STORAGE_USAGE_STATES).toEqual(["OK", "WARNING", "FULL"]);

    const attachment = IssueAttachment.parse({
      id: SAMPLE_UUID,
      issueId: SAMPLE_UUID,
      fileName: "zrzut.png",
      contentType: "image/png",
      sizeBytes: 2048,
      uploader: { accountId: SAMPLE_UUID, name: "Anna Nowak" },
      createdAt: "2026-11-27T12:00:00.000Z",
      contentUrl: `/api/v1/attachments/${SAMPLE_UUID}/content`,
      inline: true,
      canDelete: true,
    });
    expect(attachment.inline).toBe(true);
    expect(() => IssueAttachment.parse({ ...attachment, sizeBytes: 0 })).toThrow();
    expect(() => IssueAttachment.parse({ ...attachment, contentType: "image/svg+xml" })).toThrow();

    expect(
      IssueAttachmentEventPayload.parse({
        attachmentId: SAMPLE_UUID,
        fileName: "raport.pdf",
        sizeBytes: 1234,
        contentType: "application/octet-stream",
      }),
    ).toMatchObject({ fileName: "raport.pdf", contentType: "application/octet-stream" });

    expect(IssueAttachmentsQuery.parse({})).toEqual({ limit: 50 });
    expect(IssueAttachmentsQuery.parse({ limit: "20", cursor: "abc" })).toEqual({ limit: 20, cursor: "abc" });

    const usage = StorageUsage.parse({
      usedBytes: 800,
      quotaBytes: 1000,
      maxFileBytes: 256,
      usedRatio: 0.8,
      state: "WARNING",
    });
    expect(usage.state).toBe("WARNING");
    // Core nie odpowiada: limit firmy jest nieznany (ADR-0121)
    expect(StorageUsage.parse({ ...usage, quotaBytes: null }).quotaBytes).toBeNull();
    expect(() => StorageUsage.parse({ ...usage, quotaBytes: -1 })).toThrow();
  });

  it("waliduje treść komentarza (1-10 000 znaków, bez znaku NUL i nie same spacje) oraz parametry skrzynki", () => {
    expect(CreateIssueCommentInput.parse({ body: "Gotowe do przeglądu" })).toEqual({ body: "Gotowe do przeglądu" });
    expect(() => CreateIssueCommentInput.parse({ body: "" })).toThrow();
    expect(() => CreateIssueCommentInput.parse({ body: "   \n\t " })).toThrow();
    expect(() => CreateIssueCommentInput.parse({ body: "a".repeat(10_001) })).toThrow();
    expect(() => CreateIssueCommentInput.parse({ body: "Tekst ze znakiem \u0000 NUL" })).toThrow();
    expect(() => UpdateIssueCommentInput.parse({ body: "   " })).toThrow();
    expect(() => UpdateIssueCommentInput.parse({ body: "Edycja \u0000 NUL" })).toThrow();

    expect(InboxListQuery.parse({})).toEqual({ filter: "all", limit: 50 });
    expect(InboxListQuery.parse({ filter: "unread", limit: "20" })).toEqual({ filter: "unread", limit: 20 });
    expect(() => InboxListQuery.parse({ filter: "archived" })).toThrow();

    expect(UpdateInboxItemInput.parse({ read: true })).toEqual({ read: true });
    expect(UpdateInboxItemInput.parse({ archived: true })).toEqual({ archived: true });
    expect(() => UpdateInboxItemInput.parse({})).toThrow();
  });

  it("waliduje schemat nieobecności członka zespołu (MemberAbsence i TeamMember)", () => {
    expect(MemberAbsence.parse({ startDate: "2026-12-07", endDate: "2026-12-11" })).toEqual({
      startDate: "2026-12-07",
      endDate: "2026-12-11",
    });
    expect(() => MemberAbsence.parse({ startDate: "2026-02-31", endDate: "2026-03-01" })).toThrow();

    expect(
      TeamMember.parse({
        accountId: SAMPLE_UUID,
        employeeId: SAMPLE_UUID,
        firstName: "Anna",
        lastName: "Nowak",
        absence: { startDate: "2026-12-07", endDate: "2026-12-11" },
      }),
    ).toMatchObject({
      firstName: "Anna",
      absence: { startDate: "2026-12-07", endDate: "2026-12-11" },
    });
    expect(
      TeamMember.parse({
        accountId: SAMPLE_UUID,
        employeeId: SAMPLE_UUID,
        firstName: "Jan",
        lastName: "Kowalski",
        absence: null,
      }).absence,
    ).toBeNull();
  });

  it("waliduje schemat dni wolnych firmy (CompanyDaysOff i CompanyDaysOffQuery)", () => {
    expect(COMPANY_DAY_OFF_KINDS).toEqual(["STATUTORY", "COMPANY_DAY_OFF"]);

    expect(
      CompanyDayOff.parse({
        date: "2026-11-11",
        kind: "STATUTORY",
        name: "Narodowe Święto Niepodległości",
      }),
    ).toEqual({
      date: "2026-11-11",
      kind: "STATUTORY",
      name: "Narodowe Święto Niepodległości",
    });

    expect(
      CompanyDaysOff.parse({
        year: 2026,
        days: [
          { date: "2026-08-14", kind: "COMPANY_DAY_OFF", name: "Dzień wolny za 15 sierpnia" },
          { date: "2026-11-11", kind: "STATUTORY", name: "Narodowe Święto Niepodległości" },
        ],
      }).days,
    ).toHaveLength(2);

    expect(CompanyDaysOffQuery.parse({ year: 2026 })).toEqual({ year: 2026 });
    expect(CompanyDaysOffQuery.parse({ year: "2026" })).toEqual({ year: 2026 });
    expect(() => CompanyDaysOffQuery.parse({ year: "1999" })).toThrow();
    expect(() => CompanyDaysOffQuery.parse({ year: "2101" })).toThrow();
    expect(() => CompanyDaysOffQuery.parse({ year: "2026.5" })).toThrow();
    expect(() => CompanyDaysOffQuery.parse({ year: "0x7ea" })).toThrow();
    expect(() => CompanyDaysOffQuery.parse({ year: "" })).toThrow();
    expect(() => CompanyDaysOffQuery.parse({})).toThrow();
  });

  it("waliduje schematy projektów, kamieni milowych, aktualizacji i filtrów projektów na zadaniach (etap 3a)", () => {
    const SECOND_UUID = "019a0000-0000-7000-8000-000000000002";

    expect(PROJECT_STATUSES).toEqual(["BACKLOG", "PLANNED", "STARTED", "PAUSED", "COMPLETED", "CANCELED"]);
    expect(PROJECT_HEALTHS).toEqual(["ON_TRACK", "AT_RISK", "OFF_TRACK"]);
    expect(ISSUE_EVENT_TYPES).toContain("PROJECT_CHANGED");
    expect(ISSUE_EVENT_TYPES).toContain("MILESTONE_CHANGED");

    const created = CreateProjectInput.parse({
      name: "  Nowy portal  ",
      teamIds: [SAMPLE_UUID],
      startDate: "2026-12-01",
      targetDate: "2026-12-31",
    });
    expect(created.name).toBe("Nowy portal");
    expect(created.color).toBe("blue");
    expect(created.status).toBe("PLANNED");

    expect(() => CreateProjectInput.parse({ name: "", teamIds: [SAMPLE_UUID] })).toThrow();
    expect(() => CreateProjectInput.parse({ name: "a".repeat(81), teamIds: [SAMPLE_UUID] })).toThrow();
    expect(() => CreateProjectInput.parse({ name: "Ok", teamIds: [] })).toThrow();
    expect(() => CreateProjectInput.parse({ name: "Ok", teamIds: [SAMPLE_UUID, SAMPLE_UUID] })).toThrow();
    expect(() => CreateProjectInput.parse({ name: "Ok", teamIds: [SAMPLE_UUID, SAMPLE_UUID.toUpperCase()] })).toThrow();
    expect(() =>
      CreateProjectInput.parse({
        name: "Ok",
        teamIds: [SAMPLE_UUID],
        memberAccountIds: [SECOND_UUID, SECOND_UUID.toUpperCase()],
      }),
    ).toThrow();
    const upperNormalized = CreateProjectInput.parse({
      name: "Wielkie litery UUID",
      teamIds: [SAMPLE_UUID.toUpperCase()],
      leadAccountId: SECOND_UUID.toUpperCase(),
      memberAccountIds: [SECOND_UUID.toUpperCase()],
    });
    expect(upperNormalized.teamIds).toEqual([SAMPLE_UUID]);
    expect(upperNormalized.leadAccountId).toBe(SECOND_UUID);
    expect(upperNormalized.memberAccountIds).toEqual([SECOND_UUID]);
    expect(() =>
      CreateProjectInput.parse({
        name: "Ok",
        teamIds: [SAMPLE_UUID],
        startDate: "2026-12-10",
        targetDate: "2026-12-01",
      }),
    ).toThrow();
    expect(() =>
      CreateProjectInput.parse({
        name: "Ok",
        teamIds: [SAMPLE_UUID],
        description: "x".repeat(10_001),
      }),
    ).toThrow();

    expect(() => UpdateProjectInput.parse({})).toThrow();
    expect(UpdateProjectInput.parse({ archived: true })).toEqual({ archived: true });
    expect(() => UpdateProjectInput.parse({ startDate: "2026-12-15", targetDate: "2026-12-01" })).toThrow();

    expect(AddProjectMemberInput.parse({ accountId: SAMPLE_UUID })).toEqual({ accountId: SAMPLE_UUID });
    expect(() => AddProjectMemberInput.parse({ accountId: "nie-uuid" })).toThrow();

    expect(AddProjectGuestInput.parse({ accountId: SAMPLE_UUID })).toEqual({ accountId: SAMPLE_UUID });
    expect(
      AddProjectGuestInput.parse({ accountId: SAMPLE_UUID.toUpperCase(), validUntil: "2027-03-31T23:59:59Z" }),
    ).toEqual({ accountId: SAMPLE_UUID, validUntil: "2027-03-31T23:59:59Z" });
    expect(() => AddProjectGuestInput.parse({ accountId: SAMPLE_UUID, validUntil: "2027-03-31" })).toThrow();

    expect(CreateProjectMilestoneInput.parse({ name: "Etap 1" })).toEqual({ name: "Etap 1" });
    expect(() => CreateProjectMilestoneInput.parse({ name: "a".repeat(81) })).toThrow();
    expect(() => CreateProjectMilestoneInput.parse({ name: "Ok", description: "d".repeat(2_001) })).toThrow();
    expect(() => UpdateProjectMilestoneInput.parse({})).toThrow();

    expect(CreateProjectUpdateInput.parse({ health: "ON_TRACK", body: "Zgodnie z planem" })).toEqual({
      health: "ON_TRACK",
      body: "Zgodnie z planem",
    });
    expect(() => CreateProjectUpdateInput.parse({ health: "ON_TRACK", body: "   " })).toThrow();
    expect(() => CreateProjectUpdateInput.parse({ health: "ON_TRACK", body: "abc\u0000def" })).toThrow();
    expect(() => CreateProjectUpdateInput.parse({ health: "ON_TRACK", body: "x".repeat(10_001) })).toThrow();
    expect(() => UpdateProjectUpdateInput.parse({})).toThrow();

    expect(ProjectListQuery.parse({})).toEqual({
      includeArchived: false,
      includeMilestones: false,
      sharedWithMe: false,
    });
    expect(
      ProjectListQuery.parse({
        status: "STARTED",
        teamId: SAMPLE_UUID,
        includeArchived: "true",
        includeMilestones: "true",
        sharedWithMe: "true",
      }),
    ).toEqual({
      status: "STARTED",
      teamId: SAMPLE_UUID,
      includeArchived: true,
      includeMilestones: true,
      sharedWithMe: true,
    });
    expect(
      ProjectTimelineMilestone.parse({ id: SAMPLE_UUID, name: "Regały zamontowane", targetDate: "2026-12-20" }),
    ).toEqual({
      id: SAMPLE_UUID,
      name: "Regały zamontowane",
      targetDate: "2026-12-20",
    });
    expect(ProjectTimelineMilestone.parse({ id: SAMPLE_UUID, name: "Etap bez daty", targetDate: null })).toEqual({
      id: SAMPLE_UUID,
      name: "Etap bez daty",
      targetDate: null,
    });

    expect(
      CreateIssueInput.parse({
        teamId: SAMPLE_UUID,
        title: "Zadanie w projekcie",
        projectId: SAMPLE_UUID,
        projectMilestoneId: SECOND_UUID,
      }),
    ).toMatchObject({ projectId: SAMPLE_UUID, projectMilestoneId: SECOND_UUID });

    expect(() =>
      CreateIssueInput.parse({
        teamId: SAMPLE_UUID,
        title: "Kamień bez projektu",
        projectMilestoneId: SECOND_UUID,
      }),
    ).toThrow();

    expect(IssueListQuery.parse({ projectId: "none", projectMilestoneId: "none" })).toMatchObject({
      projectId: "none",
      projectMilestoneId: "none",
    });
    expect(IssueListQuery.parse({ projectId: SAMPLE_UUID, projectMilestoneId: SECOND_UUID })).toMatchObject({
      projectId: SAMPLE_UUID,
      projectMilestoneId: SECOND_UUID,
    });
  });
});

describe("schematy triage (etap 3c-3, ADR-0108)", () => {
  it("dodaje kategorię TRIAGE przed BACKLOG, ale nie pozwala jej wybrać przy edycji statusów", () => {
    expect(WORKFLOW_STATE_CATEGORIES[0]).toBe("TRIAGE");
    expect(EDITABLE_WORKFLOW_STATE_CATEGORIES).not.toContain("TRIAGE");
    expect(() => CreateWorkflowStateInput.parse({ name: "Kolejka", category: "TRIAGE", color: "gray" })).toThrow();
    expect(() => UpdateWorkflowStateInput.parse({ category: "TRIAGE" })).toThrow();
  });

  it("przyjmuje tylko znane pola przy przyjęciu i odrzuceniu zgłoszenia", () => {
    const stateId = "0c7b5b7e-5d3a-4c55-9d3b-2f7a4a3c8e11";
    expect(AcceptTriageInput.parse({ stateId, priority: 2 })).toEqual({ stateId, priority: 2 });
    expect(() => AcceptTriageInput.parse({ stateId, dueDate: "2026-12-24" })).toThrow();
    expect(DeclineTriageInput.parse({ comment: "  Już naprawione  " })).toEqual({ comment: "Już naprawione" });
    expect(() => DeclineTriageInput.parse({ reason: "DUPLICATE" })).toThrow();
    expect(IssueListQuery.parse({ triage: "true", requester: "me" })).toMatchObject({ triage: true, requester: "me" });
  });
});

describe("schematy reguł przyjęć i odejść (etap 5a-1, K-07, ADR-0123)", () => {
  it("zachowuje kolejność rodzajów i odrzuca nieznaną wartość", () => {
    expect(PERSON_LIST_KINDS).toEqual(["COMPANY_JOIN", "TEAM_JOIN", "COMPANY_LEAVE"]);
    expect(PersonListKind.parse("TEAM_JOIN")).toBe("TEAM_JOIN");
    expect(() => PersonListKind.parse("UNKNOWN")).toThrow();
  });

  it("przyjmuje tylko templateId (UUID albo null), normalizuje UUID i działa w trybie strict", () => {
    expect(UpdatePersonListRuleInput.parse({ templateId: SAMPLE_UUID.toUpperCase() })).toEqual({
      templateId: SAMPLE_UUID,
    });
    expect(UpdatePersonListRuleInput.parse({ templateId: null })).toEqual({ templateId: null });
    expect(() => UpdatePersonListRuleInput.parse({})).toThrow();
    expect(() => UpdatePersonListRuleInput.parse({ templateId: "nie-uuid" })).toThrow();
    expect(() => UpdatePersonListRuleInput.parse({ templateId: null, updatedByAccountId: SAMPLE_UUID })).toThrow();
  });
});
